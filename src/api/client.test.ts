import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import type { AppConfig } from '../types/logbook';
import {
  changePassword,
  changeUsername,
  clearPendingSignupCredentials,
  createApiToken,
  createCategory,
  createLog,
  createTag,
  deleteApiToken,
  deleteCategory,
  deleteLog,
  deleteTag,
  downloadExportLogs,
  fetchWorkspace,
  getActiveCloudProvider,
  getPendingSignupPasswordForEmail,
  getStoredStaticSessionTokenForTest,
  hasPendingSignupCredentials,
  importLogs,
  listApiTokens,
  login,
  loginWithGoogle,
  logout,
  publicSignup,
  requestPasswordReset,
  resendVerificationOtp,
  resetApiClientForTests,
  resetPassword,
  restoreSession,
  sendWebhookLog,
  setActiveCloudProvider,
  setPassword,
  setPendingSignupCredentials,
  setUnauthorizedHandler,
  stripVerboseSupabaseMetadata,
  togglePinLog,
  updateCategory,
  updateLog,
  updateTag,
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

test('lb_get_workspace sends strictly canonical keys and filters logs client-side across pages', async () => {
  setActiveCloudProvider('arianet');
  sessionStorageMock.setItem('logbook_static_session_token_arianet', 'lbs_aria_tok');

  const sampleLogs = [
    {
      id: 'log-1',
      message: 'Deploy API v2 to production',
      category_id: 'cat-deploy',
      category_name: 'Deploy',
      category_color: '#3b82f6',
      tags: [
        { id: 't1', name: 'prod', color: '#10b981' },
        { id: 't2', name: 'api', color: '#6366f1' },
      ],
      pinned: true,
      created_at: '2026-04-10T10:00:00.000Z',
      updated_at: '2026-04-10T10:00:00.000Z',
    },
    {
      id: 'log-2',
      message: 'Staging smoke test',
      category_id: 'cat-qa',
      category_name: 'QA',
      category_color: '#f59e0b',
      tags: [{ id: 't3', name: 'staging', color: '#64748b' }],
      pinned: false,
      created_at: '2026-04-08T10:00:00.000Z',
      updated_at: '2026-04-08T10:00:00.000Z',
    },
    {
      id: 'log-3',
      message: 'Deploy worker hotfix',
      category_id: 'cat-deploy',
      category_name: 'Deploy',
      category_color: '#3b82f6',
      tags: [{ id: 't1', name: 'prod', color: '#10b981' }],
      pinned: false,
      created_at: '2026-04-05T10:00:00.000Z',
      updated_at: '2026-04-05T10:00:00.000Z',
    },
  ];

  const mock = mockFetchSequence((call) => {
    if (call.url.endsWith('/rest/v1/rpc/lb_get_workspace')) {
      return {
        body: {
          categories: [],
          tags: [],
          logs: sampleLogs,
          total_count: sampleLogs.length,
          page: call.body.p_page,
          page_size: call.body.p_page_size,
          stats: {
            total_logs: sampleLogs.length,
            pinned_logs: 1,
            total_categories: 2,
            total_tags: 3,
            by_category: [],
            by_tag: [],
            by_day: [],
          },
        },
      };
    }
    return { status: 404, body: { message: `Unexpected ${call.url}` } };
  });

  try {
    // 1. Unfiltered fetch sends strictly p_token, p_page, p_page_size
    await fetchWorkspace({ ...EMPTY_QUERY, page: 2, pageSize: 15 });
    const unfilteredCall = mock.calls[0];
    assert.deepEqual(Object.keys(unfilteredCall.body).sort(), ['p_page', 'p_page_size', 'p_token']);
    assert.deepEqual(unfilteredCall.body, {
      p_token: 'lbs_aria_tok',
      p_page: 2,
      p_page_size: 15,
    });

    // 2. Filtered fetch sends strictly p_token, p_page, p_page_size (never p_q, p_category_id, etc.)
    const filteredRes = await fetchWorkspace({
      q: 'deploy',
      categoryId: 'cat-deploy',
      selectedTags: ['prod', 'api'],
      tagMatchMode: 'all',
      dateFrom: '2026-04-09',
      pinnedOnly: true,
      page: 1,
      pageSize: 10,
    });
    const filteredCall = mock.calls[1];
    assert.deepEqual(Object.keys(filteredCall.body).sort(), ['p_page', 'p_page_size', 'p_token']);
    assert.deepEqual(filteredCall.body, {
      p_token: 'lbs_aria_tok',
      p_page: 1,
      p_page_size: 500,
    });
    assert.equal(filteredRes.total_count, 1);
    assert.equal(filteredRes.logs[0].id, 'log-1');

    // 3. 'any' tag match mode works cleanly
    const anyTagRes = await fetchWorkspace({
      ...EMPTY_QUERY,
      selectedTags: ['prod', 'staging'],
      tagMatchMode: 'any',
      page: 1,
      pageSize: 2,
    });
    assert.equal(anyTagRes.total_count, 3);
    assert.deepEqual(
      anyTagRes.logs.map((l) => l.id),
      ['log-1', 'log-2']
    );
  } finally {
    mock.restore();
  }
});

test('all canonical lb_* RPC calls send exact supabase/schema.sql parameter keys', async () => {
  setActiveCloudProvider('arianet');

  const captured: Record<string, string[]> = {};
  let capturedDownloadBlob: Blob | null = null;
  const origDocument = (globalThis as Record<string, unknown>).document;
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;

  (globalThis as Record<string, unknown>).document = {
    createElement: () => ({
      href: '',
      download: '',
      click: () => {},
      remove: () => {},
    }),
    body: {
      appendChild: () => {},
      removeChild: () => {},
    },
  };
  URL.createObjectURL = (obj: Blob | MediaSource) => {
    capturedDownloadBlob = obj as Blob;
    return 'blob:test';
  };
  URL.revokeObjectURL = () => {};

  const mock = mockFetchSequence((call) => {
    const fn = call.url.split('/rest/v1/rpc/')[1];
    if (fn) {
      captured[fn] = Object.keys(call.body).sort();
    }
    if (fn === 'lb_login') {
      return {
        body: {
          token: 'lbs_canonical_tok',
          user: { id: 'u1', username: 'alice', must_change_password: false },
        },
      };
    }
    if (fn === 'lb_change_password') {
      return {
        body: {
          ok: true,
          token: 'lbs_canonical_tok_2',
          user: { id: 'u1', username: 'alice', must_change_password: false },
        },
      };
    }
    if (fn === 'lb_export_logs') {
      return {
        body: [
          {
            id: 'exp-1',
            message: 'Keep pinned',
            category_id: null,
            category_name: null,
            category_color: null,
            tags: [{ id: 't1', name: 'ops', color: '#3b82f6' }],
            pinned: true,
            created_at: '2026-04-10T10:00:00.000Z',
            updated_at: '2026-04-10T10:00:00.000Z',
          },
          {
            id: 'exp-2',
            message: 'Skip unpinned',
            category_id: null,
            category_name: null,
            category_color: null,
            tags: [],
            pinned: false,
            created_at: '2026-04-09T10:00:00.000Z',
            updated_at: '2026-04-09T10:00:00.000Z',
          },
        ],
      };
    }
    if (fn === 'lb_me') {
      return { body: { id: 'u1', username: 'alice', must_change_password: false } };
    }
    if (fn === 'lb_verify_email') {
      return { body: { ok: true, verified: true, code: 'EMAIL_VERIFIED', message: 'OK' } };
    }
    if (fn === 'lb_list_api_tokens') {
      return { body: [] };
    }
    if (fn === 'lb_import_logs') {
      return { body: { imported: 1, skipped: 0, failed: 0, errors: [] } };
    }
    return { body: { ok: true } };
  });

  try {
    await login({ username: 'alice', password: 'pw1' });
    await verifyEmailOtp({ email: 'alice@example.com', code: '123456' });
    await restoreSession('arianet');
    await changePassword('pw1', 'pw2');
    await createCategory('Work', '#3b82f6');
    await updateCategory('cat-1', 'Work 2', '#10b981');
    await deleteCategory('cat-1');
    await createTag('prod', '#22c55e');
    await updateTag('tag-1', 'production', '#16a34a');
    await deleteTag('tag-1');
    await createLog({ message: 'Hello', category_id: 'cat-1', tags: ['prod'], pinned: true });
    await updateLog('log-1', { message: 'Hello updated', category_id: null, tags: ['prod'], pinned: false });
    await togglePinLog('log-1');
    await deleteLog('log-1');
    await importLogs('json', {
      content: JSON.stringify([{ message: 'Imported log', category: 'Work', tags: ['prod'], pinned: false }]),
    });
    await downloadExportLogs('json', [], {
      q: 'pinned',
      categoryId: '',
      selectedTags: ['ops'],
      tagMatchMode: 'all',
      dateFrom: '',
      pinnedOnly: true,
    });
    await listApiTokens();
    await createApiToken('CLI');
    await deleteApiToken('tok-1');
    await logout('arianet');

    const expectedSignatures: Record<string, string[]> = {
      lb_login: ['p_password', 'p_username'],
      lb_verify_email: ['p_code', 'p_email'],
      lb_me: ['p_token'],
      lb_logout: ['p_token'],
      lb_change_password: ['p_current_password', 'p_new_password', 'p_token'],
      lb_create_category: ['p_color', 'p_name', 'p_token'],
      lb_update_category: ['p_color', 'p_id', 'p_name', 'p_token'],
      lb_delete_category: ['p_id', 'p_token'],
      lb_create_or_get_tag: ['p_color', 'p_name', 'p_token'],
      lb_update_tag: ['p_color', 'p_id', 'p_name', 'p_token'],
      lb_delete_tag: ['p_id', 'p_token'],
      lb_create_log: ['p_category_id', 'p_created_at', 'p_message', 'p_pinned', 'p_tags', 'p_token'],
      lb_update_log: [
        'p_category_id',
        'p_clear_category',
        'p_id',
        'p_message',
        'p_pinned',
        'p_tags',
        'p_token',
      ],
      lb_toggle_pin: ['p_id', 'p_token'],
      lb_delete_log: ['p_id', 'p_token'],
      lb_import_logs: ['p_records', 'p_token'],
      lb_export_logs: ['p_token'],
      lb_list_api_tokens: ['p_token'],
      lb_create_api_token: ['p_name', 'p_token'],
      lb_delete_api_token: ['p_id', 'p_token'],
    };

    for (const [fn, expectedKeys] of Object.entries(expectedSignatures)) {
      assert.deepEqual(captured[fn], expectedKeys, `Mismatch for ${fn}`);
    }

    assert.ok(capturedDownloadBlob);
    const exportedJson = JSON.parse(await (capturedDownloadBlob as Blob).text()) as {
      logs: Array<{ id: string }>;
    };
    assert.deepEqual(
      exportedJson.logs.map((l) => l.id),
      ['exp-1']
    );
  } finally {
    (globalThis as Record<string, unknown>).document = origDocument;
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
    mock.restore();
  }
});

test('PGRST202 schema error message references the active provider (Arianet vs Supabase)', async () => {
  const mock = mockFetchSequence(() => ({
    status: 404,
    body: {
      code: 'PGRST202',
      message: 'Could not find the function public.lb_get_workspace in the schema cache',
    },
  }));

  try {
    setActiveCloudProvider('arianet');
    sessionStorageMock.setItem('logbook_static_session_token_arianet', 'lbs_aria');
    await assert.rejects(
      () => fetchWorkspace(EMPTY_QUERY),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal((err as { code?: string }).code, 'SCHEMA_MISSING');
        assert.match(err.message, /Arianet/);
        assert.doesNotMatch(err.message, /Supabase/);
        return true;
      }
    );

    setActiveCloudProvider('supabase');
    sessionStorageMock.setItem('logbook_static_session_token_supabase', 'lbs_supa');
    await assert.rejects(
      () => fetchWorkspace(EMPTY_QUERY),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal((err as { code?: string }).code, 'SCHEMA_MISSING');
        assert.match(err.message, /Supabase/);
        assert.doesNotMatch(err.message, /Arianet/);
        return true;
      }
    );
  } finally {
    mock.restore();
  }
});

test('importLogs pre-creates missing tags with exported colors before calling lb_import_logs', async () => {
  setActiveCloudProvider('arianet');
  sessionStorageMock.setItem('logbook_static_session_token_arianet', 'lbs_aria_imp');

  const mock = mockFetchSequence((call) => {
    if (call.url.endsWith('/rest/v1/rpc/lb_create_or_get_tag')) {
      return { body: { id: 't-new', name: call.body.p_name, color: call.body.p_color } };
    }
    if (call.url.endsWith('/rest/v1/rpc/lb_import_logs')) {
      return { body: { imported: 1, skipped: 0, failed: 0, errors: [] } };
    }
    return { status: 404, body: { message: `Unexpected ${call.url}` } };
  });

  try {
    const exportedJson = JSON.stringify({
      version: 1,
      tags: [
        { name: 'existing-tag', color: '#ef4444' },
        { name: 'custom-tag', color: '#ec4899' },
      ],
      logs: [
        {
          message: 'Imported with colored tags',
          category_name: 'General',
          tags: ['existing-tag', 'custom-tag', 'plain-tag'],
          pinned: false,
        },
      ],
    });

    await importLogs('json', { content: exportedJson }, [
      { id: 't-1', name: 'existing-tag', color: '#10b981' },
    ]);

    assert.equal(mock.calls.length, 2);
    assert.ok(mock.calls[0].url.endsWith('/rest/v1/rpc/lb_create_or_get_tag'));
    assert.deepEqual(mock.calls[0].body, {
      p_token: 'lbs_aria_imp',
      p_name: 'custom-tag',
      p_color: '#ec4899',
    });

    assert.ok(mock.calls[1].url.endsWith('/rest/v1/rpc/lb_import_logs'));
    const records = mock.calls[1].body.p_records as Array<{ tags: string[] }>;
    assert.deepEqual(records[0].tags, ['existing-tag', 'custom-tag', 'plain-tag']);
  } finally {
    mock.restore();
  }
});

test('stripVerboseSupabaseMetadata removes URL, Headers, Code, Hint, and Details lines', () => {
  const verbose = [
    'Invalid session token.',
    'URL: https://proj.supabase.co/rest/v1/rpc/lb_me',
    'Headers: {"apikey":"redacted"}',
    'Code: PGRST301',
    'Hint: Refresh your session',
    'Details: JWT expired',
  ].join('\n');
  assert.equal(stripVerboseSupabaseMetadata(verbose), 'Invalid session token.');
  assert.equal(
    stripVerboseSupabaseMetadata('UNAUTHORIZED: Session expired. URL: https://x.example.com'),
    'UNAUTHORIZED: Session expired.'
  );
});

test('loginWithGoogle in static mode calls public-auth google_login and stores isolated token', async () => {
  setActiveCloudProvider('arianet');
  const mock = mockFetchSequence((call) => {
    if (call.url.endsWith('/functions/v1/public-auth')) {
      assert.equal(call.body.action, 'google_login');
      assert.equal(call.body.id_token, 'id-token-abc');
      return {
        body: {
          token: 'lbs_google_static_token',
          user: { id: 'u-google-1', username: 'google.user', must_change_password: false },
        },
      };
    }
    return { status: 404, body: { message: `Unexpected ${call.url}` } };
  });

  try {
    const res = await loginWithGoogle({ idToken: 'id-token-abc' }, 'arianet');
    assert.equal(res.user.username, 'google.user');
    assert.equal(res.user.provider, 'arianet');
    assert.equal(getStoredStaticSessionTokenForTest('arianet'), 'lbs_google_static_token');
    assert.equal(getStoredStaticSessionTokenForTest('supabase'), null);
  } finally {
    mock.restore();
  }
});

test('stale UNAUTHORIZED response does not wipe a newer Google session or fire unauthorizedHandler', async () => {
  setActiveCloudProvider('supabase');
  sessionStorageMock.setItem('logbook_static_session_token_supabase', 'lbs_old_token');

  let unauthorizedCalls = 0;
  let lastReason: string | undefined;
  setUnauthorizedHandler((reason) => {
    unauthorizedCalls += 1;
    lastReason = reason;
  });

  const origFetch = globalThis.fetch;
  let rejectOldRequest!: () => void;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/rest/v1/rpc/lb_me')) {
      await new Promise<void>((resolve) => {
        rejectOldRequest = resolve;
      });
      return new Response(JSON.stringify({ message: 'UNAUTHORIZED: Old token expired\nURL: https://secret' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/functions/v1/public-auth')) {
      const parsed = init?.body ? JSON.parse(String(init.body)) : {};
      assert.equal(parsed.action, 'google_login');
      return new Response(
        JSON.stringify({
          token: 'lbs_new_google_token',
          user: { id: 'u-g2', username: 'fresh.google', must_change_password: false },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.endsWith('/rest/v1/rpc/lb_list_api_tokens')) {
      return new Response(JSON.stringify({ message: 'UNAUTHORIZED: Revoked token\nHint: sign in' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  try {
    // Start slow restoreSession with old token
    const slowRestore = restoreSession('supabase');
    // User signs in with Google while old lb_me is still in flight
    await loginWithGoogle({ idToken: 'fresh-google-token' }, 'supabase');
    assert.equal(getStoredStaticSessionTokenForTest('supabase'), 'lbs_new_google_token');

    // Now the stale lb_me finishes with 401 UNAUTHORIZED
    rejectOldRequest();
    const restored = await slowRestore;
    assert.equal(restored, null);
    assert.equal(getStoredStaticSessionTokenForTest('supabase'), 'lbs_new_google_token');
    assert.equal(unauthorizedCalls, 0);

    // An active request using the CURRENT token failing 401 SHOULD clear token and report clean reason
    await assert.rejects(() => listApiTokens());
    assert.equal(getStoredStaticSessionTokenForTest('supabase'), null);
    assert.equal(unauthorizedCalls, 1);
    assert.match(lastReason || '', /Session rejected by Supabase \(lb_list_api_tokens\): Revoked token/);
    assert.doesNotMatch(lastReason || '', /Hint:/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Static mode supports password reset flow, setPassword token rotation, and changeUsername', async () => {
  resetApiClientForTests({
    provider: 'supabase',
    config: {
      bffEnabled: false,
      supabaseUrl: 'https://proj.supabase.co',
      supabasePublishableKey: 'sb_publishable_test',
      supabaseConfigured: true,
      providers: {
        supabase: {
          url: 'https://proj.supabase.co',
          anonKey: 'sb_publishable_test',
          configured: true,
        },
        arianet: { url: '', anonKey: '', configured: false },
      },
      turnstileSiteKey: '0xtest',
    },
  });

  const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    seen.push({ url, body });

    if (url.endsWith('/functions/v1/public-auth')) {
      return new Response(
        JSON.stringify({ ok: true, message: 'If an account exists for that email, a password reset code has been sent.' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.endsWith('/rest/v1/rpc/lb_reset_password')) {
      return new Response(JSON.stringify({ ok: true, code: 'PASSWORD_RESET', message: 'Reset ok.' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/rest/v1/rpc/lb_login')) {
      return new Response(
        JSON.stringify({
          token: 'lbs_initial',
          user: { id: 'u1', username: 'g_user', email: 'g@example.com', must_change_password: false, has_password: false },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.endsWith('/rest/v1/rpc/lb_set_password')) {
      return new Response(
        JSON.stringify({
          ok: true,
          token: 'lbs_after_set',
          user: { id: 'u1', username: 'g_user', email: 'g@example.com', must_change_password: false, has_password: true },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.endsWith('/rest/v1/rpc/lb_change_username')) {
      return new Response(
        JSON.stringify({
          ok: true,
          user: { id: 'u1', username: 'amir.new', email: 'g@example.com', must_change_password: false, has_password: true },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  try {
    const reqRes = await requestPasswordReset({ email: '  G@Example.com ', turnstileToken: 'tok_123' });
    assert.equal(reqRes.ok, true);
    const edgeCall = seen.find((c) => c.url.endsWith('/functions/v1/public-auth'));
    assert.equal(edgeCall?.body.action, 'request_password_reset');
    assert.equal(edgeCall?.body.email, 'g@example.com');

    const resetRes = await resetPassword({ email: 'g@example.com', code: '654321', newPassword: 'new-password-123' });
    assert.equal(resetRes.ok, true);

    const loginRes = await login({ username: 'g_user', password: 'ignored-in-mock' });
    assert.equal(loginRes.user.has_password, false);
    assert.equal(loginRes.user.email, 'g@example.com');

    const setPwRes = await setPassword('new-password-123');
    assert.equal(setPwRes.user?.has_password, true);
    assert.equal(getStoredStaticSessionTokenForTest('supabase'), 'lbs_after_set');

    const renameRes = await changeUsername('  Amir.New ');
    assert.equal(renameRes.user?.username, 'amir.new');
    const renameCall = seen.find((c) => c.url.endsWith('/rest/v1/rpc/lb_change_username'));
    assert.equal(renameCall?.body.p_new_username, 'amir.new');
  } finally {
    globalThis.fetch = origFetch;
  }
});

