// =============================================================================
// Logbook (AALMS) — `public-auth` Supabase Edge Function Template
// =============================================================================
// Implements the exact contract consumed by the Android client in:
//   app/src/main/java/com/example/myapplication/data/supabase/SupabaseLogService.kt
//
// Endpoint:
//   POST https://YOUR_PROJECT_REF.supabase.co/functions/v1/public-auth
//   Headers: apikey: <SUPABASE_ANON_KEY>, Content-Type: application/json
//   NOTE: Deploy with `--no-verify-jwt` (configured in `supabase/config.toml`).
//
// Supported actions:
//   1. { "action": "signup", "username", "email", "password", "turnstile_token" }
//   2. { "action": "resend_otp", "email", "turnstile_token" }
//   3. { "action": "google_login", "id_token" }
//   4. { "action": "request_password_reset", "email", "turnstile_token" }
//
// Required Edge Function secrets (set via `supabase secrets set` — NEVER put
// any of these in the Android app or `.env`):
//   - SUPABASE_URL              (usually injected automatically by Supabase)
//   - SUPABASE_SERVICE_ROLE_KEY (usually injected automatically by Supabase)
//   - TURNSTILE_SECRET_KEY      (Cloudflare Turnstile server secret key)
//   - RESEND_API_KEY            (Email provider API key; template uses Resend)
//   - RESEND_FROM_EMAIL         (Verified sender, e.g. "Logbook <noreply@yourdomain.com>")
//
// Optional Edge Function secrets:
//   - TURNSTILE_ALLOWED_HOSTNAMES (comma-separated list, e.g. "localhost,auth.yourdomain.com")
//   - APP_NAME                    (default: "Logbook")
//   - OTP_TTL_MINUTES             (default: "10", clamped 5..60)
//   - ALLOWED_ORIGINS             (comma-separated browser CORS origins; REQUIRED for web clients, e.g. "https://log.example.com,http://localhost:3000")
//
// NOTE: The Android client never communicates with the email provider directly.
// Resend is used here as a clean, zero-dependency HTTP template; replace
// `sendVerificationEmail()` if you self-host SMTP or use another provider.
// =============================================================================

const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const GOOGLE_TOKENINFO_URL = "https://oauth2.googleapis.com/tokeninfo";
const RESEND_API_URL = "https://api.resend.com/emails";
const MAX_REQUEST_BYTES = 16_384;

type PublicAuthAction = "signup" | "resend_otp" | "google_login" | "request_password_reset";

interface RpcResult {
  ok?: boolean;
  code?: string;
  message?: string;
  verification_pending?: boolean;
  should_send?: boolean;
  email?: string;
  username?: string | null;
  expires_at?: string | null;
  retry_after_seconds?: number;
  token?: string;
  user?: { id?: string; username?: string; must_change_password?: boolean };
}

interface TurnstileResponse {
  success?: boolean;
  hostname?: string;
  "error-codes"?: string[];
}

function normalizeOrigin(value: string): string {
  return value.trim().replace(/\/+$/, "").toLowerCase();
}

function getCorsHeaders(req: Request): Record<string, string> {
  const allowlistRaw = Deno.env.get("ALLOWED_ORIGINS") ?? "";
  const allowed = allowlistRaw
    .split(",")
    .map((o) => normalizeOrigin(o))
    .filter(Boolean);
  const rawOrigin = req.headers.get("origin")?.trim() ?? "";
  const normalizedOrigin = normalizeOrigin(rawOrigin);

  const base: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "apikey, content-type, authorization, x-client-info",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin",
  };

  if (normalizedOrigin && allowed.includes(normalizedOrigin)) {
    base["Access-Control-Allow-Origin"] = rawOrigin;
  } else if (rawOrigin) {
    console.warn(
      allowed.length === 0
        ? `public-auth CORS blocked origin "${rawOrigin}": ALLOWED_ORIGINS is not set.`
        : `public-auth CORS blocked origin "${rawOrigin}": not in ALLOWED_ORIGINS.`,
    );
  }
  return base;
}

function jsonResponse(
  status: number,
  body: Record<string, unknown>,
  req: Request,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...getCorsHeaders(req),
    },
  });
}

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function isValidEmail(email: string): boolean {
  return email.length >= 5 && email.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);
}

function extractClientIp(req: Request): string | undefined {
  const cfIp = req.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  const realIp = req.headers.get("x-real-ip")?.trim();
  return realIp || undefined;
}

/** Generate a cryptographically secure 6-digit OTP using rejection sampling. */
function generateOtpCode(): string {
  const range = 1_000_000;
  const limit = Math.floor(0x1_0000_0000 / range) * range;
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) {
      return String(buf[0] % range).padStart(6, "0");
    }
  }
}

/** Compute lowercase 64-character SHA-256 hex digest using Web Crypto. */
async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function verifyTurnstile(
  token: string,
  secretKey: string,
  remoteIp?: string,
): Promise<boolean> {
  const form = new URLSearchParams();
  form.set("secret", secretKey);
  form.set("response", token);
  if (remoteIp) form.set("remoteip", remoteIp);

  const res = await fetch(TURNSTILE_VERIFY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  if (!res.ok) return false;

  const data = (await res.json()) as TurnstileResponse;
  if (!data.success) return false;

  const allowedHostnames = (Deno.env.get("TURNSTILE_ALLOWED_HOSTNAMES") ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);

  if (allowedHostnames.length > 0) {
    const hostname = (data.hostname ?? "").trim().toLowerCase();
    if (!hostname || !allowedHostnames.includes(hostname)) {
      console.warn("Turnstile hostname mismatch rejected");
      return false;
    }
  }

  return true;
}

async function callServiceRpc(
  supabaseUrl: string,
  serviceRoleKey: string,
  fnName: string,
  params: Record<string, unknown>,
): Promise<RpcResult | null> {
  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/${fnName}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "apikey": serviceRoleKey,
      "Authorization": `Bearer ${serviceRoleKey}`,
    },
    body: JSON.stringify(params),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`RPC ${fnName} failed with HTTP ${res.status}: ${text.slice(0, 200)}`);
  }

  const rawText = await res.text();
  if (!rawText) return null;
  return JSON.parse(rawText) as RpcResult;
}

async function sendVerificationEmail(params: {
  resendApiKey: string;
  fromEmail: string;
  toEmail: string;
  username: string;
  otpCode: string;
  appName: string;
  ttlMinutes: number;
}): Promise<boolean> {
  const safeApp = escapeHtml(params.appName);
  const safeUser = escapeHtml(params.username);
  const safeCode = escapeHtml(params.otpCode);

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #111827;">
      <h2 style="margin: 0 0 12px; font-size: 20px;">Verify your ${safeApp} email</h2>
      <p style="margin: 0 0 16px; line-height: 1.5;">Hello ${safeUser},</p>
      <p style="margin: 0 0 16px; line-height: 1.5;">Enter this 6-digit verification code in the app to activate your account:</p>
      <div style="font-size: 32px; font-weight: 700; letter-spacing: 6px; padding: 16px; background: #f3f4f6; border-radius: 8px; text-align: center; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;">
        ${safeCode}
      </div>
      <p style="margin: 16px 0 0; font-size: 13px; color: #6b7280; line-height: 1.5;">
        This code expires in ${params.ttlMinutes} minutes. If you did not request this account, you can safely ignore this email.
      </p>
    </div>
  `.trim();

  const text = [
    `Hello ${params.username},`,
    "",
    `Your ${params.appName} verification code is: ${params.otpCode}`,
    "",
    `This code expires in ${params.ttlMinutes} minutes.`,
    "If you did not request this account, you can safely ignore this email.",
  ].join("\n");

  const res = await fetch(RESEND_API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${params.resendApiKey}`,
    },
    body: JSON.stringify({
      from: params.fromEmail,
      to: [params.toEmail],
      subject: `${params.appName} verification code: ${params.otpCode}`,
      html,
      text,
    }),
  });

  if (!res.ok) {
    console.error(`Email provider returned HTTP ${res.status}`);
    return false;
  }
  return true;
}

async function sendPasswordResetEmail(params: {
  resendApiKey: string;
  fromEmail: string;
  toEmail: string;
  username: string;
  otpCode: string;
  appName: string;
  ttlMinutes: number;
}): Promise<boolean> {
  const safeApp = escapeHtml(params.appName);
  const safeUser = escapeHtml(params.username);
  const safeCode = escapeHtml(params.otpCode);

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #111827;">
      <h2 style="margin: 0 0 12px; font-size: 20px;">Reset your ${safeApp} password</h2>
      <p style="margin: 0 0 16px; line-height: 1.5;">Hello ${safeUser},</p>
      <p style="margin: 0 0 16px; line-height: 1.5;">Enter this 6-digit code in the app to choose a new password:</p>
      <div style="font-size: 32px; font-weight: 700; letter-spacing: 6px; padding: 16px; background: #f3f4f6; border-radius: 8px; text-align: center; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;">
        ${safeCode}
      </div>
      <p style="margin: 16px 0 0; font-size: 13px; color: #6b7280; line-height: 1.5;">
        This code expires in ${params.ttlMinutes} minutes. If you did not request a password reset, you can safely ignore this email.
      </p>
    </div>
  `.trim();

  const text = [
    `Hello ${params.username},`,
    "",
    `Your ${params.appName} password reset code is: ${params.otpCode}`,
    "",
    `This code expires in ${params.ttlMinutes} minutes.`,
    "If you did not request a password reset, you can safely ignore this email.",
  ].join("\n");

  const res = await fetch(RESEND_API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${params.resendApiKey}`,
    },
    body: JSON.stringify({
      from: params.fromEmail,
      to: [params.toEmail],
      subject: `${params.appName} password reset code: ${params.otpCode}`,
      html,
      text,
    }),
  });

  if (!res.ok) {
    console.error(`Email provider returned HTTP ${res.status}`);
    return false;
  }
  return true;
}

function isInternalHttpHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") {
    return true;
  }
  // Single-label Docker/Kubernetes internal service hostnames (e.g. "kong", "supabase-kong")
  if (/^[a-z0-9-]+$/.test(host)) {
    return true;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  return false;
}

function normalizeBackendBaseUrl(raw: string): string {
  return raw.trim().replace(/\/rest\/v1\/?$/i, "").replace(/\/+$/, "");
}

function isAllowedBackendUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") return Boolean(parsed.hostname);
    if (parsed.protocol === "http:") return isInternalHttpHost(parsed.hostname);
    return false;
  } catch {
    return false;
  }
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: getCorsHeaders(req) });
  }

  if (req.method !== "POST") {
    return jsonResponse(405, { ok: false, code: "METHOD_NOT_ALLOWED", message: "Use POST." }, req);
  }

  const supabaseUrl = normalizeBackendBaseUrl(Deno.env.get("SUPABASE_URL") ?? "");
  const serviceRoleKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
  const turnstileSecret = (Deno.env.get("TURNSTILE_SECRET_KEY") ?? "").trim();
  const resendApiKey = (Deno.env.get("RESEND_API_KEY") ?? "").trim();
  const fromEmail = (Deno.env.get("RESEND_FROM_EMAIL") ?? "").trim();
  const appName = (Deno.env.get("APP_NAME") ?? "Logbook").trim() || "Logbook";
  const otpTtlMinutes = clampInt(Deno.env.get("OTP_TTL_MINUTES"), 10, 5, 60);

  if (!isAllowedBackendUrl(supabaseUrl) || !serviceRoleKey) {
    const missing: string[] = [];
    if (!supabaseUrl) missing.push("SUPABASE_URL");
    else if (!isAllowedBackendUrl(supabaseUrl)) missing.push("SUPABASE_URL(invalid_scheme_or_host)");
    if (!serviceRoleKey) missing.push("SUPABASE_SERVICE_ROLE_KEY");
    console.error(`public-auth is misconfigured: ${missing.join(", ")}`);
    return jsonResponse(
      500,
      { ok: false, code: "SERVER_MISCONFIGURED", message: "Auth service is not configured." },
      req,
    );
  }

  const contentLength = Number.parseInt(req.headers.get("content-length") ?? "0", 10);
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
    return jsonResponse(413, { ok: false, code: "PAYLOAD_TOO_LARGE", message: "Request body too large." }, req);
  }

  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > MAX_REQUEST_BYTES) {
      return jsonResponse(413, { ok: false, code: "PAYLOAD_TOO_LARGE", message: "Request body too large." }, req);
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Expected JSON object");
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse(400, { ok: false, code: "INVALID_JSON", message: "Invalid JSON request body." }, req);
  }

  const action = (typeof body.action === "string" ? body.action.trim() : "") as PublicAuthAction;

  if (action === "google_login") {
    const allowedAudiences = (Deno.env.get("GOOGLE_WEB_CLIENT_ID") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (allowedAudiences.length === 0) {
      return jsonResponse(
        500,
        { ok: false, code: "GOOGLE_NOT_CONFIGURED", message: "Google Sign-In is not configured on the server." },
        req,
      );
    }
    const idToken = typeof body.id_token === "string" ? body.id_token.trim() : "";
    if (!idToken || idToken.length > 8192) {
      return jsonResponse(400, { ok: false, code: "INVALID_ID_TOKEN", message: "Missing Google ID token." }, req);
    }

    try {
      const verifyUrl = `${GOOGLE_TOKENINFO_URL}?id_token=${encodeURIComponent(idToken)}`;
      const verifyRes = await fetch(verifyUrl, { method: "GET" });
      if (!verifyRes.ok) {
        return jsonResponse(401, { ok: false, code: "INVALID_GOOGLE_TOKEN", message: "Google token verification failed." }, req);
      }
      const claims = (await verifyRes.json()) as Record<string, string | undefined>;
      const iss = (claims.iss ?? "").trim();
      const aud = (claims.aud ?? "").trim();
      const emailClaim = (claims.email ?? "").trim().toLowerCase();
      const sub = (claims.sub ?? "").trim();
      const emailVerified = (claims.email_verified ?? "").toLowerCase() === "true";
      const exp = Number.parseInt(claims.exp ?? "0", 10);
      const nowSec = Math.floor(Date.now() / 1000);

      if (
        (iss !== "https://accounts.google.com" && iss !== "accounts.google.com") ||
        !allowedAudiences.includes(aud) ||
        !emailVerified ||
        !isValidEmail(emailClaim) ||
        !sub ||
        !Number.isFinite(exp) ||
        exp <= nowSec
      ) {
        return jsonResponse(401, { ok: false, code: "INVALID_GOOGLE_TOKEN", message: "Google account token could not be verified." }, req);
      }

      const rpcRes = await callServiceRpc(
        supabaseUrl,
        serviceRoleKey,
        "lb_service_google_login",
        {
          p_email: emailClaim,
          p_google_sub: sub,
          p_display_name: (claims.name ?? claims.given_name ?? "").trim() || null,
        },
      );

      if (!rpcRes || !rpcRes.ok || !rpcRes.token || !rpcRes.user) {
        const status = rpcRes?.code === "GOOGLE_ACCOUNT_MISMATCH" ? 409 : 400;
        return jsonResponse(
          status,
          { ok: false, code: rpcRes?.code ?? "GOOGLE_LOGIN_FAILED", message: rpcRes?.message ?? "Google sign-in failed." },
          req,
        );
      }

      return jsonResponse(
        200,
        {
          ok: true,
          token: rpcRes.token,
          user: rpcRes.user,
        },
        req,
      );
    } catch (err) {
      console.error("public-auth google_login failed:", err instanceof Error ? err.message : String(err));
      return jsonResponse(500, { ok: false, code: "INTERNAL_ERROR", message: "Google sign-in failed. Please try again." }, req);
    }
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const turnstileToken = typeof body.turnstile_token === "string" ? body.turnstile_token.trim() : "";

  if (action !== "signup" && action !== "resend_otp" && action !== "request_password_reset") {
    return jsonResponse(400, { ok: false, code: "INVALID_ACTION", message: "Unsupported action." }, req);
  }

  if (!turnstileSecret || !resendApiKey || !fromEmail) {
    const missing: string[] = [];
    if (!turnstileSecret) missing.push("TURNSTILE_SECRET_KEY");
    if (!resendApiKey) missing.push("RESEND_API_KEY");
    if (!fromEmail) missing.push("RESEND_FROM_EMAIL");
    console.error(`public-auth is missing secrets: ${missing.join(", ")}`);
    return jsonResponse(
      500,
      { ok: false, code: "SERVER_MISCONFIGURED", message: "Auth service is not configured." },
      req,
    );
  }

  if (!isValidEmail(email)) {
    return jsonResponse(400, { ok: false, code: "INVALID_EMAIL", message: "Please enter a valid email address." }, req);
  }

  if (!turnstileToken || turnstileToken.length > 4096) {
    return jsonResponse(
      400,
      { ok: false, code: "CAPTCHA_FAILED", message: "Security check failed. Please try again." },
      req,
    );
  }

  const clientIp = extractClientIp(req);
  let captchaOk = false;
  try {
    captchaOk = await verifyTurnstile(turnstileToken, turnstileSecret, clientIp);
  } catch (err) {
    console.error("Turnstile verification request failed:", err instanceof Error ? err.message : String(err));
  }
  if (!captchaOk) {
    return jsonResponse(
      400,
      { ok: false, code: "CAPTCHA_FAILED", message: "Security check failed. Please complete the Turnstile challenge again." },
      req,
    );
  }

  try {
    if (action === "signup") {
      const username = typeof body.username === "string" ? body.username.trim() : "";
      const password = typeof body.password === "string" ? body.password : "";

      if (username.length < 2 || username.length > 64) {
        return jsonResponse(
          400,
          { ok: false, code: "INVALID_USERNAME", message: "Username must be between 2 and 64 characters." },
          req,
        );
      }
      if (password.length < 6 || password.length > 128) {
        return jsonResponse(
          400,
          { ok: false, code: "INVALID_PASSWORD", message: "Password must be between 6 and 128 characters." },
          req,
        );
      }

      const otpCode = generateOtpCode();
      const codeHash = await sha256Hex(otpCode);
      const rpcRes = await callServiceRpc(
        supabaseUrl,
        serviceRoleKey,
        "lb_register_pending_user",
        {
          p_username: username,
          p_email: email,
          p_password: password,
          p_code_hash: codeHash,
          p_ttl_minutes: otpTtlMinutes,
        },
      );

      if (!rpcRes) {
        throw new Error("Empty response from lb_register_pending_user");
      }

      const code = rpcRes.code ?? "";
      if (
        code === "INVALID_EMAIL" ||
        code === "INVALID_USERNAME" ||
        code === "INVALID_PASSWORD" ||
        code === "INVALID_OTP_HASH"
      ) {
        return jsonResponse(400, { ok: false, code, message: rpcRes.message ?? "Invalid signup input." }, req);
      }
      if (code === "EMAIL_TAKEN" || code === "USERNAME_TAKEN") {
        return jsonResponse(409, { ok: false, code, message: rpcRes.message ?? "Account already exists." }, req);
      }

      if (code === "EMAIL_PENDING_VERIFICATION") {
        if (rpcRes.should_send) {
          const sent = await sendVerificationEmail({
            resendApiKey,
            fromEmail,
            toEmail: rpcRes.email ?? email,
            username: rpcRes.username ?? username,
            otpCode,
            appName,
            ttlMinutes: otpTtlMinutes,
          });
          if (!sent) {
            await callServiceRpc(supabaseUrl, serviceRoleKey, "lb_service_clear_otp_cooldown", { p_email: email });
            return jsonResponse(
              502,
              {
                ok: false,
                code: "EMAIL_DELIVERY_FAILED",
                verification_pending: true,
                email: rpcRes.email ?? email,
                username: rpcRes.username ?? username,
                message: "Account already exists, but we could not send the verification email. Please try resending.",
              },
              req,
            );
          }
        }
        return jsonResponse(
          409,
          {
            ok: false,
            code: "EMAIL_PENDING_VERIFICATION",
            verification_pending: true,
            email: rpcRes.email ?? email,
            username: rpcRes.username ?? username,
            message: rpcRes.message ?? "This email already has a pending verification.",
          },
          req,
        );
      }

      if (!rpcRes.ok) {
        return jsonResponse(400, { ok: false, code: code || "SIGNUP_FAILED", message: rpcRes.message ?? "Could not create account." }, req);
      }

      if (rpcRes.should_send !== false) {
        const sent = await sendVerificationEmail({
          resendApiKey,
          fromEmail,
          toEmail: rpcRes.email ?? email,
          username: rpcRes.username ?? username,
          otpCode,
          appName,
          ttlMinutes: otpTtlMinutes,
        });

        if (!sent) {
          await callServiceRpc(supabaseUrl, serviceRoleKey, "lb_service_clear_otp_cooldown", { p_email: email });
          return jsonResponse(
            502,
            {
              ok: false,
              code: "EMAIL_DELIVERY_FAILED",
              verification_pending: true,
              email: rpcRes.email ?? email,
              username: rpcRes.username ?? username,
              message: "Account created, but we could not send the verification email. Please try resending the code.",
            },
            req,
          );
        }
      }

      return jsonResponse(
        201,
        {
          ok: true,
          verification_pending: true,
          email: rpcRes.email ?? email,
          username: rpcRes.username ?? username,
          message: rpcRes.message ?? `Verification code sent to ${email}.`,
        },
        req,
      );
    }

    if (action === "request_password_reset") {
      const otpCode = generateOtpCode();
      const codeHash = await sha256Hex(otpCode);
      const rpcRes = await callServiceRpc(
        supabaseUrl,
        serviceRoleKey,
        "lb_service_request_password_reset",
        {
          p_email: email,
          p_code_hash: codeHash,
          p_ttl_minutes: otpTtlMinutes,
        },
      );

      if (!rpcRes) {
        throw new Error("Empty response from lb_service_request_password_reset");
      }

      if (rpcRes.code === "INVALID_EMAIL" || rpcRes.code === "INVALID_OTP_HASH") {
        return jsonResponse(400, { ok: false, code: rpcRes.code, message: rpcRes.message ?? "Please enter a valid email address." }, req);
      }

      if (rpcRes.code === "OTP_COOLDOWN") {
        return jsonResponse(
          429,
          {
            ok: false,
            code: "OTP_COOLDOWN",
            message: rpcRes.message ?? "Please wait before requesting another reset code.",
          },
          req,
        );
      }

      if (rpcRes.should_send) {
        const sent = await sendPasswordResetEmail({
          resendApiKey,
          fromEmail,
          toEmail: rpcRes.email ?? email,
          username: rpcRes.username ?? "user",
          otpCode,
          appName,
          ttlMinutes: otpTtlMinutes,
        });
        if (!sent) {
          await callServiceRpc(supabaseUrl, serviceRoleKey, "lb_service_clear_reset_cooldown", { p_email: email });
          return jsonResponse(
            502,
            {
              ok: false,
              code: "EMAIL_DELIVERY_FAILED",
              message: "We could not send the password reset email. Please try again shortly.",
            },
            req,
          );
        }
      }

      return jsonResponse(
        200,
        {
          ok: true,
          message: "If an account exists for that email, a password reset code has been sent.",
        },
        req,
      );
    }

    // action === "resend_otp"
    const otpCode = generateOtpCode();
    const codeHash = await sha256Hex(otpCode);
    const rpcRes = await callServiceRpc(
      supabaseUrl,
      serviceRoleKey,
      "lb_issue_email_otp",
      {
        p_email: email,
        p_code_hash: codeHash,
        p_ttl_minutes: otpTtlMinutes,
      },
    );

    if (!rpcRes) {
      throw new Error("Empty response from lb_issue_email_otp");
    }

    if (rpcRes.code === "INVALID_EMAIL" || rpcRes.code === "INVALID_OTP_HASH") {
      return jsonResponse(400, { ok: false, code: rpcRes.code, message: rpcRes.message ?? "Please enter a valid email address." }, req);
    }

    if (rpcRes.code === "OTP_COOLDOWN") {
      return jsonResponse(
        429,
        {
          ok: false,
          code: "OTP_COOLDOWN",
          message: rpcRes.message ?? "Please wait before requesting another verification code.",
        },
        req,
      );
    }

    if (rpcRes.should_send) {
      const sent = await sendVerificationEmail({
        resendApiKey,
        fromEmail,
        toEmail: rpcRes.email ?? email,
        username: rpcRes.username ?? "user",
        otpCode,
        appName,
        ttlMinutes: otpTtlMinutes,
      });
      if (!sent) {
        await callServiceRpc(supabaseUrl, serviceRoleKey, "lb_service_clear_otp_cooldown", { p_email: email });
        return jsonResponse(
          502,
          {
            ok: false,
            code: "EMAIL_DELIVERY_FAILED",
            message: "We could not send the verification email. Please try again shortly.",
          },
          req,
        );
      }
    }

    // Non-enumerating response whether the email existed or was already verified.
    return jsonResponse(
      200,
      {
        ok: true,
        message: "If an unverified account exists for this email, a new verification code has been sent.",
      },
      req,
    );
  } catch (err) {
    console.error("public-auth internal error:", err instanceof Error ? err.message : String(err));
    return jsonResponse(
      500,
      { ok: false, code: "INTERNAL_ERROR", message: "An unexpected error occurred. Please try again." },
      req,
    );
  }
});
