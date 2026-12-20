import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import type { AppConfig } from '../types/logbook';
import {
  clearPendingSignupCredentials,
  fetchWorkspace,
  getActiveCloudProvider,
  getPendingSignupPasswordForEmail,
  getStoredStaticSessionTokenForTest,
  hasPendingSignupCredentials,
  login,
  logout,
  publicSignup,
  resendVerificationOtp,
  resetApiClientForTests,
  sendWebhookLog,
  setActiveCloudProvider,
  setPendingSignupCredentials,
  verifyEmailOtp,
} from './client';

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    get size() {
      return store.size;
    },
    snapshot: () => Object.fromEntries(store.entries()),
  };
}

const TEST_CONFIG: AppConfig = {
  supabaseUrl: 'https://supa-test.supabase.co',
  supabasePublishableKey: 'sb_publishable_test_key',
  supabaseConfigured: true,
  providers: {
    supabase: {
      url: 'https://supa-test.supabase.co',
      anonKey: 'sb_publishable_test_key',
      configured: true,
    },
    arianet: {
      url: 'https://aria-test.baas.arianet.app',
      anonKey: 'arianet_public_anon_test_key',
      configured: true,
    },
  },
  bffEnabled: false,
  turnstileSiteKey: '0x4AAAAAAG0QV4EkASUoHG5K',
};

const EMPTY_QUERY = {
  q: '',
  categoryId: '',
  selectedTags: [] as string[],
  tagMatchMode: 'any' as const,
  dateFrom: '',
  pinnedOnly: false,
  page: 1,
  pageSize: 20,
};

interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function mockFetchSequence(
  handler: (call: FetchCall) => { status?: number; body: unknown }
): { calls: FetchCall[]; restore: () => void } {
  const calls: FetchCall[] = [];
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawHeaders = (init?.headers ?? {}) as Record<string, string>;
    const normalizedHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawHeaders)) {
      normalizedHeaders[k.toLowerCase()] = v;
    }
    const call: FetchCall = {
      url: String(input),
      method: init?.method || 'GET',
      headers: normalizedHeaders,
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
    };
    calls.push(call);
    const res = handler(call);
    const status = res.status ?? 200;
    return new Response(JSON.stringify(res.body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  return {
    calls,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

let sessionStorageMock: ReturnType<typeof createMemoryStorage>;
let localStorageMock: ReturnType<typeof createMemoryStorage>;

beforeEach(() => {
  sessionStorageMock = createMemoryStorage();
  localStorageMock = createMemoryStorage();
  (globalThis as Record<string, unknown>).window = {
    sessionStorage: sessionStorageMock,
    localStorage: localStorageMock,
    location: { origin: 'https://logbook.example.com' },
  };
  resetApiClientForTests({ config: TEST_CONFIG, provider: 'supabase' });
});

test('switching providers clears RAM-only pending signup password and isolates session tokens', async () => {
  const mock = mockFetchSequence((call) => {
    if (call.url === 'https://supa-test.supabase.co/rest/v1/rpc/lb_login') {
      return {
        body: {
          token: 'lbs_supabase_token_abc',
          user: { id: 'u-supa', username: 'alice', must_change_password: false },
        },
      };
    }
    if (call.url === 'https://aria-test.baas.arianet.app/rest/v1/rpc/lb_login') {
      return {
        body: {
          token: 'lbs_arianet_token_xyz',
          user: { id: 'u-aria', username: 'bob', must_change_password: false },
        },
      };
    }
    if (call.url.endsWith('/rest/v1/rpc/lb_get_workspace')) {
      return {
        body: {
          categories: [],
          tags: [],
          logs: [],
          total_count: 0,
          stats: {
            total_logs: 0,
            pinned_logs: 0,
            category_counts: [],
            tag_counts: [],
            daily_activity: [],
          },
        },
      };
    }
    if (call.url.endsWith('/rest/v1/rpc/lb_logout')) {
      return { body: { ok: true } };
    }
    return { status: 404, body: { message: `Unexpected ${call.url}` } };
  });

  try {
    // Store transient password in RAM for Supabase signup flow
    setPendingSignupCredentials('alice@example.com', 'super-secret-pass', 'supabase');
    assert.equal(hasPendingSignupCredentials(), true);
    assert.equal(getPendingSignupPasswordForEmail('alice@example.com', 'arianet'), null);

    // Log into Supabase
    const supaLogin = await login({ username: 'alice', password: 'pw1' });
    assert.equal(supaLogin.user.provider, 'supabase');
    assert.equal(getStoredStaticSessionTokenForTest('supabase'), 'lbs_supabase_token_abc');
    assert.equal(getStoredStaticSessionTokenForTest('arianet'), null);

    // Verify plaintext password is never persisted in storage
    assert.equal(JSON.stringify(sessionStorageMock.snapshot()).includes('super-secret-pass'), false);
    assert.equal(JSON.stringify(localStorageMock.snapshot()).includes('super-secret-pass'), false);

    // Switch to Arianet -> pending signup password MUST be cleared immediately
    setActiveCloudProvider('arianet');
    assert.equal(getActiveCloudProvider(), 'arianet');
    assert.equal(hasPendingSignupCredentials(), false);
    assert.equal(getPendingSignupPasswordForEmail('alice@example.com', 'supabase'), null);

    // Arianet session token is null even though Supabase holds lbs_supabase_token_abc
    assert.equal(getStoredStaticSessionTokenForTest('arianet'), null);
    assert.equal(getStoredStaticSessionTokenForTest('supabase'), 'lbs_supabase_token_abc');

    // Log into Arianet
    const ariaLogin = await login({ username: 'bob', password: 'pw2' });
    assert.equal(ariaLogin.user.provider, 'arianet');
    assert.equal(getStoredStaticSessionTokenForTest('arianet'), 'lbs_arianet_token_xyz');
    assert.equal(getStoredStaticSessionTokenForTest('supabase'), 'lbs_supabase_token_abc');

    // Workspace call on Arianet MUST send Arianet token only
    await fetchWorkspace(EMPTY_QUERY);
    const ariaWsCall = mock.calls.find((c) => c.url.includes('aria-test.baas.arianet.app/rest/v1/rpc/lb_get_workspace'));
    assert.ok(ariaWsCall);
    assert.equal(ariaWsCall.body.p_token, 'lbs_arianet_token_xyz');
    assert.equal(ariaWsCall.headers.apikey, 'arianet_public_anon_test_key');

    // Switch back to Supabase -> workspace call MUST send Supabase token only
    setActiveCloudProvider('supabase');
    await fetchWorkspace(EMPTY_QUERY);
    const supaWsCall = mock.calls.find((c) => c.url.includes('supa-test.supabase.co/rest/v1/rpc/lb_get_workspace'));
    assert.ok(supaWsCall);
    assert.equal(supaWsCall.body.p_token, 'lbs_supabase_token_abc');
    assert.equal(supaWsCall.headers.apikey, 'sb_publishable_test_key');

    // Logout on Supabase MUST NOT clear Arianet token
    await logout();
    assert.equal(getStoredStaticSessionTokenForTest('supabase'), null);
    assert.equal(getStoredStaticSessionTokenForTest('arianet'), 'lbs_arianet_token_xyz');
  } finally {
    clearPendingSignupCredentials();
    mock.restore();
  }
});

test('Arianet publicSignup, resendVerificationOtp, verifyEmailOtp, and webhook match Supabase contract', async () => {
  setActiveCloudProvider('arianet');

  const mock = mockFetchSequence((call) => {
    if (call.url === 'https://aria-test.baas.arianet.app/functions/v1/public-auth') {
      if (call.body.action === 'signup') {
        return {
          body: {
            ok: true,
            status: 'verification_sent',
            email: 'newuser@example.com',
            message: 'Verification code sent.',
          },
        };
      }
      if (call.body.action === 'resend_otp') {
        return {
          body: {
            ok: true,
            status: 'verification_resent',
            message: 'A new code was sent.',
          },
        };
      }
    }
    if (call.url === 'https://aria-test.baas.arianet.app/rest/v1/rpc/lb_verify_email') {
      if (call.body.p_code === '111111') {
        return { body: { ok: false, verified: true, code: 'ALREADY_VERIFIED', message: 'Already verified.' } };
      }
      if (call.body.p_code === '222222') {
        return { body: { ok: false, verified: false, code: 'OTP_EXPIRED', message: 'Expired.' } };
      }
      if (call.body.p_code === '333333') {
        return { body: { ok: false, verified: false, code: 'OTP_LOCKED', message: 'Locked.' } };
      }
      if (call.body.p_code === '999999') {
        return { body: { ok: false, verified: false, code: 'INVALID_OTP', message: 'Invalid.' } };
      }
      return { body: { ok: true, verified: true, code: 'EMAIL_VERIFIED', message: 'Verified.' } };
    }
    if (call.url === 'https://aria-test.baas.arianet.app/rest/v1/rpc/lb_login') {
      return {
        status: 400,
        body: { message: 'EMAIL_NOT_VERIFIED: Please verify your email address before signing in.' },
      };
    }
    if (call.url === 'https://aria-test.baas.arianet.app/rest/v1/rpc/lb_ingest_webhook') {
      return { body: { ok: true, id: 'log-1' } };
    }
    return { status: 404, body: { message: `Unexpected ${call.url}` } };
  });

  try {
    const signupRes = await publicSignup({
      email: 'NewUser@Example.com',
      username: 'NewUser',
      password: 'strong-password-123',
      turnstileToken: 'turnstile-tok-1',
    });
    assert.equal(signupRes.status, 'verification_pending');
    assert.equal(signupRes.email, 'newuser@example.com');
    const signupCall = mock.calls[0];
    assert.equal(signupCall.url, 'https://aria-test.baas.arianet.app/functions/v1/public-auth');
    assert.equal(signupCall.headers.apikey, 'arianet_public_anon_test_key');
    assert.equal(signupCall.headers.authorization, undefined);
    assert.equal(signupCall.body.turnstile_token, 'turnstile-tok-1');

    const resendRes = await resendVerificationOtp({
      email: 'newuser@example.com',
      turnstileToken: 'turnstile-tok-2',
    });
    assert.equal(resendRes.ok, true);
    const resendCall = mock.calls[1];
    assert.equal(resendCall.url, 'https://aria-test.baas.arianet.app/functions/v1/public-auth');
    assert.equal(resendCall.body.action, 'resend_otp');
    assert.equal(resendCall.body.turnstile_token, 'turnstile-tok-2');

    // Verify all OTP response states
    assert.equal((await verifyEmailOtp({ email: 'newuser@example.com', code: '123456' })).code, 'EMAIL_VERIFIED');
    assert.equal((await verifyEmailOtp({ email: 'newuser@example.com', code: '111111' })).code, 'ALREADY_VERIFIED');
    assert.equal((await verifyEmailOtp({ email: 'newuser@example.com', code: '222222' })).code, 'OTP_EXPIRED');
    assert.equal((await verifyEmailOtp({ email: 'newuser@example.com', code: '333333' })).code, 'OTP_LOCKED');
    assert.equal((await verifyEmailOtp({ email: 'newuser@example.com', code: '999999' })).code, 'INVALID_OTP');

    // Verify EMAIL_NOT_VERIFIED maps to ApiError
    await assert.rejects(
      () => login({ username: 'newuser@example.com', password: 'strong-password-123' }),
      (err: unknown) => err instanceof Error && 'code' in err && (err as { code: string }).code === 'EMAIL_NOT_VERIFIED'
    );

    // Verify webhook calls Arianet RPC endpoint
    await sendWebhookLog('lbk_test_token', {
      message: 'Deploy succeeded',
      category: 'Deploy',
      tags: ['prod'],
      pinned: false,
    });
    const webhookCall = mock.calls.find((c) => c.url.endsWith('/rest/v1/rpc/lb_ingest_webhook'));
    assert.ok(webhookCall);
    assert.equal(webhookCall.url, 'https://aria-test.baas.arianet.app/rest/v1/rpc/lb_ingest_webhook');
    assert.equal(webhookCall.body.p_raw_token, 'lbk_test_token');
  } finally {
    mock.restore();
  }
});

test('Supabase publicSignup non-regression uses Supabase endpoint', async () => {
  setActiveCloudProvider('supabase');
  const mock = mockFetchSequence(() => ({
    body: { ok: true, status: 'verification_sent', email: 'supa@example.com', message: 'Sent.' },
  }));
  try {
    const res = await publicSignup({
      email: 'supa@example.com',
      username: 'supauser',
      password: 'strong-password-123',
      turnstileToken: 'tok-supa',
    });
    assert.equal(res.status, 'verification_pending');
    assert.equal(mock.calls[0].url, 'https://supa-test.supabase.co/functions/v1/public-auth');
    assert.equal(mock.calls[0].headers.apikey, 'sb_publishable_test_key');
  } finally {
    mock.restore();
  }
});
