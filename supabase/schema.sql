-- =============================================================================
-- Logbook (AALMS) — Complete Runnable Supabase / PostgreSQL Schema & RPC Setup
-- =============================================================================
-- Run this entire script once in: Supabase Dashboard -> SQL Editor -> New Query
--
-- This script is idempotent (safe to re-run on a fresh or existing project) and
-- implements the exact `lb_*` RPC contract used by the Android client in
-- `app/src/main/java/com/example/myapplication/data/supabase/SupabaseLogService.kt`.
--
-- Security architecture:
-- 1. Zero direct table access: RLS is enabled with NO open policies on every
--    table, and ALL direct privileges are revoked from PUBLIC, anon, and
--    authenticated. Clients can NEVER query `/rest/v1/<table>` directly.
-- 2. Parameterized SECURITY DEFINER RPCs with locked-down `search_path`
--    (`pg_catalog, public, extensions`) handle all reads and writes.
-- 3. Strict per-user isolation: every workspace RPC derives `user_id` strictly
--    from the verified session token in `public.lb_sessions` (never from client
--    parameters) and rejects unverified emails or pending forced password resets.
-- 4. Password hashing uses PostgreSQL `pgcrypto` salted BCrypt
--    (`extensions.crypt` / `gen_salt('bf', 10)`). Email OTPs are stored as
--    64-char lowercase SHA-256 hex digests (`code_hash`) and verified with
--    constant-time comparison. Password hashes, OTP hashes, and raw API token
--    hashes never leave the DB.
-- 5. Privileged account-provisioning helper RPCs (`lb_register_pending_user`,
--    `lb_issue_email_otp`, `lb_service_clear_otp_cooldown`) are locked
--    exclusively to `service_role` for use by the `public-auth` Edge Function.
-- 6. Built-in PostgreSQL rate limiting (`public.lb_rate_limits`) protects login,
--    OTP verification, and signup flows against brute-force/flooding.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Extensions
-- -----------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- -----------------------------------------------------------------------------
-- 2. Tables
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.users (
  id uuid PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
  username text NOT NULL,
  email text,
  password_hash text NOT NULL,
  email_verified boolean NOT NULL DEFAULT false,
  email_verified_at timestamp with time zone,
  must_change_password boolean NOT NULL DEFAULT false,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

-- Ensure columns exist if upgrading an older schema
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS email_verified boolean NOT NULL DEFAULT false;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS email_verified_at timestamp with time zone;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS google_sub text;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS has_password boolean NOT NULL DEFAULT true;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower
  ON public.users (lower(username));

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower
  ON public.users (lower(email))
  WHERE email IS NOT NULL AND length(trim(email)) > 0;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub
  ON public.users (google_sub)
  WHERE google_sub IS NOT NULL AND length(trim(google_sub)) > 0;

CREATE TABLE IF NOT EXISTS public.lb_sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  expires_at timestamp with time zone NOT NULL DEFAULT (now() + interval '30 days'),
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lb_sessions_user_id ON public.lb_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_lb_sessions_expires_at ON public.lb_sessions(expires_at);

CREATE TABLE IF NOT EXISTS public.lb_email_otps (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  expires_at timestamp with time zone NOT NULL,
  last_sent_at timestamp with time zone NOT NULL DEFAULT now(),
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

-- Idempotent migration from earlier `otp_hash` column name to `code_hash`
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'lb_email_otps'
      AND column_name = 'otp_hash'
  ) AND NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'lb_email_otps'
      AND column_name = 'code_hash'
  ) THEN
    ALTER TABLE public.lb_email_otps RENAME COLUMN otp_hash TO code_hash;
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_lb_email_otps_email_lower
  ON public.lb_email_otps (lower(email));

CREATE TABLE IF NOT EXISTS public.lb_password_resets (
  user_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  expires_at timestamp with time zone NOT NULL,
  last_sent_at timestamp with time zone NOT NULL DEFAULT now(),
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lb_password_resets_email_lower
  ON public.lb_password_resets (lower(email));

CREATE TABLE IF NOT EXISTS public.categories (
  id uuid PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name text NOT NULL,
  color text NOT NULL DEFAULT '#3b82f6',
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_categories_user_id ON public.categories(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_categories_user_name_lower
  ON public.categories (user_id, lower(name));

CREATE TABLE IF NOT EXISTS public.tags (
  id uuid PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name text NOT NULL,
  color text NOT NULL DEFAULT '#64748b',
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tags_user_id ON public.tags(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tags_user_name_lower
  ON public.tags (user_id, lower(name));

CREATE TABLE IF NOT EXISTS public.logs (
  id uuid PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  message text NOT NULL,
  category_id uuid REFERENCES public.categories(id) ON DELETE SET NULL,
  pinned boolean NOT NULL DEFAULT false,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_logs_user_id ON public.logs(user_id);
CREATE INDEX IF NOT EXISTS idx_logs_category_id ON public.logs(category_id);
CREATE INDEX IF NOT EXISTS idx_logs_user_pinned_created
  ON public.logs (user_id, pinned DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS public.log_tags (
  log_id uuid NOT NULL REFERENCES public.logs(id) ON DELETE CASCADE,
  tag_id uuid NOT NULL REFERENCES public.tags(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  PRIMARY KEY (log_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_log_tags_user_id ON public.log_tags(user_id);
CREATE INDEX IF NOT EXISTS idx_log_tags_tag_id ON public.log_tags(tag_id);

CREATE TABLE IF NOT EXISTS public.lb_api_tokens (
  id uuid PRIMARY KEY DEFAULT extensions.gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name text NOT NULL,
  token_prefix text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  last_used_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lb_api_tokens_user_id ON public.lb_api_tokens(user_id);

-- Recreate `public.lb_rate_limits` if upgrading from an older schema
-- (e.g., columns `scope, key_hash, window_start, attempts`).
-- Contains only ephemeral rate-limit buckets, no user data.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'lb_rate_limits'
  ) AND (
    NOT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'lb_rate_limits' AND column_name = 'bucket_key'
    )
    OR NOT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'lb_rate_limits' AND column_name = 'attempt_count'
    )
    OR NOT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'lb_rate_limits' AND column_name = 'window_started_at'
    )
    OR NOT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'lb_rate_limits' AND column_name = 'blocked_until'
    )
  ) THEN
    DROP TABLE public.lb_rate_limits;
  END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS public.lb_rate_limits (
  bucket_key text PRIMARY KEY,
  attempt_count integer NOT NULL DEFAULT 1,
  window_started_at timestamp with time zone NOT NULL DEFAULT now(),
  blocked_until timestamp with time zone
);

-- -----------------------------------------------------------------------------
-- 3. Lock Down Direct Table Access (Zero Privileges + RLS Enabled)
-- -----------------------------------------------------------------------------
REVOKE ALL ON TABLE
  public.users,
  public.lb_sessions,
  public.lb_email_otps,
  public.lb_password_resets,
  public.categories,
  public.tags,
  public.logs,
  public.log_tags,
  public.lb_api_tokens,
  public.lb_rate_limits
FROM PUBLIC, anon, authenticated;

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lb_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lb_email_otps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lb_password_resets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.log_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lb_api_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lb_rate_limits ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 4. Internal Helper Functions (NEVER exposed to PUBLIC/anon/authenticated)
-- -----------------------------------------------------------------------------

-- SHA-256 hex digest helper (used for storing opaque session & API token hashes)
CREATE OR REPLACE FUNCTION public._lb_sha256_hex(p_input text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
  SELECT encode(extensions.digest(convert_to(COALESCE(p_input, ''), 'UTF8'), 'sha256'), 'hex');
$$;

-- Constant-time byte comparison to prevent timing side channels on hash checks
CREATE OR REPLACE FUNCTION public._lb_constant_time_eq(p_a text, p_b text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_a bytea := convert_to(COALESCE(p_a, ''), 'UTF8');
  v_b bytea := convert_to(COALESCE(p_b, ''), 'UTF8');
  v_len_a integer := octet_length(v_a);
  v_len_b integer := octet_length(v_b);
  v_diff integer := v_len_a # v_len_b;
  v_i integer;
BEGIN
  IF v_len_a = 0 AND v_len_b = 0 THEN
    RETURN true;
  END IF;
  FOR v_i IN 0..(GREATEST(v_len_a, v_len_b) - 1) LOOP
    v_diff := v_diff | (
      (CASE WHEN v_i < v_len_a THEN get_byte(v_a, v_i) ELSE 0 END) #
      (CASE WHEN v_i < v_len_b THEN get_byte(v_b, v_i) ELSE 0 END)
    );
  END LOOP;
  RETURN v_diff = 0;
END;
$$;

-- Extract best-effort client IP from PostgREST request headers for rate limiting
CREATE OR REPLACE FUNCTION public._lb_client_ip()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_headers jsonb := '{}'::jsonb;
  v_forwarded text;
BEGIN
  BEGIN
    v_headers := COALESCE(NULLIF(current_setting('request.headers', true), '')::jsonb, '{}'::jsonb);
  EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
  END;

  v_forwarded := NULLIF(trim(split_part(COALESCE(v_headers->>'x-forwarded-for', ''), ',', 1)), '');
  RETURN NULLIF(lower(trim(COALESCE(
    NULLIF(v_headers->>'cf-connecting-ip', ''),
    v_forwarded,
    NULLIF(v_headers->>'x-real-ip', ''),
    ''
  ))), '');
END;
$$;

-- Fixed-window rate limiter backed by `public.lb_rate_limits`
CREATE OR REPLACE FUNCTION public._lb_check_rate_limit(
  p_bucket_key text,
  p_max_attempts integer,
  p_window interval
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_now timestamp with time zone := now();
  v_row record;
BEGIN
  IF p_bucket_key IS NULL OR length(trim(p_bucket_key)) = 0 THEN
    RETURN;
  END IF;

  DELETE FROM public.lb_rate_limits
  WHERE window_started_at < v_now - interval '24 hours'
    AND (blocked_until IS NULL OR blocked_until < v_now);

  PERFORM pg_advisory_xact_lock(hashtext('lb_rl:' || p_bucket_key));

  SELECT rl.attempt_count, rl.window_started_at, rl.blocked_until
  INTO v_row
  FROM public.lb_rate_limits rl
  WHERE rl.bucket_key = p_bucket_key;

  IF FOUND AND v_row.blocked_until IS NOT NULL AND v_row.blocked_until > v_now THEN
    RAISE EXCEPTION 'RATE_LIMITED: Too many attempts. Please try again later.'
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT FOUND OR v_row.window_started_at + p_window <= v_now THEN
    INSERT INTO public.lb_rate_limits (bucket_key, attempt_count, window_started_at, blocked_until)
    VALUES (p_bucket_key, 1, v_now, NULL)
    ON CONFLICT (bucket_key) DO UPDATE
    SET attempt_count = 1,
        window_started_at = v_now,
        blocked_until = NULL;
  ELSIF v_row.attempt_count >= p_max_attempts THEN
    UPDATE public.lb_rate_limits
    SET attempt_count = v_row.attempt_count + 1,
        blocked_until = v_now + p_window
    WHERE bucket_key = p_bucket_key;

    RAISE EXCEPTION 'RATE_LIMITED: Too many attempts. Please try again later.'
      USING ERRCODE = 'P0001';
  ELSE
    UPDATE public.lb_rate_limits
    SET attempt_count = v_row.attempt_count + 1
    WHERE bucket_key = p_bucket_key;
  END IF;
END;
$$;

-- Verify password against:
--  1) legacy `v2:$2[aby]$...` (BCrypt over lowercase SHA-256 hex of the password)
--  2) standard `$2[aby]$...` (direct BCrypt over the password)
CREATE OR REPLACE FUNCTION public._lb_verify_password(p_plain text, p_hash text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_trimmed text;
  v_bcrypt text;
  v_norm text;
BEGIN
  IF p_plain IS NULL OR p_hash IS NULL OR length(trim(p_hash)) = 0 THEN
    RETURN false;
  END IF;

  v_trimmed := trim(p_hash);

  IF v_trimmed ~ '^v2:\$2[aby]\$' THEN
    v_bcrypt := substr(v_trimmed, 4);
    v_norm := regexp_replace(v_bcrypt, '^\$2[by]\$', '$2a$');
    RETURN extensions.crypt(public._lb_sha256_hex(p_plain), v_norm) = v_norm;
  END IF;

  IF v_trimmed ~ '^\$2[aby]\$' THEN
    v_norm := regexp_replace(v_trimmed, '^\$2[by]\$', '$2a$');
    RETURN extensions.crypt(p_plain, v_norm) = v_norm;
  END IF;

  RETURN false;
END;
$$;

-- Issue a 256-bit CSPRNG session token; only its SHA-256 hash is stored in DB
CREATE OR REPLACE FUNCTION public._lb_create_session(p_user_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_raw_token text;
BEGIN
  DELETE FROM public.lb_sessions WHERE expires_at <= now();

  v_raw_token := 'lbs_' || encode(extensions.gen_random_bytes(32), 'hex');
  INSERT INTO public.lb_sessions (token_hash, user_id, expires_at)
  VALUES (public._lb_sha256_hex(v_raw_token), p_user_id, now() + interval '30 days');

  RETURN v_raw_token;
END;
$$;

-- Verify session token and return the authenticated user row.
-- When p_require_password_updated = true, blocks workspace access until forced password change completes.
-- Applies sliding expiration: extends sessions with < 15 days remaining back to 30 days.
CREATE OR REPLACE FUNCTION public._lb_require_session(
  p_token text,
  p_require_password_updated boolean DEFAULT true
)
RETURNS public.users
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user_id uuid;
  v_expires_at timestamp with time zone;
  v_token_hash text;
  v_user public.users%ROWTYPE;
BEGIN
  IF p_token IS NULL OR length(trim(p_token)) = 0 THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Missing or invalid session token' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.lb_sessions WHERE expires_at <= now();

  v_token_hash := public._lb_sha256_hex(trim(p_token));

  SELECT s.user_id, s.expires_at INTO v_user_id, v_expires_at
  FROM public.lb_sessions s
  WHERE s.token_hash = v_token_hash
    AND s.expires_at > now()
  LIMIT 1;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Session expired' USING ERRCODE = '42501';
  END IF;

  IF v_expires_at < (now() + interval '15 days') THEN
    UPDATE public.lb_sessions
    SET expires_at = now() + interval '30 days'
    WHERE token_hash = v_token_hash;
  END IF;

  SELECT * INTO v_user FROM public.users WHERE id = v_user_id LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Account not found' USING ERRCODE = '42501';
  END IF;

  IF p_require_password_updated AND v_user.must_change_password THEN
    RAISE EXCEPTION 'PASSWORD_CHANGE_REQUIRED: Password change is required before accessing workspace data.'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN v_user;
END;
$$;

-- Serialize a single log row (with category + tags) into the exact LbLogDto JSON shape
CREATE OR REPLACE FUNCTION public._lb_serialize_log(p_log_id uuid, p_user_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
  SELECT jsonb_build_object(
    'id', l.id,
    'message', l.message,
    'category_id', l.category_id,
    'category_name', c.name,
    'category_color', c.color,
    'tags', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'id', t.id,
          'name', t.name,
          'color', t.color
        ) ORDER BY lower(t.name)
      )
      FROM public.log_tags lt
      JOIN public.tags t ON t.id = lt.tag_id AND t.user_id = p_user_id
      WHERE lt.log_id = l.id AND lt.user_id = p_user_id
    ), '[]'::jsonb),
    'pinned', l.pinned,
    'created_at', to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'updated_at', to_char(l.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  )
  FROM public.logs l
  LEFT JOIN public.categories c ON c.id = l.category_id AND c.user_id = p_user_id
  WHERE l.id = p_log_id AND l.user_id = p_user_id;
$$;

-- Replace tags on a log by tag names (auto-creating missing tags scoped to p_user_id)
CREATE OR REPLACE FUNCTION public._lb_replace_log_tags_by_name(
  p_log_id uuid,
  p_user_id uuid,
  p_tags text[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_raw text;
  v_clean text;
  v_tag_id uuid;
BEGIN
  DELETE FROM public.log_tags
  WHERE log_id = p_log_id AND user_id = p_user_id;

  IF p_tags IS NULL OR array_length(p_tags, 1) IS NULL THEN
    RETURN;
  END IF;

  FOREACH v_raw IN ARRAY p_tags LOOP
    v_clean := trim(regexp_replace(COALESCE(v_raw, ''), '^#+', ''));
    IF length(v_clean) = 0 OR length(v_clean) > 64 THEN
      CONTINUE;
    END IF;

    SELECT id INTO v_tag_id
    FROM public.tags
    WHERE user_id = p_user_id AND lower(name) = lower(v_clean)
    LIMIT 1;

    IF v_tag_id IS NULL THEN
      INSERT INTO public.tags (user_id, name, color)
      VALUES (p_user_id, v_clean, '#64748b')
      ON CONFLICT (user_id, lower(name)) DO NOTHING
      RETURNING id INTO v_tag_id;

      IF v_tag_id IS NULL THEN
        SELECT id INTO v_tag_id
        FROM public.tags
        WHERE user_id = p_user_id AND lower(name) = lower(v_clean)
        LIMIT 1;
      END IF;
    END IF;

    IF v_tag_id IS NOT NULL THEN
      INSERT INTO public.log_tags (log_id, tag_id, user_id)
      VALUES (p_log_id, v_tag_id, p_user_id)
      ON CONFLICT (log_id, tag_id) DO NOTHING;
    END IF;
  END LOOP;
END;
$$;

-- Optional: seed starter categories/tags for a newly verified account
CREATE OR REPLACE FUNCTION public._lb_seed_user_defaults(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.categories WHERE user_id = p_user_id) THEN
    INSERT INTO public.categories (user_id, name, color) VALUES
      (p_user_id, 'General', '#3b82f6'),
      (p_user_id, 'System', '#10b981'),
      (p_user_id, 'API', '#8b5cf6')
    ON CONFLICT (user_id, lower(name)) DO NOTHING;
  END IF;
END;
$$;

-- Lock down ALL internal helpers
REVOKE ALL ON FUNCTION public._lb_sha256_hex(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._lb_constant_time_eq(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._lb_client_ip() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._lb_check_rate_limit(text, integer, interval) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._lb_verify_password(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._lb_create_session(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._lb_require_session(text, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._lb_serialize_log(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._lb_replace_log_tags_by_name(uuid, uuid, text[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public._lb_seed_user_defaults(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. Privileged Helper RPCs (service_role ONLY — called by `public-auth` Edge Function)
-- -----------------------------------------------------------------------------

-- Drop superseded overloads so PostgREST resolves only the canonical signatures
DROP FUNCTION IF EXISTS public.lb_register_pending_user(text, text, text, text, integer, integer);
DROP FUNCTION IF EXISTS public.lb_issue_email_otp(text, text, integer, integer);

-- Create an unverified user and store a SHA-256 OTP hash atomically.
-- Enforces a 60-second internal resend cooldown without extra caller parameters.
CREATE OR REPLACE FUNCTION public.lb_register_pending_user(
  p_username text,
  p_email text,
  p_password text,
  p_code_hash text,
  p_ttl_minutes integer DEFAULT 10
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_username text := trim(COALESCE(p_username, ''));
  v_email text := lower(trim(COALESCE(p_email, '')));
  v_code_hash text := lower(trim(COALESCE(p_code_hash, '')));
  v_ttl_minutes integer := LEAST(GREATEST(COALESCE(p_ttl_minutes, 10), 1), 60);
  v_cooldown_seconds integer := 60;
  v_existing_email public.users%ROWTYPE;
  v_existing_user public.users%ROWTYPE;
  v_existing_otp public.lb_email_otps%ROWTYPE;
  v_new_user_id uuid;
  v_expires_at timestamp with time zone;
BEGIN
  IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_EMAIL', 'message', 'Please enter a valid email address.');
  END IF;

  IF length(v_username) < 2 OR length(v_username) > 64 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_USERNAME', 'message', 'Username must be between 2 and 64 characters.');
  END IF;

  IF p_password IS NULL OR length(p_password) < 6 OR length(p_password) > 128 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_PASSWORD', 'message', 'Password must be between 6 and 128 characters.');
  END IF;

  IF v_code_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_OTP_HASH', 'message', 'OTP hash must be a 64-character lowercase SHA-256 hex digest.');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('lb_signup_email:' || v_email));
  PERFORM pg_advisory_xact_lock(hashtext('lb_signup_user:' || lower(v_username)));

  SELECT * INTO v_existing_email FROM public.users WHERE lower(email) = v_email LIMIT 1;
  IF FOUND THEN
    IF v_existing_email.email_verified THEN
      RETURN jsonb_build_object(
        'ok', false,
        'code', 'EMAIL_TAKEN',
        'message', 'An account with this email already exists.'
      );
    END IF;

    -- Refresh pending OTP only if the internal 60-second cooldown has elapsed
    SELECT * INTO v_existing_otp FROM public.lb_email_otps WHERE user_id = v_existing_email.id LIMIT 1;
    IF FOUND AND v_existing_otp.last_sent_at + make_interval(secs => v_cooldown_seconds) > now() THEN
      RETURN jsonb_build_object(
        'ok', false,
        'code', 'EMAIL_PENDING_VERIFICATION',
        'verification_pending', true,
        'email', v_email,
        'username', v_existing_email.username,
        'should_send', false,
        'expires_at', v_existing_otp.expires_at,
        'message', 'This email already has a pending verification. Enter your verification code or resend a new one.'
      );
    END IF;

    v_expires_at := now() + make_interval(mins => v_ttl_minutes);
    INSERT INTO public.lb_email_otps (user_id, email, code_hash, attempts, max_attempts, expires_at, last_sent_at)
    VALUES (
      v_existing_email.id,
      v_email,
      v_code_hash,
      0,
      5,
      v_expires_at,
      now()
    )
    ON CONFLICT (user_id) DO UPDATE
    SET email = EXCLUDED.email,
        code_hash = EXCLUDED.code_hash,
        attempts = 0,
        expires_at = EXCLUDED.expires_at,
        last_sent_at = now();

    RETURN jsonb_build_object(
      'ok', false,
      'code', 'EMAIL_PENDING_VERIFICATION',
      'verification_pending', true,
      'email', v_email,
      'username', v_existing_email.username,
      'should_send', true,
      'expires_at', v_expires_at,
      'message', 'This email already has a pending verification. Enter the code sent to your email.'
    );
  END IF;

  SELECT * INTO v_existing_user FROM public.users WHERE lower(username) = lower(v_username) LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'USERNAME_TAKEN',
      'message', 'This username is already taken. Please choose another.'
    );
  END IF;

  INSERT INTO public.users (username, email, password_hash, email_verified, must_change_password)
  VALUES (
    v_username,
    v_email,
    extensions.crypt(p_password, extensions.gen_salt('bf', 10)),
    false,
    false
  )
  RETURNING id INTO v_new_user_id;

  v_expires_at := now() + make_interval(mins => v_ttl_minutes);
  INSERT INTO public.lb_email_otps (user_id, email, code_hash, attempts, max_attempts, expires_at, last_sent_at)
  VALUES (
    v_new_user_id,
    v_email,
    v_code_hash,
    0,
    5,
    v_expires_at,
    now()
  );

  RETURN jsonb_build_object(
    'ok', true,
    'code', 'VERIFICATION_REQUIRED',
    'verification_pending', true,
    'should_send', true,
    'user_id', v_new_user_id,
    'email', v_email,
    'username', v_username,
    'expires_at', v_expires_at,
    'message', 'Account created. Enter the 6-digit code sent to ' || v_email || '.'
  );
END;
$$;

-- Issue a fresh SHA-256 OTP hash for an existing unverified account (internal 60s cooldown)
CREATE OR REPLACE FUNCTION public.lb_issue_email_otp(
  p_email text,
  p_code_hash text,
  p_ttl_minutes integer DEFAULT 10
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_email text := lower(trim(COALESCE(p_email, '')));
  v_code_hash text := lower(trim(COALESCE(p_code_hash, '')));
  v_ttl_minutes integer := LEAST(GREATEST(COALESCE(p_ttl_minutes, 10), 1), 60);
  v_cooldown_seconds integer := 60;
  v_user public.users%ROWTYPE;
  v_existing_otp public.lb_email_otps%ROWTYPE;
  v_remaining_secs integer;
  v_expires_at timestamp with time zone;
BEGIN
  IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'should_send', false,
      'code', 'INVALID_EMAIL',
      'message', 'Please enter a valid email address.'
    );
  END IF;

  IF v_code_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'should_send', false,
      'code', 'INVALID_OTP_HASH',
      'message', 'OTP hash must be a 64-character lowercase SHA-256 hex digest.'
    );
  END IF;

  SELECT * INTO v_user FROM public.users WHERE lower(email) = v_email LIMIT 1;
  IF NOT FOUND OR v_user.email_verified THEN
    -- Non-enumerating: do not leak account existence or verification status
    RETURN jsonb_build_object(
      'ok', true,
      'should_send', false,
      'username', NULL,
      'email', v_email,
      'expires_at', NULL
    );
  END IF;

  SELECT * INTO v_existing_otp FROM public.lb_email_otps WHERE user_id = v_user.id LIMIT 1;
  IF FOUND THEN
    v_remaining_secs := ceil(
      extract(epoch FROM (
        (v_existing_otp.last_sent_at + make_interval(secs => v_cooldown_seconds)) - now()
      ))
    )::integer;
    IF v_remaining_secs > 0 THEN
      RETURN jsonb_build_object(
        'ok', false,
        'should_send', false,
        'code', 'OTP_COOLDOWN',
        'retry_after_seconds', v_remaining_secs,
        'message', 'Please wait ' || v_remaining_secs || ' seconds before requesting another code.'
      );
    END IF;
  END IF;

  v_expires_at := now() + make_interval(mins => v_ttl_minutes);
  INSERT INTO public.lb_email_otps (user_id, email, code_hash, attempts, max_attempts, expires_at, last_sent_at)
  VALUES (
    v_user.id,
    v_email,
    v_code_hash,
    0,
    5,
    v_expires_at,
    now()
  )
  ON CONFLICT (user_id) DO UPDATE
  SET email = EXCLUDED.email,
      code_hash = EXCLUDED.code_hash,
      attempts = 0,
      expires_at = EXCLUDED.expires_at,
      last_sent_at = now();

  RETURN jsonb_build_object(
    'ok', true,
    'should_send', true,
    'username', v_user.username,
    'email', v_email,
    'expires_at', v_expires_at
  );
END;
$$;

-- Allow immediate retry if the email provider failed during signup/resend
CREATE OR REPLACE FUNCTION public.lb_service_clear_otp_cooldown(p_email text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
BEGIN
  UPDATE public.lb_email_otps
  SET last_sent_at = now() - interval '10 minutes'
  WHERE lower(email) = lower(trim(COALESCE(p_email, '')));
END;
$$;

REVOKE ALL ON FUNCTION public.lb_register_pending_user(text, text, text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.lb_issue_email_otp(text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.lb_service_clear_otp_cooldown(text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.lb_register_pending_user(text, text, text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.lb_issue_email_otp(text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.lb_service_clear_otp_cooldown(text) TO service_role;

-- Service-role Google Sign-In RPC (called exclusively by `public-auth` after verifying Google ID token)
CREATE OR REPLACE FUNCTION public.lb_service_google_login(
  p_email text,
  p_google_sub text,
  p_display_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_email text := lower(trim(COALESCE(p_email, '')));
  v_sub text := trim(COALESCE(p_google_sub, ''));
  v_base_username text;
  v_candidate text;
  v_suffix integer := 0;
  v_user public.users%ROWTYPE;
  v_token text;
BEGIN
  IF v_email = '' OR v_email NOT LIKE '%_@_%._%' OR v_sub = '' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_GOOGLE_PROFILE', 'message', 'Invalid verified Google profile.');
  END IF;

  -- Prefer exact Google subject match first, then verified email match.
  SELECT * INTO v_user
  FROM public.users u
  WHERE u.google_sub = v_sub
  LIMIT 1;

  IF NOT FOUND THEN
    SELECT * INTO v_user
    FROM public.users u
    WHERE u.email IS NOT NULL AND lower(u.email) = v_email
    LIMIT 1;
  END IF;

  IF FOUND THEN
    IF v_user.google_sub IS NOT NULL AND v_user.google_sub <> v_sub THEN
      RETURN jsonb_build_object('ok', false, 'code', 'GOOGLE_ACCOUNT_MISMATCH', 'message', 'This email is linked to a different Google account.');
    END IF;
    UPDATE public.users
    SET google_sub = COALESCE(google_sub, v_sub),
        email_verified = true,
        email_verified_at = COALESCE(email_verified_at, now())
    WHERE id = v_user.id
    RETURNING * INTO v_user;
  ELSE
    v_base_username := regexp_replace(
      lower(COALESCE(NULLIF(trim(split_part(v_email, '@', 1)), ''), NULLIF(trim(p_display_name), ''))),
      '[^a-z0-9_.-]+',
      '_',
      'g'
    );
    v_base_username := left(trim(BOTH '_.-' FROM v_base_username), 48);
    IF length(v_base_username) < 2 OR v_base_username = 'admin' THEN
      v_base_username := 'user_' || left(v_sub, 8);
    END IF;
    v_candidate := v_base_username;
    WHILE EXISTS (SELECT 1 FROM public.users u WHERE lower(u.username) = lower(v_candidate)) LOOP
      v_suffix := v_suffix + 1;
      v_candidate := left(v_base_username, 40) || '_' || v_suffix::text;
    END LOOP;

    INSERT INTO public.users (
      username,
      email,
      password_hash,
      email_verified,
      email_verified_at,
      must_change_password,
      google_sub,
      has_password
    )
    VALUES (
      v_candidate,
      v_email,
      extensions.crypt(encode(extensions.gen_random_bytes(32), 'hex'), extensions.gen_salt('bf', 10)),
      true,
      now(),
      false,
      v_sub,
      false
    )
    RETURNING * INTO v_user;
  END IF;

  v_token := public._lb_create_session(v_user.id);

  RETURN jsonb_build_object(
    'ok', true,
    'token', v_token,
    'user', jsonb_build_object(
      'id', v_user.id,
      'username', v_user.username,
      'email', v_user.email,
      'must_change_password', v_user.must_change_password,
      'has_password', v_user.has_password
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.lb_service_google_login(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lb_service_google_login(text, text, text) TO service_role;

-- Service-role password reset OTP issuance (called exclusively by `public-auth`)
DROP FUNCTION IF EXISTS public.lb_service_request_password_reset(text, text, integer);
CREATE OR REPLACE FUNCTION public.lb_service_request_password_reset(
  p_email text,
  p_code_hash text,
  p_ttl_minutes integer DEFAULT 10
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_email text := lower(trim(COALESCE(p_email, '')));
  v_hash text := lower(trim(COALESCE(p_code_hash, '')));
  v_ttl integer := GREATEST(5, LEAST(COALESCE(p_ttl_minutes, 10), 60));
  v_user public.users%ROWTYPE;
  v_existing public.lb_password_resets%ROWTYPE;
  v_expires timestamp with time zone;
BEGIN
  IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_EMAIL', 'message', 'Please enter a valid email address.');
  END IF;
  IF v_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_OTP_HASH', 'message', 'Invalid reset code hash.');
  END IF;

  SELECT * INTO v_user
  FROM public.users u
  WHERE u.email IS NOT NULL AND lower(u.email) = v_email
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'should_send', false);
  END IF;

  SELECT * INTO v_existing
  FROM public.lb_password_resets r
  WHERE r.user_id = v_user.id
  FOR UPDATE;

  IF FOUND AND v_existing.last_sent_at > (now() - interval '60 seconds') THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'OTP_COOLDOWN',
      'should_send', false,
      'message', 'Please wait 60 seconds before requesting another reset code.'
    );
  END IF;

  v_expires := now() + make_interval(mins => v_ttl);

  INSERT INTO public.lb_password_resets (user_id, email, code_hash, attempts, max_attempts, expires_at, last_sent_at)
  VALUES (v_user.id, v_email, v_hash, 0, 5, v_expires, now())
  ON CONFLICT (user_id) DO UPDATE
  SET email = EXCLUDED.email,
      code_hash = EXCLUDED.code_hash,
      attempts = 0,
      max_attempts = 5,
      expires_at = EXCLUDED.expires_at,
      last_sent_at = now();

  RETURN jsonb_build_object(
    'ok', true,
    'should_send', true,
    'email', v_email,
    'username', v_user.username,
    'expires_at', v_expires
  );
END;
$$;

DROP FUNCTION IF EXISTS public.lb_service_clear_reset_cooldown(text);
CREATE OR REPLACE FUNCTION public.lb_service_clear_reset_cooldown(p_email text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
BEGIN
  DELETE FROM public.lb_password_resets
  WHERE lower(email) = lower(trim(COALESCE(p_email, '')));
END;
$$;

REVOKE ALL ON FUNCTION public.lb_service_request_password_reset(text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.lb_service_clear_reset_cooldown(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lb_service_request_password_reset(text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.lb_service_clear_reset_cooldown(text) TO service_role;

-- -----------------------------------------------------------------------------
-- 6. Public Auth & Session RPCs (callable by `anon` / `authenticated`)
-- -----------------------------------------------------------------------------

-- Login with username OR email
CREATE OR REPLACE FUNCTION public.lb_login(p_username text, p_password text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_clean text := trim(COALESCE(p_username, ''));
  v_ip text := public._lb_client_ip();
  v_user public.users%ROWTYPE;
  v_token text;
BEGIN
  IF v_ip IS NOT NULL THEN
    PERFORM public._lb_check_rate_limit('login:ip:' || v_ip, 20, interval '10 minutes');
  END IF;
  IF length(v_clean) > 0 THEN
    PERFORM public._lb_check_rate_limit('login:id:' || lower(v_clean), 10, interval '10 minutes');
  END IF;

  IF v_clean = '' OR p_password IS NULL OR p_password = '' THEN
    RAISE EXCEPTION 'Invalid username or password' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_user
  FROM public.users u
  WHERE lower(u.username) = lower(v_clean)
     OR (u.email IS NOT NULL AND lower(u.email) = lower(v_clean))
  ORDER BY (lower(u.username) = lower(v_clean)) DESC
  LIMIT 1;

  IF NOT FOUND OR NOT public._lb_verify_password(p_password, v_user.password_hash) THEN
    RAISE EXCEPTION 'Invalid username or password' USING ERRCODE = 'P0001';
  END IF;

  IF NOT v_user.email_verified THEN
    RAISE EXCEPTION 'EMAIL_NOT_VERIFIED: Please verify your email before signing in.'
      USING ERRCODE = 'P0001';
  END IF;

  -- Clear identifier rate-limit bucket on successful authentication
  DELETE FROM public.lb_rate_limits WHERE bucket_key = 'login:id:' || lower(v_clean);

  v_token := public._lb_create_session(v_user.id);

  RETURN jsonb_build_object(
    'token', v_token,
    'user', jsonb_build_object(
      'id', v_user.id,
      'username', v_user.username,
      'email', v_user.email,
      'must_change_password', v_user.must_change_password,
      'has_password', v_user.has_password
    )
  );
END;
$$;

-- Verify 6-digit email OTP against stored lowercase SHA-256 hex `code_hash`
CREATE OR REPLACE FUNCTION public.lb_verify_email(p_email text, p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_email text := lower(trim(COALESCE(p_email, '')));
  v_code text := trim(COALESCE(p_code, ''));
  v_code_hash text;
  v_ip text := public._lb_client_ip();
  v_user public.users%ROWTYPE;
  v_otp public.lb_email_otps%ROWTYPE;
BEGIN
  IF v_ip IS NOT NULL THEN
    PERFORM public._lb_check_rate_limit('verify:ip:' || v_ip, 20, interval '10 minutes');
  END IF;
  IF length(v_email) > 0 THEN
    PERFORM public._lb_check_rate_limit('verify:email:' || v_email, 15, interval '10 minutes');
  END IF;

  IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' OR v_code !~ '^[0-9]{6}$' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'verified', false,
      'code', 'INVALID_OTP',
      'message', 'Invalid verification code. Please check the 6-digit code and try again.'
    );
  END IF;

  SELECT * INTO v_user FROM public.users WHERE lower(email) = v_email LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'verified', false,
      'code', 'INVALID_OTP',
      'message', 'Invalid verification code. Please check the 6-digit code and try again.'
    );
  END IF;

  IF v_user.email_verified THEN
    RETURN jsonb_build_object(
      'ok', true,
      'verified', true,
      'code', 'ALREADY_VERIFIED',
      'message', 'Email verified! You can now sign in.'
    );
  END IF;

  SELECT * INTO v_otp FROM public.lb_email_otps WHERE user_id = v_user.id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'verified', false,
      'code', 'OTP_EXPIRED',
      'message', 'Verification code has expired. Please request a new one.'
    );
  END IF;

  IF v_otp.attempts >= v_otp.max_attempts THEN
    RETURN jsonb_build_object(
      'ok', false,
      'verified', false,
      'code', 'OTP_LOCKED',
      'message', 'Too many failed verification attempts. Please request a new code.'
    );
  END IF;

  IF v_otp.expires_at <= now() THEN
    RETURN jsonb_build_object(
      'ok', false,
      'verified', false,
      'code', 'OTP_EXPIRED',
      'message', 'Verification code has expired. Please request a new one.'
    );
  END IF;

  v_code_hash := encode(extensions.digest(convert_to(v_code, 'UTF8'), 'sha256'), 'hex');
  IF NOT public._lb_constant_time_eq(v_code_hash, lower(v_otp.code_hash)) THEN
    UPDATE public.lb_email_otps SET attempts = attempts + 1 WHERE user_id = v_user.id;
    IF v_otp.attempts + 1 >= v_otp.max_attempts THEN
      RETURN jsonb_build_object(
        'ok', false,
        'verified', false,
        'code', 'OTP_LOCKED',
        'message', 'Too many failed verification attempts. Please request a new code.'
      );
    END IF;
    RETURN jsonb_build_object(
      'ok', false,
      'verified', false,
      'code', 'INVALID_OTP',
      'message', 'Invalid verification code. Please check the 6-digit code and try again.'
    );
  END IF;

  UPDATE public.users
  SET email_verified = true,
      email_verified_at = now()
  WHERE id = v_user.id;

  DELETE FROM public.lb_email_otps WHERE user_id = v_user.id;
  DELETE FROM public.lb_rate_limits WHERE bucket_key = 'verify:email:' || v_email;
  PERFORM public._lb_seed_user_defaults(v_user.id);

  RETURN jsonb_build_object(
    'ok', true,
    'verified', true,
    'code', 'EMAIL_VERIFIED',
    'message', 'Email verified successfully. You may now sign in.'
  );
END;
$$;

-- Current session profile (allowed even when must_change_password = true)
CREATE OR REPLACE FUNCTION public.lb_me(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
BEGIN
  v_user := public._lb_require_session(p_token, false);
  RETURN jsonb_build_object(
    'id', v_user.id,
    'username', v_user.username,
    'email', v_user.email,
    'must_change_password', v_user.must_change_password,
    'has_password', v_user.has_password
  );
END;
$$;

-- Logout (revokes session token hash)
CREATE OR REPLACE FUNCTION public.lb_logout(p_token text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
BEGIN
  IF p_token IS NOT NULL AND length(trim(p_token)) > 0 THEN
    DELETE FROM public.lb_sessions
    WHERE token_hash = public._lb_sha256_hex(trim(p_token));
  END IF;
  RETURN true;
END;
$$;

-- Change own password, revoke old sessions, clear must_change_password, and rotate token
CREATE OR REPLACE FUNCTION public.lb_change_password(
  p_token text,
  p_current_password text,
  p_new_password text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_new_token text;
BEGIN
  v_user := public._lb_require_session(p_token, false);

  IF p_new_password IS NULL OR length(p_new_password) < 6 OR length(p_new_password) > 128 THEN
    RETURN jsonb_build_object('ok', false);
  END IF;

  IF NOT public._lb_verify_password(p_current_password, v_user.password_hash) THEN
    RETURN jsonb_build_object('ok', false);
  END IF;

  UPDATE public.users
  SET password_hash = extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)),
      must_change_password = false,
      has_password = true
  WHERE id = v_user.id;

  DELETE FROM public.lb_sessions WHERE user_id = v_user.id;
  v_new_token := public._lb_create_session(v_user.id);

  RETURN jsonb_build_object(
    'ok', true,
    'token', v_new_token,
    'user', jsonb_build_object(
      'id', v_user.id,
      'username', v_user.username,
      'email', v_user.email,
      'must_change_password', false,
      'has_password', true
    )
  );
END;
$$;

-- Set an initial password for Google-only accounts (has_password = false)
DROP FUNCTION IF EXISTS public.lb_set_password(text, text);
CREATE OR REPLACE FUNCTION public.lb_set_password(
  p_token text,
  p_new_password text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_new_token text;
BEGIN
  v_user := public._lb_require_session(p_token, false);

  IF v_user.has_password THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'PASSWORD_ALREADY_SET',
      'message', 'A password is already set for this account. Use change password instead.'
    );
  END IF;

  IF p_new_password IS NULL OR length(p_new_password) < 6 OR length(p_new_password) > 128 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'INVALID_PASSWORD',
      'message', 'Password must be between 6 and 128 characters.'
    );
  END IF;

  UPDATE public.users
  SET password_hash = extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)),
      must_change_password = false,
      has_password = true
  WHERE id = v_user.id;

  DELETE FROM public.lb_sessions WHERE user_id = v_user.id;
  v_new_token := public._lb_create_session(v_user.id);

  RETURN jsonb_build_object(
    'ok', true,
    'token', v_new_token,
    'user', jsonb_build_object(
      'id', v_user.id,
      'username', v_user.username,
      'email', v_user.email,
      'must_change_password', false,
      'has_password', true
    )
  );
END;
$$;

-- Change own username with format validation and uniqueness check
DROP FUNCTION IF EXISTS public.lb_change_username(text, text);
CREATE OR REPLACE FUNCTION public.lb_change_username(
  p_token text,
  p_new_username text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_clean text := lower(trim(COALESCE(p_new_username, '')));
BEGIN
  v_user := public._lb_require_session(p_token, false);

  PERFORM public._lb_check_rate_limit('change_user:' || v_user.id::text, 10, interval '10 minutes');

  IF v_clean !~ '^[a-z0-9][a-z0-9._-]{1,63}$' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'INVALID_USERNAME',
      'message', 'Username must be 2-64 characters using lowercase letters, numbers, dots, underscores, or hyphens.'
    );
  END IF;

  IF v_clean = 'admin' AND lower(v_user.username) <> 'admin' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'USERNAME_TAKEN',
      'message', 'This username is not available.'
    );
  END IF;

  IF lower(v_user.username) = v_clean THEN
    RETURN jsonb_build_object(
      'ok', true,
      'user', jsonb_build_object(
        'id', v_user.id,
        'username', v_user.username,
        'email', v_user.email,
        'must_change_password', v_user.must_change_password,
        'has_password', v_user.has_password
      )
    );
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.users u
    WHERE lower(u.username) = v_clean AND u.id <> v_user.id
  ) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'USERNAME_TAKEN',
      'message', 'This username is already taken.'
    );
  END IF;

  UPDATE public.users
  SET username = v_clean
  WHERE id = v_user.id
  RETURNING * INTO v_user;

  RETURN jsonb_build_object(
    'ok', true,
    'user', jsonb_build_object(
      'id', v_user.id,
      'username', v_user.username,
      'email', v_user.email,
      'must_change_password', v_user.must_change_password,
      'has_password', v_user.has_password
    )
  );
EXCEPTION
  WHEN unique_violation THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'USERNAME_TAKEN',
      'message', 'This username is already taken.'
    );
END;
$$;

-- Reset password using 6-digit email OTP from `public.lb_password_resets`
DROP FUNCTION IF EXISTS public.lb_reset_password(text, text, text);
CREATE OR REPLACE FUNCTION public.lb_reset_password(
  p_email text,
  p_code text,
  p_new_password text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_email text := lower(trim(COALESCE(p_email, '')));
  v_code text := trim(COALESCE(p_code, ''));
  v_code_hash text;
  v_ip text := public._lb_client_ip();
  v_user public.users%ROWTYPE;
  v_reset public.lb_password_resets%ROWTYPE;
BEGIN
  IF v_ip IS NOT NULL THEN
    PERFORM public._lb_check_rate_limit('reset_pw:ip:' || v_ip, 20, interval '10 minutes');
  END IF;
  IF length(v_email) > 0 THEN
    PERFORM public._lb_check_rate_limit('reset_pw:email:' || v_email, 15, interval '10 minutes');
  END IF;

  IF p_new_password IS NULL OR length(p_new_password) < 6 OR length(p_new_password) > 128 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'INVALID_PASSWORD',
      'message', 'Password must be between 6 and 128 characters.'
    );
  END IF;

  IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' OR v_code !~ '^[0-9]{6}$' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'INVALID_OTP',
      'message', 'Invalid reset code. Please check the 6-digit code and try again.'
    );
  END IF;

  SELECT * INTO v_user
  FROM public.users u
  WHERE u.email IS NOT NULL AND lower(u.email) = v_email
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'INVALID_OTP',
      'message', 'Invalid reset code. Please check the 6-digit code and try again.'
    );
  END IF;

  SELECT * INTO v_reset
  FROM public.lb_password_resets r
  WHERE r.user_id = v_user.id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'OTP_EXPIRED',
      'message', 'Reset code has expired. Please request a new one.'
    );
  END IF;

  IF v_reset.attempts >= v_reset.max_attempts THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'OTP_LOCKED',
      'message', 'Too many failed reset attempts. Please request a new code.'
    );
  END IF;

  IF v_reset.expires_at <= now() THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'OTP_EXPIRED',
      'message', 'Reset code has expired. Please request a new one.'
    );
  END IF;

  v_code_hash := public._lb_sha256_hex(v_code);
  IF NOT public._lb_constant_time_eq(v_code_hash, lower(v_reset.code_hash)) THEN
    UPDATE public.lb_password_resets SET attempts = attempts + 1 WHERE user_id = v_user.id;
    IF v_reset.attempts + 1 >= v_reset.max_attempts THEN
      RETURN jsonb_build_object(
        'ok', false,
        'code', 'OTP_LOCKED',
        'message', 'Too many failed reset attempts. Please request a new code.'
      );
    END IF;
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'INVALID_OTP',
      'message', 'Invalid reset code. Please check the 6-digit code and try again.'
    );
  END IF;

  UPDATE public.users
  SET password_hash = extensions.crypt(p_new_password, extensions.gen_salt('bf', 10)),
      has_password = true,
      must_change_password = false,
      email_verified = true,
      email_verified_at = COALESCE(email_verified_at, now())
  WHERE id = v_user.id;

  DELETE FROM public.lb_password_resets WHERE user_id = v_user.id;
  DELETE FROM public.lb_sessions WHERE user_id = v_user.id;
  DELETE FROM public.lb_rate_limits WHERE bucket_key = 'reset_pw:email:' || v_email;

  RETURN jsonb_build_object(
    'ok', true,
    'code', 'PASSWORD_RESET',
    'message', 'Password reset successfully. You can now sign in.'
  );
END;
$$;

-- Permanently delete the authenticated user's account and all cascading data
CREATE OR REPLACE FUNCTION public.lb_delete_account(
  p_token text,
  p_current_password text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
BEGIN
  v_user := public._lb_require_session(p_token, false);

  IF p_current_password IS NULL OR length(p_current_password) = 0 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'INVALID_PASSWORD',
      'message', 'Current password is required.'
    );
  END IF;

  IF NOT public._lb_verify_password(p_current_password, v_user.password_hash) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'INVALID_PASSWORD',
      'message', 'Current password is incorrect.'
    );
  END IF;

  DELETE FROM public.users WHERE id = v_user.id;

  RETURN jsonb_build_object(
    'ok', true,
    'message', 'Account permanently deleted.'
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. Workspace, Categories, Tags, Logs, Import/Export & API Tokens RPCs
-- -----------------------------------------------------------------------------

DROP FUNCTION IF EXISTS public.lb_get_workspace(text, integer, integer, text, uuid, text[], text, date, boolean);
CREATE OR REPLACE FUNCTION public.lb_get_workspace(
  p_token text,
  p_page integer DEFAULT 1,
  p_page_size integer DEFAULT 20
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_page integer := GREATEST(COALESCE(p_page, 1), 1);
  v_page_size integer := LEAST(GREATEST(COALESCE(p_page_size, 20), 1), 500);
  v_offset integer := (v_page - 1) * v_page_size;
  v_total_logs integer;
  v_pinned_logs integer;
  v_total_categories integer;
  v_total_tags integer;
  v_categories jsonb;
  v_tags jsonb;
  v_logs jsonb;
  v_by_category jsonb;
  v_by_tag jsonb;
  v_by_day jsonb;
BEGIN
  v_user := public._lb_require_session(p_token, true);

  SELECT count(*)::integer, count(*) FILTER (WHERE pinned)::integer
  INTO v_total_logs, v_pinned_logs
  FROM public.logs WHERE user_id = v_user.id;

  SELECT count(*)::integer INTO v_total_categories FROM public.categories WHERE user_id = v_user.id;
  SELECT count(*)::integer INTO v_total_tags FROM public.tags WHERE user_id = v_user.id;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', c.id,
      'name', c.name,
      'color', c.color,
      'created_at', to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'log_count', COALESCE(lc.cnt, 0)
    ) ORDER BY lower(c.name)
  ), '[]'::jsonb)
  INTO v_categories
  FROM public.categories c
  LEFT JOIN (
    SELECT category_id, count(*)::integer AS cnt
    FROM public.logs
    WHERE user_id = v_user.id AND category_id IS NOT NULL
    GROUP BY category_id
  ) lc ON lc.category_id = c.id
  WHERE c.user_id = v_user.id;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', t.id,
      'name', t.name,
      'color', t.color,
      'created_at', to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'usage_count', COALESCE(tc.cnt, 0)
    ) ORDER BY lower(t.name)
  ), '[]'::jsonb)
  INTO v_tags
  FROM public.tags t
  LEFT JOIN (
    SELECT tag_id, count(*)::integer AS cnt
    FROM public.log_tags
    WHERE user_id = v_user.id
    GROUP BY tag_id
  ) tc ON tc.tag_id = t.id
  WHERE t.user_id = v_user.id;

  SELECT COALESCE(jsonb_agg(public._lb_serialize_log(sub.id, v_user.id)), '[]'::jsonb)
  INTO v_logs
  FROM (
    SELECT l.id
    FROM public.logs l
    WHERE l.user_id = v_user.id
    ORDER BY l.pinned DESC, l.created_at DESC, l.id DESC
    LIMIT v_page_size OFFSET v_offset
  ) sub;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'category_id', COALESCE(l.category_id::text, '__uncategorized__'),
      'category_name', COALESCE(c.name, 'Uncategorized'),
      'category_color', COALESCE(c.color, '#64748b'),
      'count', cnt
    ) ORDER BY cnt DESC
  ), '[]'::jsonb)
  INTO v_by_category
  FROM (
    SELECT category_id, count(*)::integer AS cnt
    FROM public.logs
    WHERE user_id = v_user.id
    GROUP BY category_id
  ) l
  LEFT JOIN public.categories c ON c.id = l.category_id AND c.user_id = v_user.id;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'tag_id', t.id,
      'tag_name', t.name,
      'tag_color', t.color,
      'count', tc.cnt
    ) ORDER BY tc.cnt DESC, lower(t.name)
  ), '[]'::jsonb)
  INTO v_by_tag
  FROM (
    SELECT tag_id, count(*)::integer AS cnt
    FROM public.log_tags
    WHERE user_id = v_user.id
    GROUP BY tag_id
  ) tc
  JOIN public.tags t ON t.id = tc.tag_id AND t.user_id = v_user.id;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'day', d.day_key,
      'count', d.cnt
    ) ORDER BY d.day_key DESC
  ), '[]'::jsonb)
  INTO v_by_day
  FROM (
    SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day_key,
           count(*)::integer AS cnt
    FROM public.logs
    WHERE user_id = v_user.id
    GROUP BY day_key
    ORDER BY day_key DESC
    LIMIT 90
  ) d;

  RETURN jsonb_build_object(
    'categories', v_categories,
    'tags', v_tags,
    'logs', v_logs,
    'total_count', v_total_logs,
    'page', v_page,
    'page_size', v_page_size,
    'stats', jsonb_build_object(
      'total_logs', v_total_logs,
      'pinned_logs', v_pinned_logs,
      'total_categories', v_total_categories,
      'total_tags', v_total_tags,
      'by_category', v_by_category,
      'by_tag', v_by_tag,
      'by_day', v_by_day
    )
  );
END;
$$;

-- Categories
CREATE OR REPLACE FUNCTION public.lb_create_category(
  p_token text,
  p_name text,
  p_color text DEFAULT '#3b82f6'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_name text := trim(COALESCE(p_name, ''));
  v_color text := COALESCE(NULLIF(trim(p_color), ''), '#3b82f6');
  v_cat public.categories%ROWTYPE;
BEGIN
  v_user := public._lb_require_session(p_token, true);
  IF length(v_name) = 0 OR length(v_name) > 64 THEN
    RAISE EXCEPTION 'Category name must be between 1 and 64 characters.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.categories (user_id, name, color)
  VALUES (v_user.id, v_name, v_color)
  RETURNING * INTO v_cat;

  RETURN jsonb_build_object(
    'id', v_cat.id,
    'name', v_cat.name,
    'color', v_cat.color,
    'created_at', to_char(v_cat.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'log_count', 0
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.lb_update_category(
  p_token text,
  p_id uuid,
  p_name text,
  p_color text DEFAULT '#3b82f6'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_name text := trim(COALESCE(p_name, ''));
  v_color text := COALESCE(NULLIF(trim(p_color), ''), '#3b82f6');
  v_cat public.categories%ROWTYPE;
  v_cnt integer;
BEGIN
  v_user := public._lb_require_session(p_token, true);
  IF length(v_name) = 0 OR length(v_name) > 64 THEN
    RAISE EXCEPTION 'Category name must be between 1 and 64 characters.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.categories
  SET name = v_name,
      color = v_color
  WHERE id = p_id AND user_id = v_user.id
  RETURNING * INTO v_cat;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Category not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT count(*)::integer INTO v_cnt FROM public.logs WHERE category_id = v_cat.id AND user_id = v_user.id;
  RETURN jsonb_build_object(
    'id', v_cat.id,
    'name', v_cat.name,
    'color', v_cat.color,
    'created_at', to_char(v_cat.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'log_count', v_cnt
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.lb_delete_category(p_token text, p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
BEGIN
  v_user := public._lb_require_session(p_token, true);
  UPDATE public.logs SET category_id = NULL WHERE category_id = p_id AND user_id = v_user.id;
  DELETE FROM public.categories WHERE id = p_id AND user_id = v_user.id;
  RETURN true;
END;
$$;

-- Tags
CREATE OR REPLACE FUNCTION public.lb_create_or_get_tag(
  p_token text,
  p_name text,
  p_color text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_name text := trim(regexp_replace(COALESCE(p_name, ''), '^#+', ''));
  v_color text := COALESCE(NULLIF(trim(p_color), ''), '#64748b');
  v_tag public.tags%ROWTYPE;
  v_cnt integer;
BEGIN
  v_user := public._lb_require_session(p_token, true);
  IF length(v_name) = 0 OR length(v_name) > 64 THEN
    RAISE EXCEPTION 'Tag name must be between 1 and 64 characters.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_tag FROM public.tags WHERE user_id = v_user.id AND lower(name) = lower(v_name) LIMIT 1;
  IF NOT FOUND THEN
    INSERT INTO public.tags (user_id, name, color)
    VALUES (v_user.id, v_name, v_color)
    ON CONFLICT (user_id, lower(name)) DO NOTHING
    RETURNING * INTO v_tag;

    IF v_tag.id IS NULL THEN
      SELECT * INTO v_tag FROM public.tags WHERE user_id = v_user.id AND lower(name) = lower(v_name) LIMIT 1;
    END IF;
  END IF;

  SELECT count(*)::integer INTO v_cnt FROM public.log_tags WHERE tag_id = v_tag.id AND user_id = v_user.id;
  RETURN jsonb_build_object(
    'id', v_tag.id,
    'name', v_tag.name,
    'color', v_tag.color,
    'created_at', to_char(v_tag.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'usage_count', v_cnt
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.lb_update_tag(
  p_token text,
  p_id uuid,
  p_name text,
  p_color text DEFAULT '#64748b'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_name text := trim(regexp_replace(COALESCE(p_name, ''), '^#+', ''));
  v_color text := COALESCE(NULLIF(trim(p_color), ''), '#64748b');
  v_tag public.tags%ROWTYPE;
  v_cnt integer;
BEGIN
  v_user := public._lb_require_session(p_token, true);
  IF length(v_name) = 0 OR length(v_name) > 64 THEN
    RAISE EXCEPTION 'Tag name must be between 1 and 64 characters.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.tags
  SET name = v_name,
      color = v_color
  WHERE id = p_id AND user_id = v_user.id
  RETURNING * INTO v_tag;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tag not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT count(*)::integer INTO v_cnt FROM public.log_tags WHERE tag_id = v_tag.id AND user_id = v_user.id;
  RETURN jsonb_build_object(
    'id', v_tag.id,
    'name', v_tag.name,
    'color', v_tag.color,
    'created_at', to_char(v_tag.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'usage_count', v_cnt
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.lb_delete_tag(p_token text, p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
BEGIN
  v_user := public._lb_require_session(p_token, true);
  DELETE FROM public.log_tags WHERE tag_id = p_id AND user_id = v_user.id;
  DELETE FROM public.tags WHERE id = p_id AND user_id = v_user.id;
  RETURN true;
END;
$$;

-- Logs
CREATE OR REPLACE FUNCTION public.lb_create_log(
  p_token text,
  p_message text,
  p_category_id uuid DEFAULT NULL,
  p_tags text[] DEFAULT '{}'::text[],
  p_pinned boolean DEFAULT false,
  p_created_at timestamp with time zone DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_msg text := trim(COALESCE(p_message, ''));
  v_safe_cat_id uuid := NULL;
  v_created_at timestamp with time zone := COALESCE(p_created_at, now());
  v_log_id uuid;
BEGIN
  v_user := public._lb_require_session(p_token, true);
  IF length(v_msg) = 0 THEN
    RAISE EXCEPTION 'Message is required' USING ERRCODE = '22023';
  END IF;

  IF p_category_id IS NOT NULL THEN
    SELECT id INTO v_safe_cat_id
    FROM public.categories
    WHERE id = p_category_id AND user_id = v_user.id;
  END IF;

  INSERT INTO public.logs (user_id, message, category_id, pinned, created_at, updated_at)
  VALUES (v_user.id, v_msg, v_safe_cat_id, COALESCE(p_pinned, false), v_created_at, now())
  RETURNING id INTO v_log_id;

  PERFORM public._lb_replace_log_tags_by_name(v_log_id, v_user.id, p_tags);

  RETURN public._lb_serialize_log(v_log_id, v_user.id);
END;
$$;

DROP FUNCTION IF EXISTS public.lb_update_log(text, uuid, text, uuid, boolean, text[], boolean);
CREATE OR REPLACE FUNCTION public.lb_update_log(
  p_token text,
  p_id uuid,
  p_message text,
  p_category_id uuid DEFAULT NULL,
  p_clear_category boolean DEFAULT false,
  p_tags text[] DEFAULT NULL,
  p_pinned boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_msg text := trim(COALESCE(p_message, ''));
  v_existing public.logs%ROWTYPE;
  v_next_cat_id uuid;
BEGIN
  v_user := public._lb_require_session(p_token, true);
  IF length(v_msg) = 0 THEN
    RAISE EXCEPTION 'Message is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_existing FROM public.logs WHERE id = p_id AND user_id = v_user.id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Log not found' USING ERRCODE = 'P0002';
  END IF;

  IF COALESCE(p_clear_category, false) THEN
    v_next_cat_id := NULL;
  ELSIF p_category_id IS NOT NULL THEN
    SELECT id INTO v_next_cat_id FROM public.categories WHERE id = p_category_id AND user_id = v_user.id;
  ELSE
    v_next_cat_id := v_existing.category_id;
  END IF;

  UPDATE public.logs
  SET message = v_msg,
      category_id = v_next_cat_id,
      pinned = COALESCE(p_pinned, v_existing.pinned),
      updated_at = now()
  WHERE id = p_id AND user_id = v_user.id;

  IF p_tags IS NOT NULL THEN
    PERFORM public._lb_replace_log_tags_by_name(p_id, v_user.id, p_tags);
  END IF;

  RETURN public._lb_serialize_log(p_id, v_user.id);
END;
$$;

DROP FUNCTION IF EXISTS public.lb_delete_log(text, uuid);
CREATE OR REPLACE FUNCTION public.lb_delete_log(p_token text, p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
BEGIN
  v_user := public._lb_require_session(p_token, true);
  DELETE FROM public.log_tags WHERE log_id = p_id AND user_id = v_user.id;
  DELETE FROM public.logs WHERE id = p_id AND user_id = v_user.id;
  RETURN true;
END;
$$;

DROP FUNCTION IF EXISTS public.lb_toggle_pin(text, uuid);
CREATE OR REPLACE FUNCTION public.lb_toggle_pin(p_token text, p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
BEGIN
  v_user := public._lb_require_session(p_token, true);
  UPDATE public.logs
  SET pinned = NOT pinned,
      updated_at = now()
  WHERE id = p_id AND user_id = v_user.id;
  RETURN FOUND;
END;
$$;

-- Import / Export
DROP FUNCTION IF EXISTS public.lb_import_logs(text, jsonb);
CREATE OR REPLACE FUNCTION public.lb_import_logs(p_token text, p_records jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_item jsonb;
  v_msg text;
  v_cat_name text;
  v_cat_id uuid;
  v_tags text[];
  v_pinned boolean;
  v_created_at timestamp with time zone;
  v_log_id uuid;
  v_imported integer := 0;
  v_skipped integer := 0;
  v_failed integer := 0;
  v_errors jsonb := '[]'::jsonb;
BEGIN
  v_user := public._lb_require_session(p_token, true);

  IF p_records IS NULL OR jsonb_typeof(p_records) <> 'array' THEN
    RETURN jsonb_build_object('imported', 0, 'skipped', 0, 'failed', 0, 'errors', jsonb_build_array('p_records must be a JSON array'));
  END IF;

  IF jsonb_array_length(p_records) > 500 THEN
    RAISE EXCEPTION 'Import batch exceeds 500 records limit.' USING ERRCODE = '22023';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_records) LOOP
    BEGIN
      v_msg := trim(COALESCE(v_item->>'message', ''));
      IF length(v_msg) = 0 THEN
        v_failed := v_failed + 1;
        IF jsonb_array_length(v_errors) < 20 THEN
          v_errors := v_errors || to_jsonb('Skipped record with empty message'::text);
        END IF;
        CONTINUE;
      END IF;

      v_cat_name := NULLIF(trim(COALESCE(v_item->>'category', '')), '');
      v_cat_id := NULL;
      IF v_cat_name IS NOT NULL AND lower(v_cat_name) <> 'uncategorized' THEN
        SELECT id INTO v_cat_id
        FROM public.categories
        WHERE user_id = v_user.id AND lower(name) = lower(v_cat_name)
        LIMIT 1;

        IF v_cat_id IS NULL THEN
          INSERT INTO public.categories (user_id, name, color)
          VALUES (v_user.id, v_cat_name, '#3b82f6')
          ON CONFLICT (user_id, lower(name)) DO NOTHING
          RETURNING id INTO v_cat_id;

          IF v_cat_id IS NULL THEN
            SELECT id INTO v_cat_id
            FROM public.categories
            WHERE user_id = v_user.id AND lower(name) = lower(v_cat_name)
            LIMIT 1;
          END IF;
        END IF;
      END IF;

      v_pinned := COALESCE((v_item->>'pinned')::boolean, false);
      BEGIN
        v_created_at := COALESCE(NULLIF(trim(v_item->>'created_at'), '')::timestamp with time zone, now());
      EXCEPTION WHEN OTHERS THEN
        v_created_at := now();
      END;

      IF EXISTS (
        SELECT 1 FROM public.logs
        WHERE user_id = v_user.id
          AND trim(message) = v_msg
          AND date_trunc('second', created_at) = date_trunc('second', v_created_at)
      ) THEN
        v_skipped := v_skipped + 1;
        CONTINUE;
      END IF;

      INSERT INTO public.logs (user_id, message, category_id, pinned, created_at, updated_at)
      VALUES (v_user.id, v_msg, v_cat_id, v_pinned, v_created_at, now())
      RETURNING id INTO v_log_id;

      IF jsonb_typeof(v_item->'tags') = 'array' THEN
        SELECT COALESCE(array_agg(value), '{}'::text[])
        INTO v_tags
        FROM jsonb_array_elements_text(v_item->'tags') AS value;
        PERFORM public._lb_replace_log_tags_by_name(v_log_id, v_user.id, v_tags);
      END IF;

      v_imported := v_imported + 1;
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed + 1;
      IF jsonb_array_length(v_errors) < 20 THEN
        v_errors := v_errors || to_jsonb(SQLERRM);
      END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'imported', v_imported,
    'skipped', v_skipped,
    'failed', v_failed,
    'errors', v_errors
  );
END;
$$;

DROP FUNCTION IF EXISTS public.lb_export_logs(text, text, uuid, text[], text, date, boolean);
DROP FUNCTION IF EXISTS public.lb_export_logs(text);
CREATE OR REPLACE FUNCTION public.lb_export_logs(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
BEGIN
  v_user := public._lb_require_session(p_token, true);
  RETURN COALESCE((
    SELECT jsonb_agg(public._lb_serialize_log(l.id, v_user.id) ORDER BY l.pinned DESC, l.created_at DESC)
    FROM public.logs l
    WHERE l.user_id = v_user.id
  ), '[]'::jsonb);
END;
$$;

-- API Tokens (stored hashed; raw_token returned ONLY once upon creation)
DROP FUNCTION IF EXISTS public.lb_list_api_tokens(text);
CREATE OR REPLACE FUNCTION public.lb_list_api_tokens(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
BEGIN
  v_user := public._lb_require_session(p_token, true);
  RETURN COALESCE((
    SELECT jsonb_agg(
      jsonb_build_object(
        'id', tk.id,
        'name', tk.name,
        'token_prefix', tk.token_prefix,
        'last_used_at', CASE WHEN tk.last_used_at IS NULL THEN NULL
                             ELSE to_char(tk.last_used_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
        'created_at', to_char(tk.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'raw_token', NULL
      ) ORDER BY tk.created_at DESC
    )
    FROM public.lb_api_tokens tk
    WHERE tk.user_id = v_user.id
  ), '[]'::jsonb);
END;
$$;

DROP FUNCTION IF EXISTS public.lb_create_api_token(text, text);
CREATE OR REPLACE FUNCTION public.lb_create_api_token(p_token text, p_name text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_name text := COALESCE(NULLIF(trim(p_name), ''), 'API Token');
  v_raw text;
  v_prefix text;
  v_row public.lb_api_tokens%ROWTYPE;
BEGIN
  v_user := public._lb_require_session(p_token, true);
  v_raw := 'lb_' || encode(extensions.gen_random_bytes(24), 'hex');
  v_prefix := substr(v_raw, 1, 11) || '…';

  INSERT INTO public.lb_api_tokens (user_id, name, token_prefix, token_hash)
  VALUES (v_user.id, left(v_name, 80), v_prefix, public._lb_sha256_hex(v_raw))
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'name', v_row.name,
    'token_prefix', v_row.token_prefix,
    'last_used_at', NULL,
    'created_at', to_char(v_row.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'raw_token', v_raw
  );
END;
$$;

DROP FUNCTION IF EXISTS public.lb_delete_api_token(text, uuid);
CREATE OR REPLACE FUNCTION public.lb_delete_api_token(p_token text, p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
BEGIN
  v_user := public._lb_require_session(p_token, true);
  DELETE FROM public.lb_api_tokens WHERE id = p_id AND user_id = v_user.id;
  RETURN FOUND;
END;
$$;

-- Bulk actions on logs owned by the authenticated session user (public.lb_sessions)
DROP FUNCTION IF EXISTS public.lb_bulk_logs_action(text, uuid[], text, uuid, text);
CREATE OR REPLACE FUNCTION public.lb_bulk_logs_action(
  p_token text,
  p_ids uuid[],
  p_action text,
  p_category_id uuid DEFAULT NULL,
  p_tag text DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
  v_action text := lower(trim(COALESCE(p_action, '')));
  v_clean_tag text;
  v_tag_id uuid;
  v_affected integer := 0;
BEGIN
  v_user := public._lb_require_session(p_token, true);

  IF p_ids IS NULL OR array_length(p_ids, 1) IS NULL THEN
    RETURN 0;
  END IF;

  IF v_action = 'pin' THEN
    UPDATE public.logs
    SET pinned = true, updated_at = now()
    WHERE user_id = v_user.id AND id = ANY(p_ids);
    GET DIAGNOSTICS v_affected = ROW_COUNT;
    RETURN v_affected;
  ELSIF v_action = 'unpin' THEN
    UPDATE public.logs
    SET pinned = false, updated_at = now()
    WHERE user_id = v_user.id AND id = ANY(p_ids);
    GET DIAGNOSTICS v_affected = ROW_COUNT;
    RETURN v_affected;
  ELSIF v_action = 'delete' THEN
    DELETE FROM public.logs
    WHERE user_id = v_user.id AND id = ANY(p_ids);
    GET DIAGNOSTICS v_affected = ROW_COUNT;
    RETURN v_affected;
  ELSIF v_action = 'category' THEN
    IF p_category_id IS NOT NULL THEN
      PERFORM 1 FROM public.categories
      WHERE id = p_category_id AND user_id = v_user.id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Category not found.' USING ERRCODE = 'P0002';
      END IF;
    END IF;
    UPDATE public.logs
    SET category_id = p_category_id, updated_at = now()
    WHERE user_id = v_user.id AND id = ANY(p_ids);
    GET DIAGNOSTICS v_affected = ROW_COUNT;
    RETURN v_affected;
  ELSIF v_action = 'add_tag' THEN
    v_clean_tag := trim(regexp_replace(COALESCE(p_tag, ''), '^#+', ''));
    IF length(v_clean_tag) = 0 OR length(v_clean_tag) > 64 THEN
      RAISE EXCEPTION 'Tag name must be between 1 and 64 characters.' USING ERRCODE = '22023';
    END IF;

    SELECT id INTO v_tag_id
    FROM public.tags
    WHERE user_id = v_user.id AND lower(name) = lower(v_clean_tag)
    LIMIT 1;

    IF v_tag_id IS NULL THEN
      INSERT INTO public.tags (user_id, name, color)
      VALUES (v_user.id, v_clean_tag, '#64748b')
      ON CONFLICT (user_id, lower(name)) DO NOTHING
      RETURNING id INTO v_tag_id;

      IF v_tag_id IS NULL THEN
        SELECT id INTO v_tag_id
        FROM public.tags
        WHERE user_id = v_user.id AND lower(name) = lower(v_clean_tag)
        LIMIT 1;
      END IF;
    END IF;

    INSERT INTO public.log_tags (log_id, tag_id, user_id)
    SELECT l.id, v_tag_id, v_user.id
    FROM public.logs l
    WHERE l.user_id = v_user.id AND l.id = ANY(p_ids)
    ON CONFLICT (log_id, tag_id) DO NOTHING;
    GET DIAGNOSTICS v_affected = ROW_COUNT;
    RETURN v_affected;
  ELSE
    RAISE EXCEPTION 'Invalid bulk action.' USING ERRCODE = '22023';
  END IF;
END;
$$;

-- Webhook log ingestion authenticated by hashed API token in public.lb_api_tokens
DROP FUNCTION IF EXISTS public.lb_ingest_webhook(text, text, text, text[], boolean);
CREATE OR REPLACE FUNCTION public.lb_ingest_webhook(
  p_raw_token text,
  p_message text,
  p_category text DEFAULT 'Webhook',
  p_tags text[] DEFAULT '{}'::text[],
  p_pinned boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_raw text := trim(COALESCE(p_raw_token, ''));
  v_message text := trim(COALESCE(p_message, ''));
  v_category_name text := trim(COALESCE(p_category, ''));
  v_token_row public.lb_api_tokens%ROWTYPE;
  v_category_id uuid := NULL;
  v_log_id uuid;
BEGIN
  IF length(v_raw) < 10 THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Invalid API token.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_token_row
  FROM public.lb_api_tokens
  WHERE token_hash = public._lb_sha256_hex(v_raw)
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Invalid API token.' USING ERRCODE = '42501';
  END IF;

  IF length(v_message) = 0 OR length(v_message) > 20000 THEN
    RAISE EXCEPTION 'Log message must be between 1 and 20000 characters.' USING ERRCODE = '22023';
  END IF;

  IF length(v_category_name) > 0 THEN
    v_category_name := left(v_category_name, 64);
    SELECT id INTO v_category_id
    FROM public.categories
    WHERE user_id = v_token_row.user_id AND lower(name) = lower(v_category_name)
    LIMIT 1;

    IF v_category_id IS NULL THEN
      INSERT INTO public.categories (user_id, name, color)
      VALUES (v_token_row.user_id, v_category_name, '#3b82f6')
      ON CONFLICT (user_id, lower(name)) DO NOTHING
      RETURNING id INTO v_category_id;

      IF v_category_id IS NULL THEN
        SELECT id INTO v_category_id
        FROM public.categories
        WHERE user_id = v_token_row.user_id AND lower(name) = lower(v_category_name)
        LIMIT 1;
      END IF;
    END IF;
  END IF;

  INSERT INTO public.logs (user_id, message, category_id, pinned)
  VALUES (v_token_row.user_id, v_message, v_category_id, COALESCE(p_pinned, false))
  RETURNING id INTO v_log_id;

  PERFORM public._lb_replace_log_tags_by_name(v_log_id, v_token_row.user_id, p_tags);

  UPDATE public.lb_api_tokens
  SET last_used_at = now()
  WHERE id = v_token_row.id;

  RETURN jsonb_build_object('log', public._lb_serialize_log(v_log_id, v_token_row.user_id));
END;
$$;

-- Periodic cleanup of expired sessions (service_role ONLY)
DROP FUNCTION IF EXISTS public.lb_cleanup_expired_sessions(integer);
CREATE OR REPLACE FUNCTION public.lb_cleanup_expired_sessions(p_batch_size integer DEFAULT 1000)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_batch_size, 1000), 10000));
  v_deleted integer := 0;
BEGIN
  WITH doomed AS (
    SELECT token_hash
    FROM public.lb_sessions
    WHERE expires_at <= now()
    LIMIT v_limit
  )
  DELETE FROM public.lb_sessions s
  USING doomed d
  WHERE s.token_hash = d.token_hash;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.lb_cleanup_expired_sessions(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lb_cleanup_expired_sessions(integer) TO service_role;

-- -----------------------------------------------------------------------------
-- 8. Explicit Function Grants (Least Privilege)
-- -----------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO anon, authenticated;

REVOKE ALL ON FUNCTION
  public.lb_login(text, text),
  public.lb_verify_email(text, text),
  public.lb_reset_password(text, text, text),
  public.lb_me(text),
  public.lb_logout(text),
  public.lb_change_password(text, text, text),
  public.lb_set_password(text, text),
  public.lb_change_username(text, text),
  public.lb_delete_account(text, text),
  public.lb_get_workspace(text, integer, integer),
  public.lb_create_category(text, text, text),
  public.lb_update_category(text, uuid, text, text),
  public.lb_delete_category(text, uuid),
  public.lb_create_or_get_tag(text, text, text),
  public.lb_update_tag(text, uuid, text, text),
  public.lb_delete_tag(text, uuid),
  public.lb_create_log(text, text, uuid, text[], boolean, timestamp with time zone),
  public.lb_update_log(text, uuid, text, uuid, boolean, text[], boolean),
  public.lb_delete_log(text, uuid),
  public.lb_toggle_pin(text, uuid),
  public.lb_bulk_logs_action(text, uuid[], text, uuid, text),
  public.lb_import_logs(text, jsonb),
  public.lb_export_logs(text),
  public.lb_list_api_tokens(text),
  public.lb_create_api_token(text, text),
  public.lb_delete_api_token(text, uuid),
  public.lb_ingest_webhook(text, text, text, text[], boolean)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  public.lb_login(text, text),
  public.lb_verify_email(text, text),
  public.lb_reset_password(text, text, text),
  public.lb_me(text),
  public.lb_logout(text),
  public.lb_change_password(text, text, text),
  public.lb_set_password(text, text),
  public.lb_change_username(text, text),
  public.lb_delete_account(text, text),
  public.lb_get_workspace(text, integer, integer),
  public.lb_create_category(text, text, text),
  public.lb_update_category(text, uuid, text, text),
  public.lb_delete_category(text, uuid),
  public.lb_create_or_get_tag(text, text, text),
  public.lb_update_tag(text, uuid, text, text),
  public.lb_delete_tag(text, uuid),
  public.lb_create_log(text, text, uuid, text[], boolean, timestamp with time zone),
  public.lb_update_log(text, uuid, text, uuid, boolean, text[], boolean),
  public.lb_delete_log(text, uuid),
  public.lb_toggle_pin(text, uuid),
  public.lb_bulk_logs_action(text, uuid[], text, uuid, text),
  public.lb_import_logs(text, jsonb),
  public.lb_export_logs(text),
  public.lb_list_api_tokens(text),
  public.lb_create_api_token(text, text),
  public.lb_delete_api_token(text, uuid),
  public.lb_ingest_webhook(text, text, text, text[], boolean)
TO anon, authenticated;

-- Ask PostgREST to reload its schema cache immediately
NOTIFY pgrst, 'reload schema';
