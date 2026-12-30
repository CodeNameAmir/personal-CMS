import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp, type CreateAppOptions } from '../server';
import { BffError, mapSupabaseRpcError } from './supabaseProxy';
import { SlidingWindowRateLimiter, validatePassword, validateTrustProxy } from './security';

type RpcCall = { fn: string; params: Record<string, unknown> };

async function withTestServer(
  handler: (fn: string, params: Record<string, unknown>) => unknown | Promise<unknown>,
  run: (baseUrl: string, calls: RpcCall[]) => Promise<void>,
  extraOptions: Partial<CreateAppOptions> = {}
) {
  const calls: RpcCall[] = [];
  const app = createApp({
    rateLimiter: new SlidingWindowRateLimiter(1000),
    rpcCaller: async <T>(fn: string, params: Record<string, unknown>) => {
      calls.push({ fn, params });
      return (await handler(fn, params)) as T;
    },
    ...extraOptions,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await run(baseUrl, calls);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test('HttpOnly session cookie lifecycle: signup disabled, login, me, change-password rotation, and logout', async () => {
  await withTestServer(
    (fn, params) => {
      if (fn === 'lb_login') {
        return { token: 'lbs_login_token_secret_123456', user: { id: '11111111-1111-4111-8111-111111111111', username: params.p_username } };
      }
      if (fn === 'lb_me') {
        assert.equal(params.p_token, 'lbs_login_token_secret_123456');
        return { id: '11111111-1111-4111-8111-111111111111', username: 'alice' };
      }
      if (fn === 'lb_change_password') {
        assert.equal(params.p_token, 'lbs_login_token_secret_123456');
        return { ok: true, token: 'lbs_rotated_token_secret_123456' };
      }
      if (fn === 'lb_logout') {
        return true;
      }
      return null;
    },
    async (baseUrl, calls) => {
      // Public signup is disabled -> 403 SIGNUP_DISABLED and never calls lb_signup
      const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ username: 'Alice', password: 'correct-horse-battery' }),
      });
      assert.equal(signupRes.status, 403);
      const signupBody = await signupRes.json();
      assert.equal(signupBody.code, 'SIGNUP_DISABLED');
      assert.equal(calls.length, 0);

      // Plain HTTP login sets HttpOnly SameSite=Lax cookie and omits raw token from JSON body
      const loginHttpRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ username: 'Alice', password: 'legacy-password-value' }),
      });
      assert.equal(loginHttpRes.status, 200);
      const loginHttpBody = await loginHttpRes.json();
      assert.equal(loginHttpBody.user.username, 'alice');
      assert.equal('token' in loginHttpBody, false);
      const loginHttpCookie = loginHttpRes.headers.get('set-cookie') || '';
      assert.match(loginHttpCookie, /lb_session=lbs_login_token_secret_123456/);
      assert.match(loginHttpCookie, /HttpOnly/i);
      assert.match(loginHttpCookie, /SameSite=Lax/i);

      // With trustProxy='1', HTTPS proxy header sets Secure + SameSite=None + Partitioned cookie
      const loginHttpsRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'X-Forwarded-Proto': 'https',
        },
        body: JSON.stringify({ username: 'alice', password: 'legacy-password-value' }),
      });
      assert.equal(loginHttpsRes.status, 200);
      const loginCookie = loginHttpsRes.headers.get('set-cookie') || '';
      assert.match(loginCookie, /lb_session=lbs_login_token_secret_123456/);
      assert.match(loginCookie, /Secure/i);
      assert.match(loginCookie, /SameSite=None/i);
      assert.match(loginCookie, /Partitioned/i);

      // /api/auth/me reads session cookie
      const meRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Cookie: 'lb_session=lbs_login_token_secret_123456' },
      });
      assert.equal(meRes.status, 200);
      const meBody = await meRes.json();
      assert.equal(meBody.user.username, 'alice');

      // /api/auth/change-password rotates session cookie
      const cpRes = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: 'lb_session=lbs_login_token_secret_123456',
        },
        body: JSON.stringify({
          currentPassword: 'old-password-value',
          newPassword: 'new-strong-password-123',
        }),
      });
      assert.equal(cpRes.status, 200);
      const cpCookie = cpRes.headers.get('set-cookie') || '';
      assert.match(cpCookie, /lb_session=lbs_rotated_token_secret_123456/);

      // /api/auth/logout clears cookie and revokes session server-side
      const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: 'lb_session=lbs_rotated_token_secret_123456',
        },
      });
      assert.equal(logoutRes.status, 200);
      const logoutCookie = logoutRes.headers.get('set-cookie') || '';
      assert.match(logoutCookie, /Max-Age=0/i);
      assert.equal(calls.at(-1)?.fn, 'lb_logout');
    },
    { trustProxy: '1' }
  );
});

test('TRUST_PROXY defaults to false, ignores spoofed forwarded headers, and rejects unsafe "true"', async () => {
  assert.equal(validateTrustProxy(undefined).value, false);
  assert.equal(validateTrustProxy('').value, false);
  assert.equal(validateTrustProxy('false').value, false);

  const unsafeTrue = validateTrustProxy('true');
  assert.equal(unsafeTrue.valid, false);
  assert.equal(unsafeTrue.value, false);

  assert.equal(validateTrustProxy('loopback').value, 'loopback');
  assert.deepEqual(validateTrustProxy('127.0.0.1, 10.0.0.0/8').value, ['127.0.0.1', '10.0.0.0/8']);

  const defaultApp = createApp();
  assert.equal(defaultApp.get('trust proxy'), false);

  await withTestServer(
    (fn, params) => {
      if (fn === 'lb_login') {
        return { token: 'lbs_login_token_default_1234', user: { id: '11111111-1111-4111-8111-111111111111', username: params.p_username } };
      }
      return null;
    },
    async (baseUrl) => {
      // Spoofed X-Forwarded-Proto & X-Forwarded-Host are ignored when trust proxy is false
      const spoofedRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'X-Forwarded-Proto': 'https',
          'X-Forwarded-Host': 'attacker.example',
          Origin: 'https://attacker.example',
        },
        body: JSON.stringify({ username: 'alice', password: 'password-value-123' }),
      });
      assert.equal(spoofedRes.status, 403);
      assert.equal((await spoofedRes.json()).code, 'FORBIDDEN_ORIGIN');

      // Spoofed X-Forwarded-Proto without foreign Origin does NOT set Secure cookie over plain HTTP
      const loginHttp = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'X-Forwarded-Proto': 'https',
        },
        body: JSON.stringify({ username: 'alice', password: 'password-value-123' }),
      });
      assert.equal(loginHttp.status, 200);
      const cookie = loginHttp.headers.get('set-cookie') || '';
      assert.doesNotMatch(cookie, /;\s*Secure/i);
      assert.match(cookie, /SameSite=Lax/i);
    }
  );
});

test('Configured HTTPS APP_URL sets Secure + SameSite=None + Partitioned cookies for matching Origin even without TRUST_PROXY', async () => {
  const prevAppUrl = process.env.APP_URL;
  process.env.APP_URL = 'https://preview.example.test';
  try {
    await withTestServer(
      (fn, params) => {
        if (fn === 'lb_login') {
          return {
            token: 'lbs_login_token_https_app_url',
            user: { id: '11111111-1111-4111-8111-111111111111', username: params.p_username },
          };
        }
        return null;
      },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            Origin: 'https://preview.example.test',
          },
          body: JSON.stringify({ username: 'alice', password: 'password-value-123' }),
        });
        assert.equal(res.status, 200);
        const cookie = res.headers.get('set-cookie') || '';
        assert.match(cookie, /lb_session=lbs_login_token_https_app_url/);
        assert.match(cookie, /Secure/i);
        assert.match(cookie, /SameSite=None/i);
        assert.match(cookie, /Partitioned/i);
      }
    );
  } finally {
    if (prevAppUrl === undefined) {
      delete process.env.APP_URL;
    } else {
      process.env.APP_URL = prevAppUrl;
    }
  }
});

test('CSRF protection blocks missing X-Requested-With or foreign Origin, while allowing webhook bearer API key', async () => {
  await withTestServer(
    (fn) => {
      if (fn === 'lb_ingest_webhook') {
        return { log: { id: '22222222-2222-4222-8222-222222222222', message: 'ok' } };
      }
      return null;
    },
    async (baseUrl) => {
      // Missing X-Requested-With on mutating cookie route -> 403
      const noHeader = await fetch(`${baseUrl}/api/logs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: 'lb_session=abc',
        },
        body: JSON.stringify({ message: 'test' }),
      });
      assert.equal(noHeader.status, 403);
      assert.equal((await noHeader.json()).code, 'CSRF_REQUIRED');

      // Disallowed Origin -> 403
      const badOrigin = await fetch(`${baseUrl}/api/logs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Origin: 'https://attacker.example',
          Cookie: 'lb_session=abc',
        },
        body: JSON.stringify({ message: 'test' }),
      });
      assert.equal(badOrigin.status, 403);
      assert.equal((await badOrigin.json()).code, 'FORBIDDEN_ORIGIN');

      // Disallowed Referer -> 403
      const badReferer = await fetch(`${baseUrl}/api/logs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Referer: 'https://evil.example/form.html',
          Cookie: 'lb_session=abc',
        },
        body: JSON.stringify({ message: 'test' }),
      });
      assert.equal(badReferer.status, 403);
      assert.equal((await badReferer.json()).code, 'FORBIDDEN_ORIGIN');

      // /api/webhook uses Bearer token and does not require X-Requested-With
      const webhookRes = await fetch(`${baseUrl}/api/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer lbk_test_token_1234567890abcdef',
        },
        body: JSON.stringify({ message: 'Deployment finished' }),
      });
      assert.equal(webhookRes.status, 201);
    }
  );
});

test('Security headers including Permissions-Policy, strict CORS, and config safety are applied', async () => {
  await withTestServer(
    () => null,
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/config`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('x-powered-by'), null);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
      assert.match(res.headers.get('permissions-policy') || '', /camera=\(\)/);
      assert.equal(res.headers.get('access-control-allow-origin'), null);
      const csp = res.headers.get('content-security-policy') || '';
      assert.match(csp, /object-src 'none'/);
      assert.match(csp, /base-uri 'self'/);
      assert.match(csp, /frame-ancestors/);

      const body = await res.json();
      assert.equal(body.bffEnabled, true);
      assert.equal('supabaseSecretKey' in body, false);
    }
  );
});

test('Rate limiting enforces HTTP 429 on login IP and username limits with X-Forwarded-For spoofing defense', async () => {
  const prevIpMax = process.env.LOGIN_RATE_LIMIT_IP_MAX;
  const prevUserMax = process.env.LOGIN_RATE_LIMIT_USER_MAX;

  process.env.LOGIN_RATE_LIMIT_IP_MAX = '15';
  process.env.LOGIN_RATE_LIMIT_USER_MAX = '12';

  try {
    await withTestServer(
      () => {
        throw new BffError('Invalid username or password.', 401, 'UNAUTHORIZED');
      },
      async (baseUrl) => {
        // Login user limit is 12 per 15 min window
        let lastStatus = 0;
        let retryAfter = '';
        for (let i = 0; i < 13; i += 1) {
          const res = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
              'X-Forwarded-For': `198.51.100.${i + 1}`,
            },
            body: JSON.stringify({ username: 'victim', password: 'wrong-password-attempt' }),
          });
          lastStatus = res.status;
          retryAfter = res.headers.get('retry-after') || '';
        }
        assert.equal(lastStatus, 429);
        assert.ok(Number(retryAfter) > 0);

        // IP limit (15 total) triggers even across different usernames and rotated spoofed X-Forwarded-For headers
        let ipLimitedStatus = 0;
        for (let i = 0; i < 4; i += 1) {
          const res = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
              'X-Forwarded-For': `203.0.113.${i + 1}`,
            },
            body: JSON.stringify({ username: `other_user_${i}`, password: 'wrong-password-attempt' }),
          });
          ipLimitedStatus = res.status;
          retryAfter = res.headers.get('retry-after') || '';
        }
        assert.equal(ipLimitedStatus, 429);
        assert.ok(Number(retryAfter) > 0);
      }
    );
  } finally {
    if (prevIpMax === undefined) delete process.env.LOGIN_RATE_LIMIT_IP_MAX;
    else process.env.LOGIN_RATE_LIMIT_IP_MAX = prevIpMax;
    if (prevUserMax === undefined) delete process.env.LOGIN_RATE_LIMIT_USER_MAX;
    else process.env.LOGIN_RATE_LIMIT_USER_MAX = prevUserMax;
  }
});

test('SlidingWindowRateLimiter strictly bounds memory under distributed key floods via LRU eviction', () => {
  const limiter = new SlidingWindowRateLimiter(100);
  const now = 1_700_000_000_000;
  for (let i = 0; i < 2500; i += 1) {
    limiter.check('signup_ip', `198.51.${Math.floor(i / 256)}.${i % 256}`, 10, 60_000, now);
  }
  assert.ok(limiter.size <= 100, `Expected limiter size <= 100, got ${limiter.size}`);
});

test('Input validation rejects invalid types, non-JSON Content-Type, strict booleans, invalid UUIDs, oversized payloads, and sanitizes internal errors', async () => {
  await withTestServer(
    (fn) => {
      if (fn === 'lb_get_workspace') {
        throw new Error('relation "public.secret_table" at character 42 stack trace leak');
      }
      return null;
    },
    async (baseUrl) => {
      const headers = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: 'lb_session=valid_cookie_token',
      };

      // Reject non-JSON Content-Type -> 415
      const wrongContentType = await fetch(`${baseUrl}/api/logs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: 'lb_session=valid_cookie_token',
        },
        body: JSON.stringify({ message: 'hello' }),
      });
      assert.equal(wrongContentType.status, 415);

      // Reject JSON array instead of object -> 400
      const arrayBody = await fetch(`${baseUrl}/api/logs`, {
        method: 'POST',
        headers,
        body: JSON.stringify(['not', 'an', 'object']),
      });
      assert.equal(arrayBody.status, 400);

      // Reject string "false" for boolean pinned (was coerced to true by Boolean("false")!)
      const stringPinned = await fetch(`${baseUrl}/api/logs`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ message: 'hello', pinned: 'false' }),
      });
      assert.equal(stringPinned.status, 400);

      const stringPinnedWebhook = await fetch(`${baseUrl}/api/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer lbk_test_token_1234567890abcdef',
        },
        body: JSON.stringify({ message: 'hello', pinned: 'false' }),
      });
      assert.equal(stringPinnedWebhook.status, 400);

      // Weak new password (< 6 chars) rejected on change-password
      const weakPw = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ currentPassword: 'old-password', newPassword: 'short' }),
      });
      assert.equal(weakPw.status, 400);

      // 6-character password is accepted by validator & change-password
      assert.equal(validatePassword('12345'), 'Password must be between 6 and 128 characters.');
      assert.equal(validatePassword('123456'), null);
      const validShortPw = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ currentPassword: 'old-password', newPassword: 'abc123' }),
      });
      assert.notEqual(validShortPw.status, 400);

      // Invalid/empty login payload rejected
      const badUser = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ username: '', password: 'strong-password-123' }),
      });
      assert.equal(badUser.status, 400);

      // Invalid UUID on category update
      const badUuid = await fetch(`${baseUrl}/api/categories/not-a-uuid`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ name: 'Test', color: '#3b82f6' }),
      });
      assert.equal(badUuid.status, 400);

      // Invalid hex color
      const badColor = await fetch(`${baseUrl}/api/categories`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'Test', color: 'javascript:alert(1)' }),
      });
      assert.equal(badColor.status, 400);

      // Oversized message (> 10,000 chars)
      const bigLog = await fetch(`${baseUrl}/api/logs`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ message: 'x'.repeat(10_001), tags: [] }),
      });
      assert.equal(bigLog.status, 400);

      // > 25 tags
      const tooManyTags = await fetch(`${baseUrl}/api/logs`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          message: 'hello',
          tags: Array.from({ length: 26 }, (_, i) => `t${i}`),
        }),
      });
      assert.equal(tooManyTags.status, 400);

      // > 200 bulk IDs & stray category_id on non-category action
      const validUuid = '11111111-1111-4111-8111-111111111111';
      const tooManyBulk = await fetch(`${baseUrl}/api/logs/bulk`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ids: Array.from({ length: 201 }, () => validUuid),
          type: 'pin',
        }),
      });
      assert.equal(tooManyBulk.status, 400);

      const strayBulkCategory = await fetch(`${baseUrl}/api/logs/bulk`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ids: [validUuid],
          type: 'pin',
          category_id: validUuid,
        }),
      });
      assert.equal(strayBulkCategory.status, 400);

      const emptyBulkTag = await fetch(`${baseUrl}/api/logs/bulk`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ids: [validUuid],
          type: 'add_tag',
          tag: '   ',
        }),
      });
      assert.equal(emptyBulkTag.status, 400);

      // Malformed JSON
      const badJson = await fetch(`${baseUrl}/api/logs`, {
        method: 'POST',
        headers,
        body: '{not valid json',
      });
      assert.equal(badJson.status, 400);
      assert.equal((await badJson.json()).code, 'INVALID_JSON');

      // Sanitized internal error (never leaks SQL/table names)
      const internalErr = await fetch(`${baseUrl}/api/workspace`, {
        headers: { Cookie: 'lb_session=valid_cookie_token' },
      });
      assert.equal(internalErr.status, 500);
      const errBody = await internalErr.json();
      assert.equal(errBody.error, 'Internal server error.');
      assert.equal(errBody.code, 'INTERNAL_ERROR');
    }
  );
});

test('mapSupabaseRpcError maps PASSWORD_CHANGE_REQUIRED and PUBLIC_SIGNUP_DISABLED to HTTP 403', () => {
  const err = mapSupabaseRpcError(400, {
    message: 'PASSWORD_CHANGE_REQUIRED: Password change is required before accessing this resource.',
    code: 'P0001',
  });
  assert.equal(err.status, 403);
  assert.equal(err.code, 'PASSWORD_CHANGE_REQUIRED');
  assert.match(err.message, /Password change is required/i);

  const signupDisabledErr = mapSupabaseRpcError(400, {
    message: 'PUBLIC_SIGNUP_DISABLED: Public registration is disabled.',
    code: 'P0001',
  });
  assert.equal(signupDisabledErr.status, 403);
  assert.equal(signupDisabledErr.code, 'SIGNUP_DISABLED');
  assert.match(signupDisabledErr.message, /disabled/i);
});

test('Mandatory password change BFF flow: login, session restore, route blocking, wrong password, update, and logout', async () => {
  const state = {
    mustChangePassword: true,
    currentToken: 'lbs_initial_forced_token_123456',
    currentPassword: 'TempPassword-1!',
  };

  await withTestServer(
    (fn, params) => {
      if (fn === 'lb_login') {
        if (params.p_username === 'legacy_user') {
          return {
            token: 'lbs_legacy_user_token_1234567890',
            user: {
              id: '22222222-2222-4222-8222-222222222222',
              username: 'legacy_user',
              must_change_password: false,
            },
          };
        }
        return {
          token: state.currentToken,
          user: {
            id: '33333333-3333-4333-8333-333333333333',
            username: 'manual_user',
            must_change_password: state.mustChangePassword,
          },
        };
      }

      if (fn === 'lb_me') {
        if (params.p_token === state.currentToken) {
          return {
            id: '33333333-3333-4333-8333-333333333333',
            username: 'manual_user',
            must_change_password: state.mustChangePassword,
          };
        }
        throw new BffError('Session expired or invalid', 401, 'UNAUTHORIZED');
      }

      if (fn === 'lb_change_password') {
        if (params.p_token !== state.currentToken) {
          throw new BffError('Session expired or invalid', 401, 'UNAUTHORIZED');
        }
        if (params.p_current_password !== state.currentPassword) {
          throw new BffError('Current password is incorrect.', 400);
        }
        state.currentPassword = String(params.p_new_password);
        state.mustChangePassword = false;
        state.currentToken = 'lbs_unlocked_rotated_token_123456';
        return {
          ok: true,
          token: state.currentToken,
          user: {
            id: '33333333-3333-4333-8333-333333333333',
            username: 'manual_user',
            must_change_password: false,
          },
        };
      }

      if (fn === 'lb_logout') {
        return true;
      }

      if (
        fn === 'lb_get_workspace' ||
        fn === 'lb_create_log' ||
        fn === 'lb_create_category' ||
        fn === 'lb_export_logs' ||
        fn === 'lb_list_api_tokens'
      ) {
        if (params.p_token !== state.currentToken) {
          throw new BffError('Session expired or invalid', 401, 'UNAUTHORIZED');
        }
        if (state.mustChangePassword) {
          throw new BffError(
            'Password change is required before accessing this resource.',
            403,
            'PASSWORD_CHANGE_REQUIRED'
          );
        }
        if (fn === 'lb_get_workspace') {
          return {
            categories: [],
            tags: [],
            logs: [],
            total_count: 0,
            page: 1,
            page_size: 20,
            stats: {
              total_logs: 0,
              pinned_logs: 0,
              total_categories: 0,
              total_tags: 0,
              by_category: [],
              by_tag: [],
              by_day: [],
            },
          };
        }
        return [];
      }

      return null;
    },
    async (baseUrl) => {
      // 1. Existing user with must_change_password = false receives flag = false
      const legacyLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ username: 'legacy_user', password: 'existing-password' }),
      });
      assert.equal(legacyLogin.status, 200);
      const legacyBody = await legacyLogin.json();
      assert.equal(legacyBody.user.must_change_password, false);

      // 2. Newly created user logs in and receives must_change_password = true
      const manualLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ username: 'manual_user', password: 'TempPassword-1!' }),
      });
      assert.equal(manualLogin.status, 200);
      const manualBody = await manualLogin.json();
      assert.equal(manualBody.user.must_change_password, true);

      const initialCookie = `lb_session=${state.currentToken}`;

      // 3. Session restore (/api/auth/me) preserves must_change_password = true across refresh
      const meBefore = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Cookie: initialCookie },
      });
      assert.equal(meBefore.status, 200);
      assert.equal((await meBefore.json()).user.must_change_password, true);

      // 4. Protected routes are blocked with 403 PASSWORD_CHANGE_REQUIRED while flag is true
      const protectedCalls = [
        fetch(`${baseUrl}/api/workspace`, { headers: { Cookie: initialCookie } }),
        fetch(`${baseUrl}/api/logs`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            Cookie: initialCookie,
          },
          body: JSON.stringify({ message: 'bypass attempt', tags: [] }),
        }),
        fetch(`${baseUrl}/api/categories`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            Cookie: initialCookie,
          },
          body: JSON.stringify({ name: 'Bypass', color: '#3b82f6' }),
        }),
        fetch(`${baseUrl}/api/logs/export`, { headers: { Cookie: initialCookie } }),
        fetch(`${baseUrl}/api/tokens`, { headers: { Cookie: initialCookie } }),
      ];

      for (const res of await Promise.all(protectedCalls)) {
        assert.equal(res.status, 403);
        const err = await res.json();
        assert.equal(err.code, 'PASSWORD_CHANGE_REQUIRED');
      }

      // 5. Wrong current password fails and preserves must_change_password = true
      const badCp = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: initialCookie,
        },
        body: JSON.stringify({
          currentPassword: 'wrong-password',
          newPassword: 'Updated-Strong-Password-1!',
        }),
      });
      assert.equal(badCp.status, 400);
      assert.equal(state.mustChangePassword, true);

      // 6. Logout succeeds even while must_change_password = true
      const logoutWhileFlagged = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: initialCookie,
        },
      });
      assert.equal(logoutWhileFlagged.status, 200);
      assert.match(logoutWhileFlagged.headers.get('set-cookie') || '', /Max-Age=0/i);

      // 7. Valid password change updates flag to false, rotates cookie, and unlocks workspace
      const goodCp = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: initialCookie,
        },
        body: JSON.stringify({
          currentPassword: 'TempPassword-1!',
          newPassword: 'Updated-Strong-Password-1!',
        }),
      });
      assert.equal(goodCp.status, 200);
      const cpBody = await goodCp.json();
      assert.equal(cpBody.ok, true);
      assert.equal(cpBody.user.must_change_password, false);
      const rotatedCookieHeader = goodCp.headers.get('set-cookie') || '';
      assert.match(rotatedCookieHeader, /lb_session=lbs_unlocked_rotated_token_123456/);

      const unlockedWorkspace = await fetch(`${baseUrl}/api/workspace`, {
        headers: { Cookie: 'lb_session=lbs_unlocked_rotated_token_123456' },
      });
      assert.equal(unlockedWorkspace.status, 200);
    }
  );
});

test('EMAIL_NOT_VERIFIED maps to HTTP 403 and public config/CSP permit Turnstile without secrets', async () => {
  const err = mapSupabaseRpcError(400, {
    message: 'EMAIL_NOT_VERIFIED: Please verify your email address before signing in.',
    code: 'P0001',
  });
  assert.equal(err.status, 403);
  assert.equal(err.code, 'EMAIL_NOT_VERIFIED');
  assert.match(err.message, /verify your email/i);

  await withTestServer(
    (fn, params) => {
      if (fn === 'lb_login') {
        assert.equal(params.p_username, `${'a'.repeat(60)}@example.com`);
        return {
          token: 'lbs_email_login_token',
          user: { id: '44444444-4444-4444-8444-444444444444', username: 'alice', must_change_password: false },
        };
      }
      if (fn === 'lb_verify_email') {
        if (params.p_code === '123456') {
          return { ok: true, verified: true, code: 'EMAIL_VERIFIED', message: 'Email verified.' };
        }
        if (params.p_code === '111111') {
          return { ok: false, verified: true, code: 'ALREADY_VERIFIED', message: 'Email is already verified.' };
        }
        if (params.p_code === '222222') {
          return { ok: false, verified: false, code: 'OTP_EXPIRED', message: 'Verification code expired.' };
        }
        if (params.p_code === '333333') {
          return { ok: false, verified: false, code: 'OTP_LOCKED', message: 'Too many attempts.' };
        }
        return { ok: false, verified: false, code: 'INVALID_OTP', message: 'Invalid verification code.' };
      }
      return null;
    },
    async (baseUrl) => {
      const cfgRes = await fetch(`${baseUrl}/api/config`);
      assert.equal(cfgRes.status, 200);
      const csp = cfgRes.headers.get('content-security-policy') || '';
      assert.match(csp, /script-src[^;]*https:\/\/challenges\.cloudflare\.com/);
      assert.match(csp, /frame-src[^;]*https:\/\/challenges\.cloudflare\.com/);
      assert.match(csp, /connect-src[^;]*https:\/\/challenges\.cloudflare\.com/);
      const cfgBody = await cfgRes.json();
      assert.equal(cfgBody.turnstileSiteKey, '0x4AAAAAAG0QV4EkASUoHG5K');
      assert.equal('turnstileSecretKey' in cfgBody, false);
      assert.equal('resendApiKey' in cfgBody, false);

      // Email identifier > 64 chars is accepted on login
      const longEmail = `${'a'.repeat(60)}@example.com`;
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ username: longEmail, password: 'valid-password' }),
      });
      assert.equal(loginRes.status, 200);

      // Invalid OTP format rejected with 400
      const badOtpRes = await fetch(`${baseUrl}/api/auth/verify-email`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ email: 'alice@example.com', code: '12ab' }),
      });
      assert.equal(badOtpRes.status, 400);

      // Valid OTP payload forwarded to lb_verify_email
      const verifyOkRes = await fetch(`${baseUrl}/api/auth/verify-email`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ email: 'Alice@Example.com', code: '123456' }),
      });
      assert.equal(verifyOkRes.status, 200);
      assert.deepEqual(await verifyOkRes.json(), {
        ok: true,
        verified: true,
        code: 'EMAIL_VERIFIED',
        message: 'Email verified.',
      });

      for (const [code, expectedCode] of [
        ['111111', 'ALREADY_VERIFIED'],
        ['222222', 'OTP_EXPIRED'],
        ['333333', 'OTP_LOCKED'],
      ] as const) {
        const res = await fetch(`${baseUrl}/api/auth/verify-email`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify({ email: 'alice@example.com', code }),
        });
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.code, expectedCode);
      }
    }
  );
});

test('Express BFF isolates Supabase and Arianet sessions, exposes public provider profiles only, and allows Arianet in CSP', async () => {
  const providerCalls: Array<{ fn: string; provider: string }> = [];

  await withTestServer(
    () => null,
    async (baseUrl) => {
      const cfgRes = await fetch(`${baseUrl}/api/config`);
      assert.equal(cfgRes.status, 200);
      const csp = cfgRes.headers.get('content-security-policy') || '';
      assert.match(csp, /connect-src[^;]*https:\/\/\*\.baas\.arianet\.app/);
      const cfgBody = await cfgRes.json();
      assert.ok(cfgBody.providers?.supabase);
      assert.ok(cfgBody.providers?.arianet);
      assert.equal('serviceRoleKey' in cfgBody.providers.arianet, false);
      assert.equal('secretKey' in cfgBody.providers.supabase, false);
      assert.equal('ARIANET_SERVICE_ROLE_KEY' in cfgBody, false);

      // Login against Arianet -> sets isolated lb_session_arianet cookie
      const ariaLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'X-Cloud-Provider': 'arianet',
        },
        body: JSON.stringify({ username: 'bob', password: 'valid-password' }),
      });
      assert.equal(ariaLogin.status, 200);
      const ariaCookie = ariaLogin.headers.get('set-cookie') || '';
      assert.match(ariaCookie, /lb_session_arianet=lbs_arianet_cookie_token/);
      assert.equal(/lb_session=lbs_arianet_cookie_token/.test(ariaCookie), false);

      // Login against Supabase -> sets lb_session cookie
      const supaLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'X-Cloud-Provider': 'supabase',
        },
        body: JSON.stringify({ username: 'alice', password: 'valid-password' }),
      });
      assert.equal(supaLogin.status, 200);
      const supaCookie = supaLogin.headers.get('set-cookie') || '';
      assert.match(supaCookie, /lb_session=lbs_supabase_cookie_token/);

      // Sending only Supabase cookie on an Arianet request must fail 401
      const crossProvider = await fetch(`${baseUrl}/api/auth/me`, {
        headers: {
          'X-Cloud-Provider': 'arianet',
          Cookie: 'lb_session=lbs_supabase_cookie_token',
        },
      });
      assert.equal(crossProvider.status, 401);

      // Sending Arianet cookie on Arianet request succeeds and forwards provider='arianet'
      const ariaMe = await fetch(`${baseUrl}/api/auth/me`, {
        headers: {
          'X-Cloud-Provider': 'arianet',
          Cookie: 'lb_session_arianet=lbs_arianet_cookie_token',
        },
      });
      assert.equal(ariaMe.status, 200);
      assert.ok(providerCalls.some((c) => c.fn === 'lb_login' && c.provider === 'arianet'));
      assert.ok(providerCalls.some((c) => c.fn === 'lb_login' && c.provider === 'supabase'));
      assert.ok(providerCalls.some((c) => c.fn === 'lb_me' && c.provider === 'arianet'));
    },
    {
      rpcCaller: async <T>(
        fn: string,
        _params: Record<string, unknown>,
        options?: { provider?: string }
      ) => {
        const provider = options?.provider || 'supabase';
        providerCalls.push({ fn, provider });
        if (fn === 'lb_login') {
          return {
            token: provider === 'arianet' ? 'lbs_arianet_cookie_token' : 'lbs_supabase_cookie_token',
            user: {
              id: provider === 'arianet' ? 'u-aria' : 'u-supa',
              username: provider === 'arianet' ? 'bob' : 'alice',
              must_change_password: false,
            },
          } as T;
        }
        if (fn === 'lb_me') {
          return {
            id: provider === 'arianet' ? 'u-aria' : 'u-supa',
            username: provider === 'arianet' ? 'bob' : 'alice',
            must_change_password: false,
          } as T;
        }
        return null as T;
      },
    }
  );
});

test('mapSupabaseRpcError references the active provider for PGRST202 / SCHEMA_MISSING', () => {
  const ariaErr = mapSupabaseRpcError(
    404,
    { code: 'PGRST202', message: 'Could not find the function public.lb_get_workspace' },
    'arianet'
  );
  assert.equal(ariaErr.code, 'SCHEMA_MISSING');
  assert.match(ariaErr.message, /Arianet/);
  assert.doesNotMatch(ariaErr.message, /Supabase/);

  const supaErr = mapSupabaseRpcError(
    404,
    { code: 'PGRST202', message: 'Could not find the function public.lb_get_workspace' },
    'supabase'
  );
  assert.equal(supaErr.code, 'SCHEMA_MISSING');
  assert.match(supaErr.message, /Supabase/);
  assert.doesNotMatch(supaErr.message, /Arianet/);
});

test('BFF /api/workspace and /api/logs/export send strictly canonical schema.sql keys and filter in memory', async () => {
  const sampleLogs = [
    {
      id: 'b1',
      message: 'Production release',
      category_id: '11111111-1111-4111-8111-111111111111',
      category_name: 'Deploy',
      category_color: '#3b82f6',
      tags: [{ id: 't1', name: 'prod', color: '#10b981' }],
      pinned: true,
      created_at: '2026-04-10T10:00:00.000Z',
      updated_at: '2026-04-10T10:00:00.000Z',
    },
    {
      id: 'b2',
      message: 'Local note',
      category_id: null,
      category_name: null,
      category_color: null,
      tags: [],
      pinned: false,
      created_at: '2026-04-01T10:00:00.000Z',
      updated_at: '2026-04-01T10:00:00.000Z',
    },
  ];

  await withTestServer(
    (fn, params) => {
      if (fn === 'lb_get_workspace') {
        return {
          categories: [],
          tags: [],
          logs: sampleLogs,
          total_count: sampleLogs.length,
          page: params.p_page,
          page_size: params.p_page_size,
          stats: {
            total_logs: sampleLogs.length,
            pinned_logs: 1,
            total_categories: 1,
            total_tags: 1,
            by_category: [],
            by_tag: [],
            by_day: [],
          },
        };
      }
      if (fn === 'lb_export_logs') {
        return sampleLogs;
      }
      return null;
    },
    async (baseUrl, calls) => {
      const headers = {
        'X-Cloud-Provider': 'arianet',
        Cookie: 'lb_session_arianet=lbs_arianet_tok',
      };

      const unfiltered = await fetch(`${baseUrl}/api/workspace?page=2&pageSize=10`, { headers });
      assert.equal(unfiltered.status, 200);
      assert.deepEqual(Object.keys(calls[0].params).sort(), ['p_page', 'p_page_size', 'p_token']);

      const filtered = await fetch(
        `${baseUrl}/api/workspace?page=1&pageSize=10&q=release&categoryId=11111111-1111-4111-8111-111111111111&tags=prod&tagMatchMode=all&dateFrom=2026-04-09&pinnedOnly=true`,
        { headers }
      );
      assert.equal(filtered.status, 200);
      const filteredBody = (await filtered.json()) as { logs: Array<{ id: string }>; total_count: number };
      assert.deepEqual(Object.keys(calls[1].params).sort(), ['p_page', 'p_page_size', 'p_token']);
      assert.equal(filteredBody.total_count, 1);
      assert.equal(filteredBody.logs[0].id, 'b1');

      const exported = await fetch(`${baseUrl}/api/logs/export?q=release&pinnedOnly=true`, { headers });
      assert.equal(exported.status, 200);
      const exportedBody = (await exported.json()) as { logs: Array<{ id: string }> };
      assert.deepEqual(Object.keys(calls[2].params).sort(), ['p_token']);
      assert.deepEqual(
        exportedBody.logs.map((l) => l.id),
        ['b1']
      );
    }
  );
});

test('Google Sign-In BFF route sets isolated remember-me cookies, omits raw token, and validates inputs', async () => {
  const publicAuthCalls: Array<{ payload: Record<string, unknown>; provider?: string }> = [];
  const prevGoogleClientId = process.env.GOOGLE_WEB_CLIENT_ID;
  process.env.GOOGLE_WEB_CLIENT_ID = 'test-client-123.apps.googleusercontent.com';

  try {
    await withTestServer(
      () => null,
      async (baseUrl) => {
        // GET /api/config exposes public googleWebClientId and CSP allows Google Identity Services
        const configRes = await fetch(`${baseUrl}/api/config`);
        assert.equal(configRes.status, 200);
        const csp = configRes.headers.get('content-security-policy') || '';
        assert.match(csp, /https:\/\/accounts\.google\.com/);
        assert.match(csp, /https:\/\/oauth2\.googleapis\.com/);
        const configBody = (await configRes.json()) as { googleWebClientId?: string };
        assert.equal(configBody.googleWebClientId, 'test-client-123.apps.googleusercontent.com');

        // Reject missing/invalid id_token
        const badTokenRes = await fetch(`${baseUrl}/api/auth/login/google`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify({ id_token: '' }),
        });
        assert.equal(badTokenRes.status, 400);

        // Reject non-boolean rememberMe
        const badRememberRes = await fetch(`${baseUrl}/api/auth/login/google`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify({ id_token: 'valid.google.idtoken', rememberMe: 'yes' }),
        });
        assert.equal(badRememberRes.status, 400);

        // Valid Google login with rememberMe: true -> 30d cookie, provider forwarded, no raw token in body
        const okRememberRes = await fetch(`${baseUrl}/api/auth/login/google`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            'X-Cloud-Provider': 'arianet',
          },
          body: JSON.stringify({ id_token: 'valid.google.idtoken', rememberMe: true }),
        });
        assert.equal(okRememberRes.status, 200);
        const okRememberBody = (await okRememberRes.json()) as Record<string, unknown>;
        assert.equal('token' in okRememberBody, false);
        assert.equal((okRememberBody.user as { provider?: string }).provider, 'arianet');
        const rememberCookie = okRememberRes.headers.get('set-cookie') || '';
        assert.match(rememberCookie, /lb_session_arianet=lbs_google_aria_tok/);
        assert.match(rememberCookie, /Max-Age=2592000/i);
        assert.match(rememberCookie, /lb_remember_arianet=1/);
        assert.equal(publicAuthCalls[0].provider, 'arianet');
        assert.equal(publicAuthCalls[0].payload.action, 'google_login');

        // Valid Google login with rememberMe: false -> 12h cookie
        const okShortRes = await fetch(`${baseUrl}/api/auth/login/google`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            'X-Cloud-Provider': 'supabase',
          },
          body: JSON.stringify({ id_token: 'valid.google.idtoken', rememberMe: false }),
        });
        assert.equal(okShortRes.status, 200);
        const shortCookie = okShortRes.headers.get('set-cookie') || '';
        assert.match(shortCookie, /lb_session=lbs_google_supa_tok/);
        assert.match(shortCookie, /Max-Age=43200/i);
        assert.match(shortCookie, /lb_remember=0/);
      },
      {
        publicAuthCaller: async <T>(payload: Record<string, unknown>, options?: { provider?: string }) => {
          const provider = options?.provider || 'supabase';
          publicAuthCalls.push({ payload, provider });
          return {
            ok: true,
            token: provider === 'arianet' ? 'lbs_google_aria_tok' : 'lbs_google_supa_tok',
            user: {
              id: '22222222-2222-4222-8222-222222222222',
              username: 'google.user',
              must_change_password: false,
            },
          } as T;
        },
      }
    );
  } finally {
    if (prevGoogleClientId === undefined) {
      delete process.env.GOOGLE_WEB_CLIENT_ID;
    } else {
      process.env.GOOGLE_WEB_CLIENT_ID = prevGoogleClientId;
    }
  }
});

test('Password login rememberMe=false sets 12h cookie and change-password preserves that preference', async () => {
  await withTestServer(
    (fn) => {
      if (fn === 'lb_login') {
        return {
          token: 'lbs_short_tok',
          user: { id: '33333333-3333-4333-8333-333333333333', username: 'alice' },
        };
      }
      if (fn === 'lb_change_password') {
        return {
          ok: true,
          token: 'lbs_short_rotated_tok',
          user: { id: '33333333-3333-4333-8333-333333333333', username: 'alice', must_change_password: false },
        };
      }
      return null;
    },
    async (baseUrl) => {
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ username: 'alice', password: 'old-password-123', rememberMe: false }),
      });
      assert.equal(loginRes.status, 200);
      const loginCookie = loginRes.headers.get('set-cookie') || '';
      assert.match(loginCookie, /lb_session=lbs_short_tok/);
      assert.match(loginCookie, /Max-Age=43200/i);
      assert.match(loginCookie, /lb_remember=0/);

      const changeRes = await fetch(`${baseUrl}/api/auth/change-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: 'lb_session=lbs_short_tok; lb_remember=0',
        },
        body: JSON.stringify({ currentPassword: 'old-password-123', newPassword: 'new-password-456' }),
      });
      assert.equal(changeRes.status, 200);
      const rotatedCookie = changeRes.headers.get('set-cookie') || '';
      assert.match(rotatedCookie, /lb_session=lbs_short_rotated_tok/);
      assert.match(rotatedCookie, /Max-Age=43200/i);
      assert.match(rotatedCookie, /lb_remember=0/);
    }
  );
});

test('BFF reset-password, set-password, and change-username enforce validation and session rotation', async () => {
  const calls: Array<{ fn: string; params: Record<string, unknown> }> = [];
  await withTestServer(
    (fn, params) => {
      calls.push({ fn, params });
      if (fn === 'lb_reset_password') {
        return { ok: true, code: 'PASSWORD_RESET', message: 'Password reset successfully.' };
      }
      if (fn === 'lb_set_password') {
        if (params.p_token === 'lbs_has_pw_tok') {
          return { ok: false, code: 'PASSWORD_ALREADY_SET', message: 'A password is already set.' };
        }
        return {
          ok: true,
          token: 'lbs_after_set_pw',
          user: {
            id: '44444444-4444-4444-8444-444444444444',
            username: 'google_user',
            email: 'g@example.com',
            must_change_password: false,
            has_password: true,
          },
        };
      }
      if (fn === 'lb_change_username') {
        return {
          ok: true,
          user: {
            id: '44444444-4444-4444-8444-444444444444',
            username: params.p_new_username,
            email: 'g@example.com',
            must_change_password: false,
            has_password: true,
          },
        };
      }
      return null;
    },
    async (baseUrl) => {
      // Invalid reset code rejected
      const badReset = await fetch(`${baseUrl}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ email: 'g@example.com', code: '123', newPassword: 'new-password-123' }),
      });
      assert.equal(badReset.status, 400);

      // Valid reset code succeeds
      const okReset = await fetch(`${baseUrl}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ email: 'g@example.com', code: '123456', newPassword: 'new-password-123' }),
      });
      assert.equal(okReset.status, 200);
      assert.equal((await okReset.json()).ok, true);

      // set-password rejects when already set
      const conflictSet = await fetch(`${baseUrl}/api/auth/set-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: 'lb_session=lbs_has_pw_tok; lb_remember=1',
        },
        body: JSON.stringify({ newPassword: 'new-password-123' }),
      });
      assert.equal(conflictSet.status, 409);

      // set-password succeeds for Google-only account and rotates cookie preserving 30d TTL
      const okSet = await fetch(`${baseUrl}/api/auth/set-password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: 'lb_session=lbs_google_tok; lb_remember=1',
        },
        body: JSON.stringify({ newPassword: 'new-password-123' }),
      });
      assert.equal(okSet.status, 200);
      const setJson = await okSet.json();
      assert.equal(setJson.user.has_password, true);
      const setCookie = okSet.headers.get('set-cookie') || '';
      assert.match(setCookie, /lb_session=lbs_after_set_pw/);
      assert.match(setCookie, /Max-Age=2592000/i);

      // change-username validates format and forwards normalized username
      const badUser = await fetch(`${baseUrl}/api/auth/change-username`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: 'lb_session=lbs_after_set_pw',
        },
        body: JSON.stringify({ newUsername: 'a' }),
      });
      assert.equal(badUser.status, 400);

      const okUser = await fetch(`${baseUrl}/api/auth/change-username`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: 'lb_session=lbs_after_set_pw',
        },
        body: JSON.stringify({ newUsername: '  Amir.New  ' }),
      });
      assert.equal(okUser.status, 200);
      assert.equal((await okUser.json()).user.username, 'amir.new');
    }
  );
  assert.ok(calls.some((c) => c.fn === 'lb_reset_password'));
  assert.ok(calls.some((c) => c.fn === 'lb_set_password'));
  assert.ok(calls.some((c) => c.fn === 'lb_change_username' && c.params.p_new_username === 'amir.new'));
});

