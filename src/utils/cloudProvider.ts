import type { AppConfig, CloudProfileConfig, CloudProviderId } from '../types/logbook';

export const DEFAULT_CLOUD_PROVIDER: CloudProviderId = 'supabase';
export const CLOUD_PROVIDER_IDS: readonly CloudProviderId[] = ['supabase', 'arianet'] as const;

export const CLOUD_PROVIDER_STORAGE_KEY = 'logbook_cloud_provider';
export const LEGACY_STATIC_SESSION_STORAGE_KEY = 'logbook_static_session_token';

export const STATIC_SESSION_STORAGE_KEYS: Record<CloudProviderId, string> = {
  supabase: 'logbook_static_session_token_supabase',
  arianet: 'logbook_static_session_token_arianet',
};

export function normalizeCloudProvider(value: unknown): CloudProviderId {
  return value === 'arianet' ? 'arianet' : 'supabase';
}

export function getStaticSessionStorageKey(provider: CloudProviderId): string {
  return STATIC_SESSION_STORAGE_KEYS[normalizeCloudProvider(provider)];
}

export function getProviderDisplayName(provider: CloudProviderId): string {
  return normalizeCloudProvider(provider) === 'arianet' ? 'Arianet' : 'Supabase';
}

export function getProviderStorageLabelKey(
  provider: CloudProviderId
): 'supabasePostgresLabel' | 'arianetPostgresLabel' {
  return normalizeCloudProvider(provider) === 'arianet'
    ? 'arianetPostgresLabel'
    : 'supabasePostgresLabel';
}

export function getProviderSchemaHintKeys(provider: CloudProviderId): {
  title: 'supabaseSqlHintTitle' | 'arianetSqlHintTitle';
  desc: 'supabaseSqlHintDesc' | 'arianetSqlHintDesc';
} {
  return normalizeCloudProvider(provider) === 'arianet'
    ? { title: 'arianetSqlHintTitle', desc: 'arianetSqlHintDesc' }
    : { title: 'supabaseSqlHintTitle', desc: 'supabaseSqlHintDesc' };
}

export function getProviderProfile(config: AppConfig, provider: CloudProviderId): CloudProfileConfig {
  const normalized = normalizeCloudProvider(provider);
  return config.providers[normalized];
}

export function buildRpcEndpoint(baseUrl: string, fn: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/rest/v1/rpc/${encodeURIComponent(fn)}`;
}

export function buildPublicAuthEndpoint(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/functions/v1/public-auth`;
}

export function getMissingConfigMessage(provider: CloudProviderId): string {
  if (normalizeCloudProvider(provider) === 'arianet') {
    return 'Arianet environment variables (VITE_ARIANET_URL and VITE_ARIANET_ANON_KEY) are not configured yet.';
  }
  return 'Supabase environment variables (VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY) are not configured yet.';
}

const IPV4_HOST_REGEX = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * Detects plain-HTTP non-loopback IPv4 origins (e.g. `http://192.168.x.x:3000`, `http://10.x.x.x:8080`)
 * where Google Identity Services blocks Sign-In with `Error 400: origin_mismatch`.
 */
export function isUnsupportedGoogleHttpOrigin(rawOrigin?: string): boolean {
  let target = rawOrigin;
  if (!target && typeof window !== 'undefined' && window.location) {
    target = window.location.origin;
  }
  if (!target) return false;

  let parsed: URL;
  try {
    parsed = new URL(target);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host === '::1' || host === '[::1]') {
    return false;
  }
  const ipv4Match = host.match(IPV4_HOST_REGEX);
  if (!ipv4Match) return false;
  const octets = ipv4Match.slice(1).map((n) => Number(n));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  // 127.0.0.0/8 is loopback and allowed by Google OAuth
  if (octets[0] === 127) return false;
  return true;
}

/**
 * Determines whether a request URL must be strictly Network-Only (never cached by a Service Worker).
 * Matches `/api/*`, Supabase (`*.supabase.co`, `*.supabase.in`), Arianet (`*.baas.arianet.app`),
 * Cloudflare Turnstile (`challenges.cloudflare.com`), Google Identity Services (`accounts.google.com`,
 * `oauth2.googleapis.com`), and any PostgREST/Edge Function path.
 */
export function isNetworkOnlyUrl(rawUrl: string, origin = ''): boolean {
  let parsed: URL;
  try {
    parsed = origin ? new URL(rawUrl, origin) : new URL(rawUrl);
  } catch {
    return true;
  }

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname.toLowerCase();

  if (pathname === '/api' || pathname.startsWith('/api/')) {
    return true;
  }

  if (
    pathname.startsWith('/rest/v1/') ||
    pathname.startsWith('/functions/v1/') ||
    pathname.startsWith('/auth/v1/')
  ) {
    return true;
  }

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

  return false;
}
