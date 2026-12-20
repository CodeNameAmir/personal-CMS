# Logbook

A bilingual (**English LTR** and **Persian RTL**) structured log manager and personal CMS built with React, Vite, Tailwind CSS, TypeScript, and **Supabase (PostgreSQL)**. It supports both **static SPA hosting** and an optional **Express Backend-for-Frontend (BFF)** runtime (`server.ts`).

---

## Overview & Architecture

The frontend communicates exclusively with two Supabase surfaces and never queries tables directly:

1. **PostgreSQL RPCs (`/rest/v1/rpc/lb_*`)**: All authentication, workspace queries, categories, tags, logs, bulk actions, import/export, API tokens, and webhook ingestion go through hardened `SECURITY DEFINER` RPCs using session tokens (`lbs_...`) or webhook API keys (`lbk_...`).
2. **`public-auth` Edge Function (`POST /functions/v1/public-auth`)**: Handles public account registration and OTP resending (`verify_jwt = false`, `apikey` header only) with server-side **Cloudflare Turnstile** verification and **Resend** email delivery.

### Authentication & Verification Flow

- **Sign Up (`/signup`)**: Submits `{ action: "signup", username, email, password, turnstile_token }` to `POST <SUPABASE_URL>/functions/v1/public-auth` with the `apikey` header (no user JWT required). On success (or `409 EMAIL_PENDING_VERIFICATION` / `502 EMAIL_DELIVERY_FAILED`), transitions to `/verify-email`.
- **Email Verification (`/verify-email`)**: Submits `{ p_email, p_code }` to `POST /rest/v1/rpc/lb_verify_email` (or `POST /api/auth/verify-email` when running the Express BFF) and handles `EMAIL_VERIFIED`, `ALREADY_VERIFIED`, `INVALID_OTP`, `OTP_EXPIRED`, and `OTP_LOCKED`.
- **Resend OTP**: Submits `{ action: "resend_otp", email, turnstile_token }` to `POST <SUPABASE_URL>/functions/v1/public-auth` with a fresh Cloudflare Turnstile token and a 60-second client cooldown.
- **Sign In (`/login`)**: Calls `POST /rest/v1/rpc/lb_login` with `{ p_username, p_password }` (supporting either username or email up to 254 characters). If the database responds with `EMAIL_NOT_VERIFIED`, the UI redirects the user to `/verify-email` (prefilling the email when provided) to complete OTP verification or request a new code.
- **Auto-Login After Verification**: During signup -> OTP verification, the user's password is held strictly in a transient JavaScript memory variable (`pendingSignupCredentials` in `src/api/client.ts`). It is never written to `localStorage`, `sessionStorage`, `IndexedDB`, cookies, or URLs, and is cleared immediately once auto-login finishes, fails, returns `ALREADY_VERIFIED`, the user edits the email field, switches views, signs out, or unmounts the auth screen.

### Runtime Modes

- **Static SPA Mode**: Deploy `./dist` to any static host (GitHub Pages, Cloudflare Pages, Netlify, Nginx, or S3-compatible object storage). Calls Supabase `lb_*` RPCs directly with the public anon/publishable key. The `lbs_...` session token is stored in `window.sessionStorage` (cleared when the browser tab closes), never in `localStorage`.
- **Express BFF Mode (`server.ts`)**: Serves `/api/*` in front of Supabase, storing `lbs_...` sessions in `HttpOnly` cookies (`SameSite=None; Secure; Partitioned` on HTTPS, `SameSite=Lax` on local HTTP) with CSRF checks (`Origin`/`Referer` + `X-Requested-With: XMLHttpRequest`), strict CORS, Helmet CSP headers, and bounded LRU rate limiting. Note: the BFF's legacy `/api/auth/signup` endpoint returns `403 SIGNUP_DISABLED`; public signup uses the `public-auth` Edge Function directly.

---

## Configuration

Only public client configuration is used in browser builds. All variables are listed in [`.env.example`](.env.example).

| Variable | Scope | Where It Is Read | Purpose |
| --- | --- | --- | --- |
| `VITE_SUPABASE_URL` | Client build | `src/api/client.ts` | Public Supabase project URL (`https://<your-project>.supabase.co`) |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Client build | `src/api/client.ts` | Public Supabase publishable / anon key (`<your-supabase-publishable-or-anon-key>`) |
| `VITE_SUPABASE_ANON_KEY` | Client build (alias) | `src/api/client.ts` | Fallback alias for `VITE_SUPABASE_PUBLISHABLE_KEY` |
| `VITE_TURNSTILE_SITE_KEY` | Client build | `src/api/client.ts` | Public Cloudflare Turnstile **site key** (`<your-turnstile-site-key>`) |
| `SUPABASE_URL` | Server BFF only | `server/supabaseProxy.ts` | Supabase URL for Express BFF (falls back from `VITE_SUPABASE_URL`) |
| `SUPABASE_PUBLISHABLE_KEY` / `SUPABASE_ANON_KEY` | Server BFF only | `server/supabaseProxy.ts` | Public key for Express BFF RPC calls |
| `TURNSTILE_SITE_KEY` | Server BFF only | `server.ts` (`/api/config`) | Public Turnstile site key served to the client by `/api/config` |
| `SUPABASE_SECRET_KEY` / `SUPABASE_SERVICE_ROLE_KEY` | Server BFF only (optional) | `server/supabaseProxy.ts` | Optional scheduled cleanup (`lb_cleanup_expired_sessions`) in Express BFF mode — **never** place in `VITE_*` variables |

For GitHub Actions deployment, configure `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, and `VITE_TURNSTILE_SITE_KEY` as repository secrets in `.github/workflows/deploy.yml` (see [`docs/SELF_HOSTING.md`](docs/SELF_HOSTING.md)).

> **Never place server secrets (`SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_SECRET_KEY`, `RESEND_API_KEY`, `TURNSTILE_SECRET_KEY`) in client code, `VITE_*` variables, or static hosting builds.**

---

## Unified Supabase Backend Setup

This repository is the web client and does not duplicate the full backend Edge Function implementation. Configure your Supabase project using the unified backend setup:

1. **Database schema (`supabase/schema.sql`)**: Apply the unified `supabase/schema.sql` containing the locked-down tables, RLS `deny_direct_access` policies, `lb_*` RPCs (including `lb_verify_email`, email/username `lb_login` with `EMAIL_NOT_VERIFIED`, and OTP state handling), and token/password hashing helpers.
   - *Note*: The historical `supabase/migrations/` (`0001`–`0005_disable_public_signup.sql`) and `supabase/tests/` snapshots have been removed from this repository because they conflicted with the `public-auth` Edge Function flow. The bundled `supabase/schema.sql` file is kept only because `src/api/supabaseSchema.ts` imports it raw for the in-app **Copy SQL Schema** helper; replace it with the unified backend schema when syncing snapshots.
2. **Edge Function (`public-auth`)**: Deploy the `public-auth` Supabase Edge Function with **`verify_jwt = false`**, supporting:
   - `POST /functions/v1/public-auth` with `apikey: <your-anon-or-publishable-key>`
   - `action: "signup"` (`username`, `email`, `password`, `turnstile_token`)
   - `action: "resend_otp"` (`email`, `turnstile_token`)
   - Server-side secrets configured **only in Supabase Edge Function secrets**: `TURNSTILE_SECRET_KEY`, `RESEND_API_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` (plus sender address / app origin settings required by your Edge Function).
3. **Cloudflare Turnstile**:
   - Create a Turnstile widget and put its **site key** in `VITE_TURNSTILE_SITE_KEY` (and `TURNSTILE_SITE_KEY` if using the BFF) and its **secret key** in the `public-auth` Edge Function secrets.
   - **Hostname requirement**: Register `localhost` and your exact deployed domain(s) in the Turnstile widget settings. Accessing the app via a raw LAN IP address (such as `192.168.x.x`) will fail Turnstile verification.
4. **Resend**: Configure your verified sender domain and store `RESEND_API_KEY` solely in Supabase Edge Function secrets.

---

## Local Development

Install dependencies and configure local environment variables:

```bash
bun install
cp .env.example .env
```

Fill in the public configuration in `.env`:

```env
VITE_SUPABASE_URL=https://<your-project>.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=<your-supabase-publishable-or-anon-key>
VITE_TURNSTILE_SITE_KEY=<your-turnstile-site-key>
```

Start the development server (runs Express + Vite middleware on `http://localhost:3000`):

```bash
npm run dev
```

Open `http://localhost:3000` (not a LAN IP like `http://192.168.x.x:3000`) so Cloudflare Turnstile accepts the hostname.

---

## Checks, Tests & Build

```bash
npm run lint     # TypeScript type-check (tsc --noEmit)
npm test         # Unit & BFF security test suite
npm run build    # Builds static client (./dist) and Express server bundle (./dist-server/server.mjs)
```

For production BFF execution:

```bash
NODE_ENV=production npm start
```

---

## Deployment

See [`docs/SELF_HOSTING.md`](docs/SELF_HOSTING.md) for complete instructions covering:
- Static hosting (GitHub Pages, Cloudflare Pages, Netlify, S3-compatible object storage, Nginx)
- Security headers & Content Security Policy (`public/_headers`, `deploy/nginx-security.conf`)
- Express BFF hosting with `HttpOnly` cookie sessions
- Webhook ingestion (`POST /api/webhook` and `POST /rest/v1/rpc/lb_ingest_webhook`)

---

## Security Model Summary

- **Public keys only in client code**: No `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, or `TURNSTILE_SECRET_KEY` in browser code or static bundles.
- **Zero direct table access**: No `.from(...)` or `/rest/v1/<table>` queries; every operation runs through `lb_*` RPCs with per-user session token isolation (`lbs_...`).
- **No plaintext passwords on disk**: Passwords exist only in JS memory during the active signup -> OTP verification -> auto-login flow and are immediately cleared on completion, failure, `ALREADY_VERIFIED`, email edit, navigation, sign-out, or unmount.
- **Safe rendering & exports**: User log content is rendered as React text nodes (no raw HTML injection sinks), category/tag colors are validated against `#RRGGBB`, and CSV exports neutralize spreadsheet formula prefixes.
- **Strict CSP & framing headers**: Allows only `'self'`, your Supabase origin, Google Fonts, and `https://challenges.cloudflare.com` for Turnstile.
