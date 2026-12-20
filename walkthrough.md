# Security Summary

**Reviewed Files**: 25
**Issues Resolved**: 3

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Email Verification Contract (`ALREADY_VERIFIED`) | `src/api/client.ts`, `src/components/AuthScreen.tsx` | 406, 411 | `handleVerifySubmit` only treated `result.ok === true` as completed and did not explicitly handle `ALREADY_VERIFIED` (which can arrive with `ok: false` or `ok: true`). | Medium | Fixed | Added explicit `EMAIL_VERIFIED` / `ALREADY_VERIFIED` typing and handled `ALREADY_VERIFIED` before the generic failure branch, clearing the RAM-only signup password immediately and guiding the user to `/login`. |
| Documentation Personal Domain & Outdated Security Claims | `README.md`, `docs/SELF_HOSTING.md` | 1 | `README.md` hardcoded a real custom domain, referenced disabled-signup-only docs that conflicted with `public-auth` OTP signup, omitted Turnstile hostname requirements, and inaccurately claimed static session tokens were never written to `sessionStorage`. | Low | Fixed | Rewrote `README.md` and added `docs/SELF_HOSTING.md` using clean placeholders, accurate `public-auth` / `lb_verify_email` / `lb_login` docs, Turnstile hostname requirements, and accurate storage documentation. |
| Leftover Unreferenced Prototype Assets & Conflicting SQL Migrations | `public/assets/aistudio/*`, `supabase/migrations/*`, `supabase/tests/*` | — | Unreferenced `index_4e5819e1.html` (containing legacy `innerHTML` calls) and `image_66bb6e0d.png` were copied into `dist/`, and `supabase/migrations/0005_disable_public_signup.sql` conflicted with the `public-auth` / `lb_verify_email` flow. | Low | Fixed | Deleted `index_4e5819e1.html`, `image_66bb6e0d.png`, `supabase/migrations/*`, and `supabase/tests/*`. Kept `logo_7d3f232b.png` (used by `index.html`) and `supabase/schema.sql` (raw-imported by `src/api/supabaseSchema.ts` for the Copy SQL Schema button). |
| CI Turnstile Build Variable | `.github/workflows/deploy.yml` | 48 | `.github/workflows/deploy.yml` omits `VITE_TURNSTILE_SITE_KEY` and relies on `DEFAULT_TURNSTILE_SITE_KEY`. | Low | Needs Follow-Up | Optionally pass `VITE_TURNSTILE_SITE_KEY` from repository secrets in CI. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Signup & Resend OTP (`public-auth`) | `src/api/client.ts` | Calls `POST <SUPABASE_URL>/functions/v1/public-auth` with `apikey` header only (no JWT), sending `{ action: "signup" | "resend_otp", ..., turnstile_token }`. |
| Email Verification (`lb_verify_email`) | `src/api/client.ts`, `src/components/AuthScreen.tsx`, `server.ts` | Calls `POST /rest/v1/rpc/lb_verify_email` with `{ p_email, p_code }` (via `/api/auth/verify-email` in BFF mode) and handles `EMAIL_VERIFIED`, `ALREADY_VERIFIED`, `INVALID_OTP`, `OTP_EXPIRED`, and `OTP_LOCKED`. |
| Login & `EMAIL_NOT_VERIFIED` | `src/api/client.ts`, `src/components/AuthScreen.tsx`, `server/supabaseProxy.ts` | Calls `lb_login` with `{ p_username, p_password }` (accepting username or email up to 254 chars) and maps `EMAIL_NOT_VERIFIED` to HTTP `403`, guiding the user to `/verify-email`. |
| RAM-Only Password Handling | `src/api/client.ts`, `src/components/AuthScreen.tsx` | Transient signup password lives strictly in JS module memory (`pendingSignupCredentials`), never in `localStorage`, `sessionStorage`, `IndexedDB`, or cookies, and is cleared on auto-login completion/failure, `ALREADY_VERIFIED`, email change, view switch, logout, or unmount. |
| No Direct Table Access | `src/`, `server/`, `server.ts` | Zero `.from(...)` or `/rest/v1/<table>` calls; all database operations go through `lb_*` RPCs (`/rest/v1/rpc/lb_*`). |
| Server Secret Boundaries | `src/`, `server/supabaseProxy.ts`, `.env.example` | Zero `RESEND_API_KEY` or `TURNSTILE_SECRET_KEY` references anywhere in the repo; `SUPABASE_SERVICE_ROLE_KEY` / `SUPABASE_SECRET_KEY` appear only in server-side BFF code and `.env.example`, never in browser builds. |
| Client Session Storage | `src/api/client.ts`, `server/security.ts` | BFF mode uses `HttpOnly` cookies (`SameSite=None; Secure; Partitioned` over trusted HTTPS). Static mode stores the `lbs_...` session token (not a password) in `window.sessionStorage`, and `localStorage` holds only UI preferences (`logbook_theme`, `logbook_lang`, `logbook_sidebar_collapsed`). |
| XSS & Injection Controls | `src/`, `src/utils/logFormatters.ts` | Zero unsafe `innerHTML` with user-controlled data (the only `innerHTML` in `src/` is clearing `containerRef.current.innerHTML = ''` in `TurnstileWidget.tsx` before Cloudflare renders). CSV export neutralizes formula prefixes, and colors validate against `#RRGGBB`. |
| Dependency Audit | `bun.lock` | `bun audit --audit-level=high` reported 0 vulnerabilities across 235 packages. |

## PoC Verification

### `ALREADY_VERIFIED` Response Handling & RAM Password Clearing

#### Summary
| Field | Value |
|---|---|
| Issue Type | Auth Contract Handling & Transient Credential Hygiene |
| Impact | Medium |
| Affected File | `src/components/AuthScreen.tsx:411`, `src/api/client.ts:406` |
| Test Scenario | Backend returns `{ ok: false, verified: true, code: "ALREADY_VERIFIED", message: "Email is already verified." }` or `{ ok: true, verified: true, code: "ALREADY_VERIFIED", message: "..." }` while a signup password is held in JS memory. |

#### How It Was Fixed
Added an explicit `result.code === 'ALREADY_VERIFIED'` check before the generic `!result.ok` branch in `handleVerifySubmit` that immediately clears `pendingSignupCredentials` and navigates to `/login` with the email prefilled and an informational message.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | User submits 6-digit OTP on `/verify-email` | Calls `verifyEmailOtp({ email, code })` -> `lb_verify_email` |
| 2 | Response returns `code: "ALREADY_VERIFIED"` (with `ok: false` or `ok: true`) | Enters `if (result.code === 'ALREADY_VERIFIED')` at `src/components/AuthScreen.tsx:411` |
| 3 | `clearPendingSignupCredentials()` executes | In-memory password is set to `null` immediately |
| 4 | `switchView('login', { preservePendingPassword: false, prefillEmail: normalizedEmail, ... })` runs | User is routed to `/login` with email prefilled and no silent auto-login attempted |

#### Conclusion
**Fix Verified** - Automated BFF tests confirm `ALREADY_VERIFIED`, `OTP_EXPIRED`, `OTP_LOCKED`, and `EMAIL_VERIFIED` pass through `/api/auth/verify-email`, and the frontend clears transient RAM credentials and routes `ALREADY_VERIFIED` cleanly to `/login`.
