# Self-Hosting Guide

This guide describes how to deploy Logbook using placeholders only. Do not commit real project URLs, personal domains, email addresses, or private keys to documentation.

---

## 1. Prerequisites

- A Supabase project (`https://<your-project>.supabase.co`) and/or an Arianet project (`https://<project-ref>.baas.arianet.app`) initialized with the **unified `supabase/schema.sql`** (tables, RLS policies, and `lb_*` RPCs including `lb_verify_email` and email/username `lb_login` returning `EMAIL_NOT_VERIFIED`).
- The **`public-auth` Edge Function** deployed on each enabled provider with **`verify_jwt = false`**, handling `signup`, `resend_otp`, and `google_login` actions. (For self-hosted Arianet, `SUPABASE_URL` may use an internal `http://` host such as `http://kong:8000`.)
- A **Cloudflare Turnstile** widget and key pair (site key for frontend, secret key for `public-auth`).
- A **Resend** API key and verified sender domain (stored only in Supabase Edge Function secrets).
- [Bun](https://bun.sh/) (lockfile: `bun.lock`) and Node.js 20+.

---

## 2. Cloudflare Turnstile Hostname Requirement

In the Cloudflare dashboard, open your Turnstile widget settings and register **every hostname** where the web client will be served:

- `localhost` (for local development on `http://localhost:3000`)
- `<your-domain.example.com>` (your production domain)
- Any staging/preview hostnames you actively use

> **Important**: Cloudflare Turnstile rejects raw LAN IP addresses such as `192.168.x.x` or `10.x.x.x`. Always test signup and OTP resend on `http://localhost:3000` or a registered domain.

---

## 3. Environment & Build Configuration

Copy `.env.example` and configure only the values needed for your hosting mode.

### Static Frontend (Vite Build-Time)

| Variable | Value |
| --- | --- |
| `VITE_SUPABASE_URL` | `https://<your-project>.supabase.co` |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | `<your-supabase-publishable-or-anon-key>` |
| `VITE_SUPABASE_ANON_KEY` | Optional alias for `VITE_SUPABASE_PUBLISHABLE_KEY` |
| `VITE_ARIANET_URL` | `https://<project-ref>.baas.arianet.app` |
| `VITE_ARIANET_ANON_KEY` | `your_arianet_anon_key` |
| `VITE_TURNSTILE_SITE_KEY` | `<your-turnstile-site-key>` |
| `VITE_GOOGLE_WEB_CLIENT_ID` | Optional public Google OAuth Web Client ID for Google Sign-In |

### Express BFF (Optional Server Runtime)

| Variable | Purpose |
| --- | --- |
| `SUPABASE_URL` | `https://<your-project>.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` / `SUPABASE_ANON_KEY` | Public Supabase publishable / anon key |
| `ARIANET_URL` | `https://<project-ref>.baas.arianet.app` |
| `ARIANET_ANON_KEY` | Public Arianet anon key (`your_arianet_anon_key`) |
| `TURNSTILE_SITE_KEY` | Public Cloudflare Turnstile site key served via `GET /api/config` |
| `GOOGLE_WEB_CLIENT_ID` | Optional public Google OAuth Web Client ID served via `GET /api/config` |
| `ALLOWED_ORIGINS` | Comma-separated origins allowed by CORS/CSRF (e.g., `https://<your-domain.example.com>`) |
| `APP_URL` | Canonical public URL (`https://<your-domain.example.com>`) |
| `TRUST_PROXY` | Defaults to `false`. Set to `1`, `loopback`, or explicit proxy IP/CIDR list only behind a trusted reverse proxy (never `"true"`). |
| `COOKIE_SAME_SITE` | Optional override on HTTPS (`lax`, `strict`, or default `none` with `Partitioned`) |
| `SUPABASE_SECRET_KEY` / `SUPABASE_SERVICE_ROLE_KEY` | Optional server-only key for periodic Supabase `lb_cleanup_expired_sessions` cleanup |
| `ARIANET_SERVICE_ROLE_KEY` | Optional server-only key for periodic Arianet `lb_cleanup_expired_sessions` cleanup |

Never expose `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_SECRET_KEY`, `ARIANET_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, or `TURNSTILE_SECRET_KEY` in `VITE_*` variables or static hosting builds.

---

## 4. Option A: Static SPA Hosting

Build the static bundle:

```bash
bun install --frozen-lockfile
npm run lint
npm test
npm run build
```

Deploy the contents of `./dist` to your static host:

- **Cloudflare Pages / Netlify**: Automatically reads [`public/_headers`](../public/_headers) (copied into `dist/_headers`).
- **GitHub Pages**: Uses `.github/workflows/deploy.yml` and `public/CNAME`. Configure GitHub repository secrets (with optional `vars` fallback):
  - `VITE_SUPABASE_URL`
  - `VITE_SUPABASE_PUBLISHABLE_KEY` (or `VITE_SUPABASE_ANON_KEY`)
  - `VITE_ARIANET_URL`
  - `VITE_ARIANET_ANON_KEY`
  - `VITE_TURNSTILE_SITE_KEY`
  - Object storage deployment secrets if syncing to S3-compatible storage.
- **Nginx**: Use Option B in [`deploy/nginx-security.conf`](../deploy/nginx-security.conf), replacing the placeholder domain with `<your-domain.example.com>`.
- **SPA Routing**: Ensure `/login`, `/signup`, `/verify-email`, `/change-password`, and `/stats` fall back to `/index.html`.
- **Caching**: Serve `/index.html` with `Cache-Control: no-cache` and long-cache hashed `/assets/*`.

### Required Security Headers (Static Hosts / CDN)

If your host does not honor `_headers` (e.g., GitHub Pages or plain S3 object storage), configure these response headers at your CDN or reverse proxy:

- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `X-Frame-Options: SAMEORIGIN`
- `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`
- `Content-Security-Policy`:
  ```text
  default-src 'self'; script-src 'self' https://challenges.cloudflare.com https://accounts.google.com; frame-src 'self' https://challenges.cloudflare.com https://accounts.google.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://lh3.googleusercontent.com; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://*.baas.arianet.app https://challenges.cloudflare.com https://accounts.google.com https://oauth2.googleapis.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'
  ```

> **Google Sign-In Origins**: Register `http://localhost:<port>` and your production `https://` origin under Authorized JavaScript origins in Google Cloud Console. Google blocks plain-HTTP LAN IP origins (such as `http://192.168.x.x`).

---

## 5. Option B: Express BFF Hosting (`HttpOnly` Cookie Sessions)

```bash
bun install --frozen-lockfile
npm run lint
npm test
npm run build
NODE_ENV=production npm start
```

Put Nginx or a TLS-terminating CDN in front of `http://127.0.0.1:3000` (see Option A in [`deploy/nginx-security.conf`](../deploy/nginx-security.conf)) and set `TRUST_PROXY=loopback` or `TRUST_PROXY=1`.

---

## 6. Webhook Ingestion

Create an `lbk_...` API token under **Settings → API & Webhooks**.

### Static Hosting (`POST /rest/v1/rpc/lb_ingest_webhook`)

```bash
curl -X POST "https://<your-project>.supabase.co/rest/v1/rpc/lb_ingest_webhook" \
  -H "apikey: <your-supabase-publishable-or-anon-key>" \
  -H "Authorization: Bearer <your-supabase-publishable-or-anon-key>" \
  -H "Content-Type: application/json" \
  -d '{
    "p_raw_token": "lbk_<your-api-token>",
    "p_message": "Backup completed successfully",
    "p_category": "Deployment",
    "p_tags": ["prod", "backup"],
    "p_pinned": false
  }'
```

### Static Hosting — Arianet (`POST /rest/v1/rpc/lb_ingest_webhook`)

```bash
curl -X POST "https://<project-ref>.baas.arianet.app/rest/v1/rpc/lb_ingest_webhook" \
  -H "apikey: your_arianet_anon_key" \
  -H "Authorization: Bearer your_arianet_anon_key" \
  -H "Content-Type: application/json" \
  -d '{
    "p_raw_token": "lbk_<your-api-token>",
    "p_message": "Backup completed successfully",
    "p_category": "Deployment",
    "p_tags": ["prod", "backup"],
    "p_pinned": false
  }'
```

### Express BFF (`POST /api/webhook`)

Pass `X-Cloud-Provider: supabase` (default) or `X-Cloud-Provider: arianet`:

```bash
curl -X POST "https://<your-domain.example.com>/api/webhook" \
  -H "Authorization: Bearer lbk_<your-api-token>" \
  -H "X-Cloud-Provider: arianet" \
  -H "Content-Type: application/json" \
  -d '{
    "message": "Backup completed successfully",
    "category": "Deployment",
    "tags": ["prod", "backup"],
    "pinned": false
  }'
```

---

## 7. Security Verification Checklist

- [ ] No `SUPABASE_SERVICE_ROLE_KEY`, `ARIANET_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, or `TURNSTILE_SECRET_KEY` present in frontend code or build output (`dist/`).
- [ ] `public-auth` Edge Function deployed with `verify_jwt = false` and server-side Turnstile verification on each enabled provider.
- [ ] `localhost` and `<your-domain.example.com>` registered in Cloudflare Turnstile.
- [ ] Response headers / CSP configured for Supabase, `https://*.baas.arianet.app`, and `https://challenges.cloudflare.com`.
- [ ] Service Worker (`/sw.js`) treats `*.baas.arianet.app`, Supabase, `/api/*`, and `challenges.cloudflare.com` strictly as Network-Only.
- [ ] `supabase/schema.sql` enforces RLS `deny_direct_access` on all application tables.
