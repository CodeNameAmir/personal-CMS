import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  ApiTokenRecord,
  AppConfig,
  Category,
  CreatedApiToken,
  ImportResult,
  LogEntry,
  LogFilters,
  LogStats,
  Tag,
  UserSession,
  WorkspaceQuery,
} from '../types/logbook';
import {
  MAX_IMPORT_BYTES,
  MAX_IMPORT_RECORDS,
  parseImportCSV,
  parseImportJSON,
  serializeLogsToCSV,
  serializeLogsToJSON,
  serializeSelectedLogsToJSON,
} from '../utils/logFormatters';
import { SUPABASE_SETUP_SQL } from './supabaseSchema';

// Clean up any legacy localStorage session artifacts from earlier builds
try {
  localStorage.removeItem('logbook_session_token');
  localStorage.removeItem('logbook_session_user');
} catch {
  // ignore storage errors
}

// Used ONLY when running on static hosting without the Express BFF (never persisted to localStorage)
const STATIC_SESSION_STORAGE_KEY = 'logbook_static_session_token';

function readStoredStaticToken(): string | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const val = window.sessionStorage.getItem(STATIC_SESSION_STORAGE_KEY);
      return val && val.trim() ? val : null;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

let inMemoryStaticToken: string | null = readStoredStaticToken();

function setStaticToken(token: string | null): void {
  inMemoryStaticToken = token;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      if (token) {
        window.sessionStorage.setItem(STATIC_SESSION_STORAGE_KEY, token);
      } else {
        window.sessionStorage.removeItem(STATIC_SESSION_STORAGE_KEY);
      }
    }
  } catch {
    // ignore storage errors
  }
}

function getStaticToken(): string | null {
  if (!inMemoryStaticToken) {
    inMemoryStaticToken = readStoredStaticToken();
  }
  return inMemoryStaticToken;
}

let unauthorizedHandler: (() => void) | null = null;
let passwordChangeRequiredHandler: (() => void) | null = null;

let cachedConfig: AppConfig | null = null;
let cachedClient: SupabaseClient | null = null;

const authBroadcast =
  typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('logbook_auth_events') : null;

// Transient in-memory holder for the signup password ONLY (never persisted to storage, cookies, or URLs).
// Used solely to auto-login immediately after email OTP verification and cleared in finally / view switches / logout.
let pendingSignupCredentials: { email: string; password: string } | null = null;

export function setPendingSignupCredentials(email: string, password: string): void {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || !password) {
    pendingSignupCredentials = null;
    return;
  }
  pendingSignupCredentials = { email: normalizedEmail, password };
}

export function getPendingSignupPasswordForEmail(email: string): string | null {
  if (!pendingSignupCredentials) return null;
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || pendingSignupCredentials.email !== normalizedEmail) {
    return null;
  }
  return pendingSignupCredentials.password;
}

export function clearPendingSignupCredentials(): void {
  pendingSignupCredentials = null;
}

export function subscribeAuthEvents(onSignedOut: () => void): () => void {
  if (!authBroadcast) return () => {};
  const listener = (ev: MessageEvent) => {
    if (ev.data === 'logout') {
      clearPendingSignupCredentials();
      setStaticToken(null);
      onSignedOut();
    }
  };
  authBroadcast.addEventListener('message', listener);
  return () => authBroadcast.removeEventListener('message', listener);
}

export function setUnauthorizedHandler(handler: () => void): void {
  unauthorizedHandler = handler;
}

export function setPasswordChangeRequiredHandler(handler: () => void): void {
  passwordChangeRequiredHandler = handler;
}

function normalizeUserSession(raw: {
  id: string;
  username: string;
  must_change_password?: boolean;
}): UserSession {
  return {
    id: raw.id,
    username: raw.username,
    must_change_password: Boolean(raw.must_change_password),
  };
}

export class ApiError extends Error {
  code?: string;
  status: number;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const DEFAULT_TURNSTILE_SITE_KEY = '0x4AAAAAAG0QV4EkASUoHG5K';

function getBuildTimeConfig(): AppConfig {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env || {};
  const supabaseUrl = (env.VITE_SUPABASE_URL || '').trim();
  const supabasePublishableKey = (
    env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    env.VITE_SUPABASE_ANON_KEY ||
    ''
  ).trim();
  const turnstileSiteKey = (env.VITE_TURNSTILE_SITE_KEY || DEFAULT_TURNSTILE_SITE_KEY).trim();
  return {
    bffEnabled: false,
    supabaseUrl,
    supabasePublishableKey,
    supabaseConfigured: Boolean(supabaseUrl && supabasePublishableKey),
    turnstileSiteKey,
  };
}

export async function fetchConfig(): Promise<AppConfig> {
  if (cachedConfig) return cachedConfig;

  try {
    const res = await fetch('/api/config', { credentials: 'include' });
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/json')) {
      const data = (await res.json()) as Partial<AppConfig>;
      const buildCfg = getBuildTimeConfig();
      const url = (data.supabaseUrl || buildCfg.supabaseUrl || '').trim();
      const key = (data.supabasePublishableKey || buildCfg.supabasePublishableKey || '').trim();
      const turnstileSiteKey = (
        data.turnstileSiteKey ||
        buildCfg.turnstileSiteKey ||
        DEFAULT_TURNSTILE_SITE_KEY
      ).trim();
      cachedConfig = {
        bffEnabled: data.bffEnabled !== false,
        supabaseUrl: url,
        supabasePublishableKey: key,
        supabaseConfigured: Boolean(url && key),
        turnstileSiteKey,
      };
      return cachedConfig;
    }
  } catch {
    // Static hosts (GitHub Pages) will not have /api/config
  }

  cachedConfig = getBuildTimeConfig();
  return cachedConfig;
}

export function getLoadedConfig(): AppConfig {
  return cachedConfig || getBuildTimeConfig();
}

export async function fetchSupabaseSchema(): Promise<{ sql: string }> {
  return { sql: SUPABASE_SETUP_SQL };
}

async function getStaticSupabaseClient(): Promise<{ client: SupabaseClient; config: AppConfig }> {
  const cfg = await fetchConfig();
  if (!cfg.supabaseConfigured) {
    throw new ApiError(
      'Supabase environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY) are not configured yet.',
      503,
      'SUPABASE_NOT_CONFIGURED'
    );
  }
  if (!cachedClient) {
    cachedClient = createClient(cfg.supabaseUrl, cfg.supabasePublishableKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  }
  return { client: cachedClient, config: cfg };
}

function mapRpcError(
  err: { message?: string; code?: string } | null,
  options: { triggerUnauthorized?: boolean } = {}
): never {
  const msg = err?.message || 'Supabase request failed';
  const code = err?.code || '';

  if (msg.includes('RATE_LIMITED')) {
    const clean =
      msg.replace(/^.*RATE_LIMITED:\s*/i, '').replace(/^.*RATE_LIMITED\s*/i, '').trim() ||
      'Too many requests. Please try again later.';
    throw new ApiError(clean, 429, 'RATE_LIMITED');
  }

  if (msg.includes('UNAUTHORIZED:')) {
    const clean = msg.replace(/^.*UNAUTHORIZED:\s*/i, '').trim() || 'Session expired or invalid.';
    setStaticToken(null);
    if (options.triggerUnauthorized && unauthorizedHandler) {
      unauthorizedHandler();
    }
    throw new ApiError(clean, 401, 'UNAUTHORIZED');
  }

  if (msg.includes('PASSWORD_CHANGE_REQUIRED:')) {
    const clean =
      msg.replace(/^.*PASSWORD_CHANGE_REQUIRED:\s*/i, '').trim() ||
      'Password change is required before accessing this resource.';
    if (passwordChangeRequiredHandler) {
      passwordChangeRequiredHandler();
    }
    throw new ApiError(clean, 403, 'PASSWORD_CHANGE_REQUIRED');
  }

  if (msg.includes('EMAIL_NOT_VERIFIED')) {
    const clean =
      msg.replace(/^.*EMAIL_NOT_VERIFIED:\s*/i, '').trim() ||
      'Please verify your email address before signing in.';
    throw new ApiError(clean, 403, 'EMAIL_NOT_VERIFIED');
  }

  if (msg.includes('PUBLIC_SIGNUP_DISABLED:')) {
    const clean =
      msg.replace(/^.*PUBLIC_SIGNUP_DISABLED:\s*/i, '').trim() ||
      'Public registration is disabled.';
    throw new ApiError(clean, 403, 'SIGNUP_DISABLED');
  }

  if (
    code === 'PGRST202' ||
    code === 'PGRST205' ||
    code === '42P01' ||
    code === '42883' ||
    msg.includes('Could not find the function') ||
    msg.includes('Could not find the table') ||
    msg.includes('does not exist') ||
    (code === '23503' && (msg.includes('_user_id_fkey') || msg.includes('violates foreign key constraint')))
  ) {
    throw new ApiError(
      'Supabase database schema is not initialized yet. Run supabase/schema.sql in your Supabase SQL Editor.',
      400,
      'SCHEMA_MISSING'
    );
  }

  throw new ApiError(msg, 400, code || undefined);
}

async function callStaticRpc<T>(
  fn: string,
  params: Record<string, unknown>,
  options: { triggerUnauthorized?: boolean } = { triggerUnauthorized: true }
): Promise<T> {
  const { client } = await getStaticSupabaseClient();
  const { data, error } = await client.rpc(fn, params);
  if (error) {
    mapRpcError(error, options);
  }
  return data as T;
}

async function callBff<T>(
  path: string,
  init: RequestInit = {},
  options: { triggerUnauthorized?: boolean } = { triggerUnauthorized: true }
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.method && init.method.toUpperCase() !== 'GET' && init.method.toUpperCase() !== 'HEAD') {
    headers.set('X-Requested-With', 'XMLHttpRequest');
  }
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...init,
    credentials: 'include',
    headers,
  });

  const data = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;

  if (!res.ok) {
    const code = data?.code;
    const message = data?.error || res.statusText || 'Request failed';
    if (res.status === 401) {
      if (options.triggerUnauthorized && unauthorizedHandler) {
        unauthorizedHandler();
      }
      throw new ApiError(message, 401, code || 'UNAUTHORIZED');
    }
    if (res.status === 403 && code === 'PASSWORD_CHANGE_REQUIRED') {
      if (passwordChangeRequiredHandler) {
        passwordChangeRequiredHandler();
      }
      throw new ApiError(message, 403, code);
    }
    throw new ApiError(message, res.status, code);
  }

  return data as T;
}

function requireStaticToken(): string {
  const token = getStaticToken();
  if (!token) {
    if (unauthorizedHandler) unauthorizedHandler();
    throw new ApiError('Missing session token', 401, 'UNAUTHORIZED');
  }
  return token;
}

/* ---------------- Auth ---------------- */
export async function login(payload: {
  username: string;
  password: string;
}): Promise<{ user: UserSession }> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    const res = await callBff<{ user: UserSession }>(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      { triggerUnauthorized: false }
    );
    return { user: normalizeUserSession(res.user) };
  }

  const res = await callStaticRpc<{ token: string; user: UserSession }>(
    'lb_login',
    { p_username: payload.username, p_password: payload.password },
    { triggerUnauthorized: false }
  );
  setStaticToken(res.token);
  return { user: normalizeUserSession(res.user) };
}

export interface PublicSignupResult {
  status: 'verification_pending' | 'email_delivery_failed';
  code?: string;
  email: string;
  username: string;
  message: string;
}

export interface ResendOtpResult {
  ok: true;
  message: string;
}

export interface VerifyEmailResult {
  ok: boolean;
  verified?: boolean;
  code?:
    | 'EMAIL_VERIFIED'
    | 'ALREADY_VERIFIED'
    | 'INVALID_OTP'
    | 'OTP_EXPIRED'
    | 'OTP_LOCKED'
    | string;
  message: string;
}

async function callPublicAuthEdgeFunction(payload: Record<string, unknown>): Promise<{
  status: number;
  ok: boolean;
  data: Record<string, unknown> | null;
}> {
  const cfg = await fetchConfig();
  if (!cfg.supabaseConfigured) {
    throw new ApiError(
      'Supabase environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY) are not configured yet.',
      503,
      'SUPABASE_NOT_CONFIGURED'
    );
  }

  const endpoint = `${cfg.supabaseUrl.replace(/\/+$/, '')}/functions/v1/public-auth`;
  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: cfg.supabasePublishableKey,
      },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new ApiError(
      'Unable to reach the authentication service. Please check your connection and try again.',
      502,
      'NETWORK_ERROR'
    );
  }

  const raw = await res.json().catch(() => null);
  const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  return { status: res.status, ok: res.ok, data };
}

export async function publicSignup(payload: {
  username: string;
  email: string;
  password: string;
  turnstileToken: string;
}): Promise<PublicSignupResult> {
  const normalizedUsername = payload.username.trim().toLowerCase();
  const normalizedEmail = payload.email.trim().toLowerCase();

  const { status, ok, data } = await callPublicAuthEdgeFunction({
    action: 'signup',
    username: normalizedUsername,
    email: normalizedEmail,
    password: payload.password,
    turnstile_token: payload.turnstileToken,
  });

  const code = typeof data?.code === 'string' ? data.code : undefined;
  const message =
    typeof data?.message === 'string' && data.message.trim()
      ? data.message.trim()
      : typeof data?.error === 'string' && data.error.trim()
        ? data.error.trim()
        : '';
  const responseEmail =
    typeof data?.email === 'string' && data.email.trim()
      ? data.email.trim().toLowerCase()
      : normalizedEmail;
  const responseUsername =
    typeof data?.username === 'string' && data.username.trim()
      ? data.username.trim().toLowerCase()
      : normalizedUsername;

  if (ok || status === 201) {
    return {
      status: 'verification_pending',
      code,
      email: responseEmail,
      username: responseUsername,
      message: message || 'Account created. Enter the 6-digit verification code sent to your email.',
    };
  }

  if (status === 409 && code === 'EMAIL_PENDING_VERIFICATION') {
    return {
      status: 'verification_pending',
      code,
      email: responseEmail,
      username: responseUsername,
      message:
        message ||
        'This email is already pending verification. Enter your 6-digit code or request a new one below.',
    };
  }

  if (status === 502 && code === 'EMAIL_DELIVERY_FAILED') {
    return {
      status: 'email_delivery_failed',
      code,
      email: responseEmail,
      username: responseUsername,
      message:
        message ||
        'Your account was created, but we could not send the verification email. Please request a new code below.',
    };
  }

  const fallbackMessage =
    code === 'EMAIL_TAKEN'
      ? 'This email address is already registered.'
      : code === 'USERNAME_TAKEN'
        ? 'This username is already taken.'
        : code === 'CAPTCHA_FAILED'
          ? 'Verification check failed. Please complete the challenge again.'
          : code === 'INVALID_USERNAME'
            ? 'Username must be 2–64 characters using lowercase letters, numbers, dots, underscores, or hyphens.'
            : code === 'INVALID_EMAIL'
              ? 'Please enter a valid email address.'
              : code === 'INVALID_PASSWORD'
                ? 'Password does not meet the requirements.'
                : code === 'RATE_LIMITED'
                  ? 'Too many attempts. Please wait a moment and try again.'
                  : 'Unable to create account. Please try again.';

  throw new ApiError(message || fallbackMessage, status || 400, code);
}

export async function resendVerificationOtp(payload: {
  email: string;
  turnstileToken: string;
}): Promise<ResendOtpResult> {
  const normalizedEmail = payload.email.trim().toLowerCase();

  const { status, ok, data } = await callPublicAuthEdgeFunction({
    action: 'resend_otp',
    email: normalizedEmail,
    turnstile_token: payload.turnstileToken,
  });

  const code = typeof data?.code === 'string' ? data.code : undefined;
  const message =
    typeof data?.message === 'string' && data.message.trim()
      ? data.message.trim()
      : typeof data?.error === 'string' && data.error.trim()
        ? data.error.trim()
        : '';

  if (ok) {
    return {
      ok: true,
      message: message || 'If an unverified account exists for that email, a new verification code has been sent.',
    };
  }

  const fallbackMessage =
    code === 'CAPTCHA_FAILED'
      ? 'Verification check failed. Please complete the challenge again.'
      : code === 'OTP_COOLDOWN'
        ? 'Please wait before requesting another verification code.'
        : code === 'RATE_LIMITED'
          ? 'Too many requests. Please try again later.'
          : code === 'EMAIL_DELIVERY_FAILED'
            ? 'Could not deliver the verification email right now. Please try again shortly.'
            : 'Unable to resend verification code. Please try again.';

  throw new ApiError(message || fallbackMessage, status || 400, code);
}

export async function verifyEmailOtp(payload: {
  email: string;
  code: string;
}): Promise<VerifyEmailResult> {
  const normalizedEmail = payload.email.trim().toLowerCase();
  const normalizedCode = payload.code.trim();
  const cfg = await fetchConfig();

  if (cfg.bffEnabled) {
    const res = await callBff<VerifyEmailResult>(
      '/api/auth/verify-email',
      {
        method: 'POST',
        body: JSON.stringify({ email: normalizedEmail, code: normalizedCode }),
      },
      { triggerUnauthorized: false }
    );
    return {
      ok: Boolean(res?.ok),
      verified: Boolean(res?.verified),
      code: res?.code,
      message:
        typeof res?.message === 'string' && res.message.trim()
          ? res.message.trim()
          : res?.ok
            ? 'Email verified successfully.'
            : 'Invalid verification code.',
    };
  }

  const res = await callStaticRpc<VerifyEmailResult>(
    'lb_verify_email',
    { p_email: normalizedEmail, p_code: normalizedCode },
    { triggerUnauthorized: false }
  );

  return {
    ok: Boolean(res?.ok),
    verified: Boolean(res?.verified),
    code: res?.code,
    message:
      typeof res?.message === 'string' && res.message.trim()
        ? res.message.trim()
        : res?.ok
          ? 'Email verified successfully.'
          : 'Invalid verification code.',
  };
}

export async function restoreSession(): Promise<UserSession | null> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    if (!cfg.supabaseConfigured) return null;
    try {
      const res = await callBff<{ user: UserSession }>('/api/auth/me', {}, { triggerUnauthorized: false });
      return normalizeUserSession(res.user);
    } catch {
      return null;
    }
  }

  const staticToken = getStaticToken();
  if (!staticToken) return null;
  try {
    const res = await callStaticRpc<UserSession>(
      'lb_me',
      { p_token: staticToken },
      { triggerUnauthorized: false }
    );
    return normalizeUserSession(res);
  } catch {
    setStaticToken(null);
    return null;
  }
}

export async function logout(): Promise<void> {
  clearPendingSignupCredentials();
  const cfg = await fetchConfig();
  authBroadcast?.postMessage('logout');

  if (cfg.bffEnabled) {
    try {
      await callBff<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }, { triggerUnauthorized: false });
    } catch {
      // ignore errors during sign out
    }
    return;
  }

  const token = getStaticToken();
  setStaticToken(null);
  if (!token) return;
  try {
    await callStaticRpc<boolean>('lb_logout', { p_token: token }, { triggerUnauthorized: false });
  } catch {
    // ignore errors during sign out
  }
}

export async function changePassword(
  currentPassword: string,
  newPassword: string
): Promise<{ ok: boolean; user?: UserSession }> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    const res = await callBff<{ ok: boolean; user?: UserSession }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    return {
      ok: Boolean(res.ok),
      ...(res.user ? { user: normalizeUserSession(res.user) } : {}),
    };
  }

  const res = await callStaticRpc<{ ok: boolean; token?: string; user?: UserSession }>('lb_change_password', {
    p_token: requireStaticToken(),
    p_current_password: currentPassword,
    p_new_password: newPassword,
  });
  if (res?.token) {
    setStaticToken(res.token);
  }
  return {
    ok: true,
    ...(res?.user ? { user: normalizeUserSession(res.user) } : {}),
  };
}

/* ---------------- Workspace Snapshot (Server-Paginated) ---------------- */
export interface WorkspaceSnapshot {
  categories: Category[];
  tags: Tag[];
  logs: LogEntry[];
  total_count: number;
  page: number;
  page_size: number;
  stats: LogStats;
}

export async function fetchWorkspace(query: WorkspaceQuery): Promise<WorkspaceSnapshot> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    const params = new URLSearchParams({
      page: String(query.page),
      pageSize: String(query.pageSize),
      q: query.q,
      categoryId: query.categoryId,
      tags: query.selectedTags.join(','),
      tagMatchMode: query.tagMatchMode,
      dateFrom: query.dateFrom,
      pinnedOnly: String(query.pinnedOnly),
    });
    return callBff<WorkspaceSnapshot>(`/api/workspace?${params.toString()}`);
  }

  return callStaticRpc<WorkspaceSnapshot>('lb_get_workspace', {
    p_token: requireStaticToken(),
    p_page: query.page,
    p_page_size: query.pageSize,
    p_q: query.q,
    p_category_id: query.categoryId || null,
    p_tags: query.selectedTags,
    p_tag_match_mode: query.tagMatchMode,
    p_date_from: query.dateFrom || null,
    p_pinned_only: query.pinnedOnly,
  });
}

/* ---------------- API Tokens & Webhook ---------------- */
export async function listApiTokens(): Promise<ApiTokenRecord[]> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    const res = await callBff<{ tokens: ApiTokenRecord[] }>('/api/tokens');
    return res.tokens || [];
  }
  return callStaticRpc<ApiTokenRecord[]>('lb_list_api_tokens', {
    p_token: requireStaticToken(),
  });
}

export async function createApiToken(name: string): Promise<CreatedApiToken> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<CreatedApiToken>('/api/tokens', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  }
  return callStaticRpc<CreatedApiToken>('lb_create_api_token', {
    p_token: requireStaticToken(),
    p_name: name,
  });
}

export async function deleteApiToken(id: string): Promise<{ ok: boolean }> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<{ ok: boolean }>(`/api/tokens/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
  await callStaticRpc<boolean>('lb_delete_api_token', {
    p_token: requireStaticToken(),
    p_id: id,
  });
  return { ok: true };
}

export async function sendWebhookLog(
  rawToken: string,
  payload: { message: string; category?: string; tags?: string[]; pinned?: boolean }
): Promise<{ log: LogEntry }> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<{ log: LogEntry }>(
      '/api/webhook',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${rawToken}`,
        },
        body: JSON.stringify({
          message: payload.message,
          category: payload.category || 'Webhook',
          tags: payload.tags || [],
          pinned: Boolean(payload.pinned),
        }),
      },
      { triggerUnauthorized: false }
    );
  }

  if (!cfg.supabaseConfigured) {
    throw new ApiError('Supabase is not configured.', 503);
  }

  const res = await fetch(`${cfg.supabaseUrl.replace(/\/+$/, '')}/rest/v1/rpc/lb_ingest_webhook`, {
    method: 'POST',
    headers: {
      apikey: cfg.supabasePublishableKey,
      Authorization: `Bearer ${cfg.supabasePublishableKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      p_raw_token: rawToken,
      p_message: payload.message,
      p_category: payload.category || 'Webhook',
      p_tags: payload.tags || [],
      p_pinned: Boolean(payload.pinned),
    }),
  });

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const errMsg = (data && (data.message || data.error)) || res.statusText || 'Webhook failed';
    throw new ApiError(errMsg.replace(/^.*UNAUTHORIZED:\s*/i, ''), res.status);
  }
  return data as { log: LogEntry };
}

/* ---------------- Categories ---------------- */
export async function createCategory(name: string, color: string): Promise<Category> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<Category>('/api/categories', {
      method: 'POST',
      body: JSON.stringify({ name, color }),
    });
  }
  return callStaticRpc<Category>('lb_create_category', {
    p_token: requireStaticToken(),
    p_name: name,
    p_color: color,
  });
}

export async function updateCategory(id: string, name: string, color: string): Promise<Category> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<Category>(`/api/categories/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name, color }),
    });
  }
  return callStaticRpc<Category>('lb_update_category', {
    p_token: requireStaticToken(),
    p_id: id,
    p_name: name,
    p_color: color,
  });
}

export async function deleteCategory(id: string): Promise<{ ok: boolean }> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<{ ok: boolean }>(`/api/categories/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
  await callStaticRpc<boolean>('lb_delete_category', {
    p_token: requireStaticToken(),
    p_id: id,
  });
  return { ok: true };
}

/* ---------------- Tags ---------------- */
export async function createTag(name: string, color?: string): Promise<Tag> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<Tag>('/api/tags', {
      method: 'POST',
      body: JSON.stringify({ name, color: color || null }),
    });
  }
  return callStaticRpc<Tag>('lb_create_or_get_tag', {
    p_token: requireStaticToken(),
    p_name: name,
    p_color: color || null,
  });
}

export async function updateTag(id: string, name: string, color: string): Promise<Tag> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<Tag>(`/api/tags/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name, color }),
    });
  }
  return callStaticRpc<Tag>('lb_update_tag', {
    p_token: requireStaticToken(),
    p_id: id,
    p_name: name,
    p_color: color,
  });
}

export async function deleteTag(id: string): Promise<{ ok: boolean }> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<{ ok: boolean }>(`/api/tags/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
  await callStaticRpc<boolean>('lb_delete_tag', {
    p_token: requireStaticToken(),
    p_id: id,
  });
  return { ok: true };
}

/* ---------------- Logs ---------------- */
export async function createLog(payload: {
  message: string;
  category_id: string | null;
  tags: string[];
  pinned: boolean;
}): Promise<LogEntry> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<LogEntry>('/api/logs', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  return callStaticRpc<LogEntry>('lb_create_log', {
    p_token: requireStaticToken(),
    p_message: payload.message,
    p_category_id: payload.category_id || null,
    p_tags: payload.tags,
    p_pinned: payload.pinned,
    p_created_at: null,
  });
}

export async function updateLog(
  id: string,
  payload: { message?: string; category_id?: string | null; tags?: string[]; pinned?: boolean }
): Promise<LogEntry> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<LogEntry>(`/api/logs/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }
  return callStaticRpc<LogEntry>('lb_update_log', {
    p_token: requireStaticToken(),
    p_id: id,
    p_message: payload.message ?? null,
    p_category_id: payload.category_id ?? null,
    p_clear_category: payload.category_id === null,
    p_tags: payload.tags ?? null,
    p_pinned: payload.pinned ?? null,
  });
}

export async function togglePinLog(id: string): Promise<LogEntry> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<LogEntry>(`/api/logs/${encodeURIComponent(id)}/toggle-pin`, {
      method: 'POST',
    });
  }
  return callStaticRpc<LogEntry>('lb_toggle_pin', {
    p_token: requireStaticToken(),
    p_id: id,
  });
}

export async function deleteLog(id: string): Promise<{ ok: boolean }> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<{ ok: boolean }>(`/api/logs/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
  await callStaticRpc<boolean>('lb_delete_log', {
    p_token: requireStaticToken(),
    p_id: id,
  });
  return { ok: true };
}

export async function bulkLogsAction(payload: {
  ids: string[];
  type: 'pin' | 'unpin' | 'delete' | 'category' | 'add_tag';
  category_id?: string | null;
  tag?: string;
}): Promise<{ affected: number }> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<{ affected: number }>('/api/logs/bulk', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  const affected = await callStaticRpc<number>('lb_bulk_logs_action', {
    p_token: requireStaticToken(),
    p_ids: payload.ids,
    p_action: payload.type,
    p_category_id: payload.category_id ?? null,
    p_tag: payload.tag ?? null,
  });
  return { affected: affected ?? 0 };
}

function triggerFileDownload(content: string, mime: string, filename: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/* ---------------- Export & Import ---------------- */
export function downloadSelectedLogs(
  format: 'json' | 'csv',
  selectedLogs: LogEntry[],
  categories: Category[]
): void {
  if (selectedLogs.length === 0) return;
  const content =
    format === 'csv'
      ? serializeLogsToCSV(selectedLogs)
      : serializeSelectedLogsToJSON(selectedLogs, categories);
  const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
  const filename = `logbook-selected-${new Date().toISOString().slice(0, 10)}.${format}`;
  triggerFileDownload(content, mime, filename);
}

export async function downloadExportLogs(
  format: 'json' | 'csv',
  categories: Category[],
  filters: LogFilters
): Promise<void> {
  const cfg = await fetchConfig();
  let logs: LogEntry[];

  if (cfg.bffEnabled) {
    const params = new URLSearchParams({
      q: filters.q,
      categoryId: filters.categoryId,
      tags: filters.selectedTags.join(','),
      tagMatchMode: filters.tagMatchMode,
      dateFrom: filters.dateFrom,
      pinnedOnly: String(filters.pinnedOnly),
    });
    const res = await callBff<{ logs: LogEntry[] }>(`/api/logs/export?${params.toString()}`);
    logs = res.logs || [];
  } else {
    logs = await callStaticRpc<LogEntry[]>('lb_export_logs', {
      p_token: requireStaticToken(),
      p_q: filters.q,
      p_category_id: filters.categoryId || null,
      p_tags: filters.selectedTags,
      p_tag_match_mode: filters.tagMatchMode,
      p_date_from: filters.dateFrom || null,
      p_pinned_only: filters.pinnedOnly,
    });
  }

  const content = format === 'csv' ? serializeLogsToCSV(logs) : serializeLogsToJSON(logs, categories);
  const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
  triggerFileDownload(content, mime, `logbook-${new Date().toISOString().slice(0, 10)}.${format}`);
}

export async function importLogs(
  format: 'json' | 'csv',
  input: { file?: File; content?: string }
): Promise<ImportResult> {
  if (input.file && input.file.size > MAX_IMPORT_BYTES) {
    throw new ApiError('Import file exceeds 1 MB limit.', 400);
  }
  const raw = input.file ? await input.file.text() : input.content || '';
  if (!raw.trim()) {
    throw new ApiError('No import content provided.', 400);
  }
  if (new Blob([raw]).size > MAX_IMPORT_BYTES) {
    throw new ApiError('Import payload exceeds 1 MB limit.', 400);
  }

  const parsed = format === 'csv' ? parseImportCSV(raw) : parseImportJSON(raw);
  const total = parsed.records.length + parsed.errors.length;
  const uniqueCategories = Array.from(new Set(parsed.records.map((r) => r.category).filter(Boolean)));
  const uniqueTags = Array.from(new Set(parsed.records.flatMap((r) => r.tags).filter(Boolean)));
  const previewRecords = parsed.records.slice(0, 20);

  if (parsed.records.length === 0) {
    return {
      imported: 0,
      skipped: 0,
      failed: parsed.errors.length,
      errors: parsed.errors.slice(0, 20),
      total,
      categories: uniqueCategories,
      tags: uniqueTags,
      previewRecords,
    };
  }
  if (parsed.records.length > MAX_IMPORT_RECORDS) {
    throw new ApiError(`Import is limited to ${MAX_IMPORT_RECORDS} records per request.`, 400);
  }

  const cfg = await fetchConfig();
  const res = cfg.bffEnabled
    ? await callBff<ImportResult>('/api/logs/import', {
        method: 'POST',
        body: JSON.stringify({ records: parsed.records }),
      })
    : await callStaticRpc<ImportResult>('lb_import_logs', {
        p_token: requireStaticToken(),
        p_records: parsed.records,
      });

  return {
    imported: res.imported || 0,
    skipped: res.skipped || 0,
    failed: (res.failed || 0) + parsed.errors.length,
    errors: [...parsed.errors, ...(res.errors || [])].slice(0, 20),
    total,
    categories: uniqueCategories,
    tags: uniqueTags,
    previewRecords,
  };
}
