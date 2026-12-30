import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {
  buildPublicAuthEndpoint,
  buildRpcEndpoint,
  DEFAULT_CLOUD_PROVIDER,
  getMissingConfigMessage,
  getProviderDisplayName,
  getProviderStorageLabelKey,
  getStaticSessionStorageKey,
  isNetworkOnlyUrl,
  isUnsupportedGoogleHttpOrigin,
  normalizeCloudProvider,
  STATIC_SESSION_STORAGE_KEYS,
} from './cloudProvider';

test('normalizeCloudProvider defaults safely to supabase', () => {
  assert.equal(DEFAULT_CLOUD_PROVIDER, 'supabase');
  assert.equal(normalizeCloudProvider('arianet'), 'arianet');
  assert.equal(normalizeCloudProvider('supabase'), 'supabase');
  assert.equal(normalizeCloudProvider('other'), 'supabase');
  assert.equal(normalizeCloudProvider(undefined), 'supabase');
  assert.equal(normalizeCloudProvider(null), 'supabase');
});

test('per-provider session storage keys and metadata are strictly distinct', () => {
  assert.notEqual(STATIC_SESSION_STORAGE_KEYS.supabase, STATIC_SESSION_STORAGE_KEYS.arianet);
  assert.equal(getStaticSessionStorageKey('supabase'), 'logbook_static_session_token_supabase');
  assert.equal(getStaticSessionStorageKey('arianet'), 'logbook_static_session_token_arianet');
  assert.equal(getProviderDisplayName('supabase'), 'Supabase');
  assert.equal(getProviderDisplayName('arianet'), 'Arianet');
  assert.equal(getProviderStorageLabelKey('supabase'), 'supabasePostgresLabel');
  assert.equal(getProviderStorageLabelKey('arianet'), 'arianetPostgresLabel');
  assert.match(getMissingConfigMessage('arianet'), /VITE_ARIANET_URL/);
  assert.match(getMissingConfigMessage('arianet'), /VITE_ARIANET_ANON_KEY/);
  assert.match(getMissingConfigMessage('supabase'), /VITE_SUPABASE_URL/);
});

test('endpoint builders normalize trailing slashes for both providers', () => {
  assert.equal(
    buildRpcEndpoint('https://proj.baas.arianet.app///', 'lb_login'),
    'https://proj.baas.arianet.app/rest/v1/rpc/lb_login'
  );
  assert.equal(
    buildPublicAuthEndpoint('https://proj.baas.arianet.app/'),
    'https://proj.baas.arianet.app/functions/v1/public-auth'
  );
  assert.equal(
    buildRpcEndpoint('https://proj.supabase.co/', 'lb_verify_email'),
    'https://proj.supabase.co/rest/v1/rpc/lb_verify_email'
  );
});

test('isNetworkOnlyUrl treats Arianet, Supabase, Turnstile, and API routes as strictly network-only', () => {
  const origin = 'https://logbook.example.com';

  assert.equal(isNetworkOnlyUrl('https://demo.baas.arianet.app/rest/v1/rpc/lb_login', origin), true);
  assert.equal(isNetworkOnlyUrl('https://demo.baas.arianet.app/functions/v1/public-auth', origin), true);
  assert.equal(isNetworkOnlyUrl('https://baas.arianet.app/health', origin), true);
  assert.equal(isNetworkOnlyUrl('https://demo.supabase.co/rest/v1/rpc/lb_login', origin), true);
  assert.equal(isNetworkOnlyUrl('https://demo.supabase.in/functions/v1/public-auth', origin), true);
  assert.equal(isNetworkOnlyUrl('https://challenges.cloudflare.com/turnstile/v0/api.js', origin), true);
  assert.equal(isNetworkOnlyUrl('https://accounts.google.com/gsi/client', origin), true);
  assert.equal(isNetworkOnlyUrl('https://oauth2.googleapis.com/tokeninfo', origin), true);
  assert.equal(isNetworkOnlyUrl('/api/workspace', origin), true);
  assert.equal(isNetworkOnlyUrl('/api', origin), true);
  assert.equal(isNetworkOnlyUrl('https://other.example.com/rest/v1/rpc/lb_login', origin), true);
  assert.equal(isNetworkOnlyUrl('https://other.example.com/functions/v1/public-auth', origin), true);
  assert.equal(isNetworkOnlyUrl('https://other.example.com/auth/v1/token', origin), true);

  assert.equal(isNetworkOnlyUrl('/assets/index-abc123.js', origin), false);
  assert.equal(isNetworkOnlyUrl('/manifest.webmanifest', origin), false);
  assert.equal(isNetworkOnlyUrl('/', origin), false);
});

test('isUnsupportedGoogleHttpOrigin flags plain-HTTP non-loopback IPv4 origins only', () => {
  assert.equal(isUnsupportedGoogleHttpOrigin('http://192.168.1.5:3000'), true);
  assert.equal(isUnsupportedGoogleHttpOrigin('http://10.0.0.2:8080'), true);
  assert.equal(isUnsupportedGoogleHttpOrigin('http://172.16.0.4:3000'), true);
  assert.equal(isUnsupportedGoogleHttpOrigin('http://localhost:3000'), false);
  assert.equal(isUnsupportedGoogleHttpOrigin('http://127.0.0.1:3000'), false);
  assert.equal(isUnsupportedGoogleHttpOrigin('https://192.168.1.5:3000'), false);
  assert.equal(isUnsupportedGoogleHttpOrigin('https://log.example.com'), false);
});

test('public/sw.js never intercepts or caches Arianet, Supabase, /api/*, Turnstile, or non-GET requests', async () => {
  const swPath = path.resolve(process.cwd(), 'public/sw.js');
  const swSource = fs.readFileSync(swPath, 'utf8');

  const listeners = new Map<string, (event: unknown) => void>();
  let cacheMatchCalls = 0;
  let cachePutCalls = 0;

  const mockCache = {
    addAll: async () => undefined,
    put: async () => {
      cachePutCalls += 1;
    },
  };

  const sandbox = {
    URL,
    Promise,
    console,
    self: {
      location: { origin: 'https://logbook.example.com' },
      addEventListener: (type: string, handler: (event: unknown) => void) => {
        listeners.set(type, handler);
      },
      skipWaiting: async () => undefined,
      clients: { claim: async () => undefined },
    },
    caches: {
      open: async () => mockCache,
      keys: async () => [],
      delete: async () => true,
      match: async () => {
        cacheMatchCalls += 1;
        return undefined;
      },
    },
    fetch: async () => ({
      ok: true,
      type: 'basic',
      clone() {
        return this;
      },
    }),
  };

  vm.createContext(sandbox);
  vm.runInContext(swSource, sandbox, { filename: 'public/sw.js' });

  const fetchListener = listeners.get('fetch');
  assert.ok(fetchListener, 'Service Worker must register a fetch listener');

  const networkOnlyRequests = [
    { url: 'https://demo.baas.arianet.app/rest/v1/rpc/lb_login', method: 'GET', mode: 'cors' },
    { url: 'https://demo.baas.arianet.app/rest/v1/rpc/lb_get_workspace', method: 'POST', mode: 'cors' },
    { url: 'https://demo.baas.arianet.app/functions/v1/public-auth', method: 'POST', mode: 'cors' },
    { url: 'https://demo.supabase.co/rest/v1/rpc/lb_login', method: 'GET', mode: 'cors' },
    { url: 'https://demo.supabase.in/functions/v1/public-auth', method: 'GET', mode: 'cors' },
    { url: 'https://challenges.cloudflare.com/turnstile/v0/api.js', method: 'GET', mode: 'no-cors' },
    { url: 'https://logbook.example.com/api/workspace', method: 'GET', mode: 'cors' },
    { url: 'https://logbook.example.com/api/auth/login', method: 'POST', mode: 'cors' },
    { url: 'https://logbook.example.com/assets/app.js', method: 'POST', mode: 'same-origin' },
  ];

  for (const request of networkOnlyRequests) {
    let responded = false;
    fetchListener({
      request,
      respondWith: () => {
        responded = true;
      },
    });
    assert.equal(responded, false, `Expected SW to bypass ${request.method} ${request.url}`);
  }

  assert.equal(cacheMatchCalls, 0);
  assert.equal(cachePutCalls, 0);

  // Confirm safe same-origin static assets are handled and cached
  let staticPromise: Promise<unknown> | null = null;
  fetchListener({
    request: { url: 'https://logbook.example.com/assets/app.js', method: 'GET', mode: 'same-origin' },
    respondWith: (promise: Promise<unknown>) => {
      staticPromise = promise;
    },
  });
  assert.ok(staticPromise, 'Expected SW to handle same-origin static asset GET');
  await staticPromise;
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(cacheMatchCalls, 1);
  assert.equal(cachePutCalls, 1);
});
