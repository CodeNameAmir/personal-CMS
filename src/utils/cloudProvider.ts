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

/**
 * Determines whether a request URL must be strictly Network-Only (never cached by a Service Worker).
 * Matches `/api/*`, Supabase (`*.supabase.co`, `*.supabase.in`), Arianet (`*.baas.arianet.app`),
 * Cloudflare Turnstile (`challenges.cloudflare.com`), and any PostgREST/Edge Function path.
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
    host.endsWith('.supabase.co') ||
    host.endsWith('.supabase.in') ||
    host === 'baas.arianet.app' ||
    host.endsWith('.baas.arianet.app')
  ) {
    return true;
  }

  return false;
}
