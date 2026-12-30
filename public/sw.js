/* Logbook Service Worker
 * Strict Network-Only rules for all dynamic/auth/API/BaaS/Turnstile requests:
 *   - Non-GET requests
 *   - /api and /api/*
 *   - /rest/v1/*, /functions/v1/*, /auth/v1/*
 *   - *.supabase.co, *.supabase.in
 *   - baas.arianet.app, *.baas.arianet.app
 *   - challenges.cloudflare.com
 *   - accounts.google.com, oauth2.googleapis.com
 * Safe same-origin static assets use Stale-While-Revalidate.
 * HTML navigation uses Network-First with cached app-shell fallback.
 */

const CACHE_NAME = 'logbook-static-v1';

const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/assets/aistudio/logo_7d3f232b.png',
];

function isNetworkOnlyRequest(request) {
  if (!request || request.method !== 'GET') {
    return true;
  }

  let parsed;
  try {
    parsed = new URL(request.url, self.location.origin);
  } catch {
    return true;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return true;
  }

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname.toLowerCase();

  // Express BFF API routes
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    return true;
  }

  // PostgREST RPC, Edge Function, and Auth endpoints (any origin)
  if (
    pathname.startsWith('/rest/v1/') ||
    pathname.startsWith('/functions/v1/') ||
    pathname.startsWith('/auth/v1/')
  ) {
    return true;
  }

  // Cloud BaaS, Cloudflare Turnstile, and Google Identity Services origins
  if (
    host === 'challenges.cloudflare.com' ||
    host === 'accounts.google.com' ||
    host === 'oauth2.googleapis.com' ||
    host.endsWith('.supabase.co') ||
    host.endsWith('.supabase.in') ||
    host === 'baas.arianet.app' ||
    host.endsWith('.baas.arianet.app')
  ) {
    return true;
  }

  // Never cache other cross-origin requests (e.g., third-party APIs)
  if (parsed.origin !== self.location.origin) {
    return true;
  }

  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS).catch(() => undefined))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Strictly Network-Only: do not intercept, read from cache, or write to cache.
  if (isNetworkOnlyRequest(request)) {
    return;
  }

  // HTML navigation: Network-First, fallback to cached app shell when offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => caches.match('/index.html').then((cached) => cached || caches.match('/')))
    );
    return;
  }

  // Safe same-origin static assets: Stale-While-Revalidate.
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
