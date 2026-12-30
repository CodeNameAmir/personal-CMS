import type {
  ApiTokenRecord,
  AppConfig,
  Category,
  CloudProviderId,
  CreatedApiToken,
  ImportResult,
  LogEntry,
  LogFilters,
  LogStats,
  Tag,
  UserSession,
  WorkspaceQuery,
} from '../types/logbook';
import {
  buildPublicAuthEndpoint,
  buildRpcEndpoint,
  CLOUD_PROVIDER_STORAGE_KEY,
  DEFAULT_CLOUD_PROVIDER,
  getMissingConfigMessage,
  getProviderDisplayName,
  getProviderProfile,
  getStaticSessionStorageKey,
  LEGACY_STATIC_SESSION_STORAGE_KEY,
  normalizeCloudProvider,
} from '../utils/cloudProvider';
import {
  filterAndSortLogs,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_RECORDS,
  normalizeTagName,
  parseImportCSV,
  parseImportJSON,
  serializeLogsToCSV,
  serializeLogsToJSON,
  serializeSelectedLogsToJSON,
} from '../utils/logFormatters';

// Clean up any legacy localStorage session artifacts from earlier builds
try {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem('logbook_session_token');
    window.localStorage.removeItem('logbook_session_user');
  }
} catch {
  // ignore storage errors
}

// One-time migration: move any pre-split shared static session token strictly into the
// Supabase slot and delete the legacy key so it can never be sent to Arianet.
function migrateLegacyStaticSessionToken(): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    const legacy = window.sessionStorage.getItem(LEGACY_STATIC_SESSION_STORAGE_KEY);
    if (legacy && legacy.trim()) {
      const supabaseKey = getStaticSessionStorageKey('supabase');
      if (!window.sessionStorage.getItem(supabaseKey)) {
        window.sessionStorage.setItem(supabaseKey, legacy);
      }
      window.sessionStorage.removeItem(LEGACY_STATIC_SESSION_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

migrateLegacyStaticSessionToken();

function readStoredProvider(): CloudProviderId {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return normalizeCloudProvider(window.localStorage.getItem(CLOUD_PROVIDER_STORAGE_KEY));
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_CLOUD_PROVIDER;
}

let activeCloudProvider: CloudProviderId = readStoredProvider();

// Used ONLY when running on static hosting without the Express BFF (never persisted to localStorage).
// Strictly isolated per provider so a Supabase token is never sent to Arianet or vice versa.
function readStoredStaticToken(provider: CloudProviderId): string | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const key = getStaticSessionStorageKey(provider);
      const val = window.sessionStorage.getItem(key);
      return val && val.trim() ? val : null;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

const inMemoryStaticTokens: Record<CloudProviderId, string | null> = {
  supabase: readStoredStaticToken('supabase'),
  arianet: readStoredStaticToken('arianet'),
};

const sessionEpoch: Record<CloudProviderId, number> = {
  supabase: 0,
  arianet: 0,
};

function bumpSessionEpoch(provider: CloudProviderId): number {
  const normalized = normalizeCloudProvider(provider);
  sessionEpoch[normalized] += 1;
  return sessionEpoch[normalized];
}

function setStaticToken(
  token: string | null,
  provider: CloudProviderId = activeCloudProvider,
  options: { bumpEpoch?: boolean } = { bumpEpoch: true }
): void {
  const normalized = normalizeCloudProvider(provider);
  const previous = inMemoryStaticTokens[normalized];
  inMemoryStaticTokens[normalized] = token;
  if (options.bumpEpoch !== false && previous !== token) {
    bumpSessionEpoch(normalized);
  }
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const key = getStaticSessionStorageKey(normalized);
      if (token) {
        window.sessionStorage.setItem(key, token);
      } else {
        window.sessionStorage.removeItem(key);
      }
    }
  } catch {
    // ignore storage errors
  }
}

function getStaticToken(provider: CloudProviderId = activeCloudProvider): string | null {
  const normalized = normalizeCloudProvider(provider);
  if (!inMemoryStaticTokens[normalized]) {
    inMemoryStaticTokens[normalized] = readStoredStaticToken(normalized);
  }
  return inMemoryStaticTokens[normalized];
}

let unauthorizedHandler: ((reason?: string) => void) | null = null;
let passwordChangeRequiredHandler: (() => void) | null = null;

let cachedConfig: AppConfig | null = null;

let authBroadcastInstance: BroadcastChannel | null = null;

function getAuthBroadcast(): BroadcastChannel | null {
  if (authBroadcastInstance) return authBroadcastInstance;
  if (
    typeof window !== 'undefined' &&
    typeof (window as Window & { BroadcastChannel?: typeof BroadcastChannel }).BroadcastChannel ===
      'function'
  ) {
    authBroadcastInstance = new window.BroadcastChannel('logbook_auth_events');
    return authBroadcastInstance;
  }
  return null;
}

// Transient in-memory holder for the signup password ONLY (never persisted to storage, cookies, or URLs).
// Bound to the provider used during signup and cleared immediately on provider switch, auto-login finish,
// failure, ALREADY_VERIFIED, email edit, view switches, logout, or unmount.
let pendingSignupCredentials: {
  provider: CloudProviderId;
  email: string;
  password: string;
} | null = null;

export function setPendingSignupCredentials(
  email: string,
  password: string,
  provider: CloudProviderId = activeCloudProvider
): void {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || !password) {
    pendingSignupCredentials = null;
    return;
  }
  pendingSignupCredentials = {
    provider: normalizeCloudProvider(provider),
    email: normalizedEmail,
    password,
  };
}

export function getPendingSignupPasswordForEmail(
  email: string,
  provider: CloudProviderId = activeCloudProvider
): string | null {
  if (!pendingSignupCredentials) return null;
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedProvider = normalizeCloudProvider(provider);
  if (
    !normalizedEmail ||
    pendingSignupCredentials.provider !== normalizedProvider ||
    pendingSignupCredentials.email !== normalizedEmail
  ) {
    return null;
  }
  return pendingSignupCredentials.password;
}

export function hasPendingSignupCredentials(): boolean {
  return pendingSignupCredentials !== null;
}

export function clearPendingSignupCredentials(): void {
  pendingSignupCredentials = null;
}

export function getActiveCloudProvider(): CloudProviderId {
  return activeCloudProvider;
}

export function setActiveCloudProvider(nextProvider: CloudProviderId): CloudProviderId {
  const normalized = normalizeCloudProvider(nextProvider);
  // Always wipe transient in-memory credentials on provider switch
  clearPendingSignupCredentials();
  activeCloudProvider = normalized;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(CLOUD_PROVIDER_STORAGE_KEY, normalized);
    }
  } catch {
    // ignore storage errors
  }
  return normalized;
}

export function getStoredStaticSessionTokenForTest(provider: CloudProviderId): string | null {
  return getStaticToken(provider);
}

export function resetApiClientForTests(options: { config?: AppConfig | null; provider?: CloudProviderId } = {}): void {
  clearPendingSignupCredentials();
  cachedConfig = options.config ?? null;
  inMemoryStaticTokens.supabase = null;
  inMemoryStaticTokens.arianet = null;
  sessionEpoch.supabase = 0;
  sessionEpoch.arianet = 0;
  unauthorizedHandler = null;
  passwordChangeRequiredHandler = null;
  activeCloudProvider = normalizeCloudProvider(options.provider ?? DEFAULT_CLOUD_PROVIDER);
}

export function subscribeAuthEvents(onSignedOut: (provider: CloudProviderId) => void): () => void {
  const channel = getAuthBroadcast();
  if (!channel) return () => {};
  const listener = (ev: MessageEvent) => {
    const data = ev.data;
    if (data === 'logout') {
      clearPendingSignupCredentials();
      setStaticToken(null, activeCloudProvider);
      onSignedOut(activeCloudProvider);
      return;
    }
    if (data && typeof data === 'object' && (data as { type?: string }).type === 'logout') {
      const targetProvider = normalizeCloudProvider((data as { provider?: unknown }).provider);
      setStaticToken(null, targetProvider);
      if (targetProvider === activeCloudProvider) {
        clearPendingSignupCredentials();
        onSignedOut(targetProvider);
      }
    }
  };
  channel.addEventListener('message', listener);
  return () => channel.removeEventListener('message', listener);
}

export function setUnauthorizedHandler(handler: ((reason?: string) => void) | null): void {
  unauthorizedHandler = handler;
}

export function setPasswordChangeRequiredHandler(handler: (() => void) | null): void {
  passwordChangeRequiredHandler = handler;
}

function normalizeUserSession(
  raw: {
    id: string;
    username: string;
    email?: string | null;
    must_change_password?: boolean;
    has_password?: boolean;
    provider?: CloudProviderId;
  },
  provider: CloudProviderId = activeCloudProvider
): UserSession {
  return {
    id: raw.id,
    username: raw.username,
    ...(raw.email !== undefined ? { email: raw.email } : {}),
    must_change_password: Boolean(raw.must_change_password),
    ...(typeof raw.has_password === 'boolean' ? { has_password: raw.has_password } : {}),
    provider: normalizeCloudProvider(raw.provider ?? provider),
  };
}

export class ApiError extends Error {
  code?: string;
  status: number;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const DEFAULT_TURNSTILE_SITE_KEY = '0x4AAAAAAG0QV4EkASUoHG5K';

function buildAppConfigFromValues(values: {
  bffEnabled: boolean;
  supabaseUrl: string;
  supabaseAnonKey: string;
  arianetUrl: string;
  arianetAnonKey: string;
  turnstileSiteKey: string;
  googleWebClientId?: string;
}): AppConfig {
  const supabaseUrl = values.supabaseUrl.trim();
  const supabaseAnonKey = values.supabaseAnonKey.trim();
  const arianetUrl = values.arianetUrl.trim();
  const arianetAnonKey = values.arianetAnonKey.trim();
  const supabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);
  const arianetConfigured = Boolean(arianetUrl && arianetAnonKey);

  return {
    bffEnabled: values.bffEnabled,
    supabaseUrl,
    supabasePublishableKey: supabaseAnonKey,
    supabaseConfigured,
    providers: {
      supabase: {
        url: supabaseUrl,
        anonKey: supabaseAnonKey,
        configured: supabaseConfigured,
      },
      arianet: {
        url: arianetUrl,
        anonKey: arianetAnonKey,
        configured: arianetConfigured,
      },
    },
    turnstileSiteKey: (values.turnstileSiteKey || DEFAULT_TURNSTILE_SITE_KEY).trim(),
    googleWebClientId: (values.googleWebClientId || '').trim(),
  };
}

function getBuildTimeConfig(): AppConfig {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env || {};
  return buildAppConfigFromValues({
    bffEnabled: false,
    supabaseUrl: env.VITE_SUPABASE_URL || '',
    supabaseAnonKey: env.VITE_SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_ANON_KEY || '',
    arianetUrl: env.VITE_ARIANET_URL || '',
    arianetAnonKey: env.VITE_ARIANET_ANON_KEY || '',
    turnstileSiteKey: env.VITE_TURNSTILE_SITE_KEY || DEFAULT_TURNSTILE_SITE_KEY,
    googleWebClientId: env.VITE_GOOGLE_WEB_CLIENT_ID || '',
  });
}

export async function fetchConfig(): Promise<AppConfig> {
  if (cachedConfig) return cachedConfig;

  try {
    const res = await fetch('/api/config', { credentials: 'include' });
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/json')) {
      const data = (await res.json()) as Partial<AppConfig> & {
        providers?: Partial<Record<CloudProviderId, { url?: string; anonKey?: string; configured?: boolean }>>;
      };
      const buildCfg = getBuildTimeConfig();
      const supabaseUrl = data.providers?.supabase?.url || data.supabaseUrl || buildCfg.providers.supabase.url;
      const supabaseAnonKey =
        data.providers?.supabase?.anonKey ||
        data.supabasePublishableKey ||
        buildCfg.providers.supabase.anonKey;
      const arianetUrl = data.providers?.arianet?.url || buildCfg.providers.arianet.url;
      const arianetAnonKey = data.providers?.arianet?.anonKey || buildCfg.providers.arianet.anonKey;

      cachedConfig = buildAppConfigFromValues({
        bffEnabled: data.bffEnabled !== false,
        supabaseUrl,
        supabaseAnonKey,
        arianetUrl,
        arianetAnonKey,
        turnstileSiteKey: data.turnstileSiteKey || buildCfg.turnstileSiteKey || DEFAULT_TURNSTILE_SITE_KEY,
        googleWebClientId: data.googleWebClientId || buildCfg.googleWebClientId || '',
      });
      return cachedConfig;
    }
  } catch {
    // Static hosts (GitHub Pages / ArvanCloud Object Storage) will not have /api/config
  }

  cachedConfig = getBuildTimeConfig();
  return cachedConfig;
}

export function getLoadedConfig(): AppConfig {
  return cachedConfig || getBuildTimeConfig();
}

export function isProviderConfigured(config: AppConfig, provider: CloudProviderId = activeCloudProvider): boolean {
  return getProviderProfile(config, provider).configured;
}

export async function fetchSupabaseSchema(): Promise<{ sql: string }> {
  const { SUPABASE_SETUP_SQL } = await import('./supabaseSchema');
  return { sql: SUPABASE_SETUP_SQL };
}

export function stripVerboseSupabaseMetadata(raw: string): string {
  return String(raw || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^(URL|Headers|Code|Hint|Details)\s*:/i.test(line))
    .join(' ')
    .replace(/\s+(URL|Headers|Code|Hint|Details)\s*:\s.*$/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

interface UnauthorizedGuardOptions {
  triggerUnauthorized?: boolean;
  provider?: CloudProviderId;
  failedToken?: string | null;
  expectedEpoch?: number;
  source?: string;
}

function handleSessionUnauthorizedIfNeeded(
  provider: CloudProviderId,
  detail: string,
  options: UnauthorizedGuardOptions = {}
): void {
  const normalized = normalizeCloudProvider(provider);
  const cleanDetail = stripVerboseSupabaseMetadata(detail) || 'Session expired or invalid.';

  // Stale-token guard: ignore late UNAUTHORIZED responses for a token that is no longer active
  if (options.failedToken !== undefined && options.failedToken !== getStaticToken(normalized)) {
    return;
  }

  // Monotonic epoch guard: ignore late UNAUTHORIZED responses from before a newer login/rotation
  if (options.expectedEpoch !== undefined && options.expectedEpoch !== sessionEpoch[normalized]) {
    return;
  }

  if (options.failedToken !== undefined) {
    setStaticToken(null, normalized);
  }

  if (options.triggerUnauthorized !== false && normalized === activeCloudProvider && unauthorizedHandler) {
    const providerName = getProviderDisplayName(normalized);
    const sourceLabel = options.source?.trim() || 'rpc';
    unauthorizedHandler(`Session rejected by ${providerName} (${sourceLabel}): ${cleanDetail}`);
  }
}

function mapRpcError(
  err: { message?: string; code?: string } | null,
  options: UnauthorizedGuardOptions = {}
): never {
  const provider = normalizeCloudProvider(options.provider ?? activeCloudProvider);
  const providerName = getProviderDisplayName(provider);
  const rawMsg = err?.message || `${providerName} request failed`;
  const msg = stripVerboseSupabaseMetadata(rawMsg) || `${providerName} request failed`;
  const code = err?.code || '';

  if (rawMsg.includes('RATE_LIMITED')) {
    const clean =
      stripVerboseSupabaseMetadata(
        rawMsg.replace(/^.*RATE_LIMITED:\s*/i, '').replace(/^.*RATE_LIMITED\s*/i, '')
      ) || 'Too many requests. Please try again later.';
    throw new ApiError(clean, 429, 'RATE_LIMITED');
  }

  if (rawMsg.includes('UNAUTHORIZED:')) {
    const clean =
      stripVerboseSupabaseMetadata(rawMsg.replace(/^.*UNAUTHORIZED:\s*/i, '')) ||
      'Session expired or invalid.';
    const failedToken =
      options.failedToken !== undefined ? options.failedToken : getStaticToken(provider);
    handleSessionUnauthorizedIfNeeded(provider, clean, {
      ...options,
      failedToken,
    });
    throw new ApiError(clean, 401, 'UNAUTHORIZED');
  }

  if (rawMsg.includes('PASSWORD_CHANGE_REQUIRED:')) {
    const clean =
      stripVerboseSupabaseMetadata(rawMsg.replace(/^.*PASSWORD_CHANGE_REQUIRED:\s*/i, '')) ||
      'Password change is required before accessing this resource.';
    if (provider === activeCloudProvider && passwordChangeRequiredHandler) {
      passwordChangeRequiredHandler();
    }
    throw new ApiError(clean, 403, 'PASSWORD_CHANGE_REQUIRED');
  }

  if (rawMsg.includes('EMAIL_NOT_VERIFIED')) {
    const clean =
      stripVerboseSupabaseMetadata(rawMsg.replace(/^.*EMAIL_NOT_VERIFIED:\s*/i, '')) ||
      'Please verify your email address before signing in.';
    throw new ApiError(clean, 403, 'EMAIL_NOT_VERIFIED');
  }

  if (rawMsg.includes('PUBLIC_SIGNUP_DISABLED:')) {
    const clean =
      stripVerboseSupabaseMetadata(rawMsg.replace(/^.*PUBLIC_SIGNUP_DISABLED:\s*/i, '')) ||
      'Public registration is disabled.';
    throw new ApiError(clean, 403, 'SIGNUP_DISABLED');
  }

  if (
    code === 'PGRST202' ||
    code === 'PGRST205' ||
    code === '42P01' ||
    code === '42883' ||
    rawMsg.includes('Could not find the function') ||
    rawMsg.includes('Could not find the table') ||
    rawMsg.includes('does not exist') ||
    (code === '23503' && (rawMsg.includes('_user_id_fkey') || rawMsg.includes('violates foreign key constraint')))
  ) {
    const detail =
      msg && msg !== `${providerName} request failed`
        ? ` (${code ? `${code}: ` : ''}${msg})`
        : '';
    throw new ApiError(
      `${providerName} database schema is not initialized yet. Run supabase/schema.sql in your ${providerName} SQL Editor.${detail}`,
      400,
      'SCHEMA_MISSING'
    );
  }

  throw new ApiError(msg, 400, code || undefined);
}

async function callStaticRpc<T>(
  fn: string,
  params: Record<string, unknown>,
  options: UnauthorizedGuardOptions = { triggerUnauthorized: true }
): Promise<T> {
  const provider = normalizeCloudProvider(options.provider ?? activeCloudProvider);
  const epochAtStart = options.expectedEpoch ?? sessionEpoch[provider];
  const tokenAtStart =
    options.failedToken !== undefined
      ? options.failedToken
      : typeof params.p_token === 'string'
        ? params.p_token
        : undefined;
  const source = options.source ?? fn;

  const cfg = await fetchConfig();
  const profile = getProviderProfile(cfg, provider);
  if (!profile.configured) {
    throw new ApiError(
      getMissingConfigMessage(provider),
      503,
      provider === 'arianet' ? 'ARIANET_NOT_CONFIGURED' : 'SUPABASE_NOT_CONFIGURED'
    );
  }

  const endpoint = buildRpcEndpoint(profile.url, fn);
  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        apikey: profile.anonKey,
        Authorization: `Bearer ${profile.anonKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(params),
    });
  } catch {
    throw new ApiError(
      `Unable to reach ${getProviderDisplayName(provider)}. Please check your connection and try again.`,
      502,
      'NETWORK_ERROR'
    );
  }

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const errObj =
      data && typeof data === 'object'
        ? (data as { message?: string; error?: string; code?: string })
        : null;
    mapRpcError(
      {
        message: errObj?.message || errObj?.error || res.statusText,
        code: errObj?.code,
      },
      {
        ...options,
        provider,
        expectedEpoch: epochAtStart,
        failedToken: tokenAtStart,
        source,
      }
    );
  }

  return data as T;
}

async function callBff<T>(
  path: string,
  init: RequestInit = {},
  options: UnauthorizedGuardOptions = { triggerUnauthorized: true }
): Promise<T> {
  const provider = normalizeCloudProvider(options.provider ?? activeCloudProvider);
  const epochAtStart = options.expectedEpoch ?? sessionEpoch[provider];
  const source = options.source ?? path.split('?')[0];
  const headers = new Headers(init.headers);
  headers.set('X-Cloud-Provider', provider);
  if (init.method && init.method.toUpperCase() !== 'GET' && init.method.toUpperCase() !== 'HEAD') {
    headers.set('X-Requested-With', 'XMLHttpRequest');
  }
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...init,
    credentials: 'include',
    headers,
  });

  const data = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;

  if (!res.ok) {
    const code = data?.code;
    const message = stripVerboseSupabaseMetadata(data?.error || res.statusText || 'Request failed') || 'Request failed';
    if (res.status === 401) {
      handleSessionUnauthorizedIfNeeded(provider, message, {
        triggerUnauthorized: options.triggerUnauthorized,
        expectedEpoch: epochAtStart,
        source,
      });
      throw new ApiError(message, 401, code || 'UNAUTHORIZED');
    }
    if (res.status === 403 && code === 'PASSWORD_CHANGE_REQUIRED') {
      if (provider === activeCloudProvider && passwordChangeRequiredHandler) {
        passwordChangeRequiredHandler();
      }
      throw new ApiError(message, 403, code);
    }
    throw new ApiError(message, res.status, code);
  }

  return data as T;
}

function requireStaticToken(provider: CloudProviderId = activeCloudProvider): string {
  const normalized = normalizeCloudProvider(provider);
  const token = getStaticToken(normalized);
  if (!token) {
    if (normalized === activeCloudProvider && unauthorizedHandler) {
      unauthorizedHandler(`Session rejected by ${getProviderDisplayName(normalized)} (auth): Missing session token.`);
    }
    throw new ApiError('Missing session token', 401, 'UNAUTHORIZED');
  }
  return token;
}

/* ---------------- Auth ---------------- */
export async function login(
  payload: {
    username: string;
    password: string;
    rememberMe?: boolean;
  },
  providerOverride?: CloudProviderId
): Promise<{ user: UserSession }> {
  const provider = normalizeCloudProvider(providerOverride ?? activeCloudProvider);
  const rememberMe = payload.rememberMe !== false;
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    const res = await callBff<{ user: UserSession }>(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({
          username: payload.username,
          password: payload.password,
          rememberMe,
          provider,
        }),
      },
      { triggerUnauthorized: false, provider, source: 'lb_login' }
    );
    bumpSessionEpoch(provider);
    return { user: normalizeUserSession(res.user, provider) };
  }

  const res = await callStaticRpc<{ token: string; user: UserSession }>(
    'lb_login',
    { p_username: payload.username, p_password: payload.password },
    { triggerUnauthorized: false, provider, source: 'lb_login' }
  );
  setStaticToken(res.token, provider);
  bumpSessionEpoch(provider);
  return { user: normalizeUserSession(res.user, provider) };
}

export async function loginWithGoogle(
  payload: {
    idToken: string;
    rememberMe?: boolean;
  },
  providerOverride?: CloudProviderId
): Promise<{ user: UserSession }> {
  const provider = normalizeCloudProvider(providerOverride ?? activeCloudProvider);
  const idToken = payload.idToken.trim();
  if (!idToken) {
    throw new ApiError('Missing Google ID token.', 400, 'INVALID_GOOGLE_TOKEN');
  }
  const rememberMe = payload.rememberMe !== false;
  const cfg = await fetchConfig();

  if (cfg.bffEnabled) {
    const res = await callBff<{ user: UserSession }>(
      '/api/auth/login/google',
      {
        method: 'POST',
        body: JSON.stringify({
          id_token: idToken,
          rememberMe,
          provider,
        }),
      },
      { triggerUnauthorized: false, provider, source: 'google_login' }
    );
    bumpSessionEpoch(provider);
    return { user: normalizeUserSession(res.user, provider) };
  }

  const { status, ok, data } = await callPublicAuthEdgeFunction(
    {
      action: 'google_login',
      id_token: idToken,
    },
    provider
  );
  const code = typeof data?.code === 'string' ? data.code : undefined;
  const token = typeof data?.token === 'string' && data.token.trim() ? data.token.trim() : '';
  const rawUser =
    data?.user && typeof data.user === 'object'
      ? (data.user as { id?: string; username?: string; must_change_password?: boolean })
      : null;

  if (!ok || !token || !rawUser?.id || !rawUser?.username) {
    const rawMsg =
      (typeof data?.message === 'string' && data.message.trim()) ||
      (typeof data?.error === 'string' && data.error.trim()) ||
      'Google sign-in failed.';
    throw new ApiError(stripVerboseSupabaseMetadata(rawMsg) || 'Google sign-in failed.', status || 401, code);
  }

  setStaticToken(token, provider);
  bumpSessionEpoch(provider);
  return {
    user: normalizeUserSession(
      {
        id: rawUser.id,
        username: rawUser.username,
        must_change_password: Boolean(rawUser.must_change_password),
        provider,
      },
      provider
    ),
  };
}

export interface PublicSignupResult {
  status: 'verification_pending' | 'email_delivery_failed';
  code?: string;
  email: string;
  username: string;
  message: string;
}

export interface ResendOtpResult {
  ok: true;
  message: string;
}

export interface VerifyEmailResult {
  ok: boolean;
  verified?: boolean;
  code?:
    | 'EMAIL_VERIFIED'
    | 'ALREADY_VERIFIED'
    | 'INVALID_OTP'
    | 'OTP_EXPIRED'
    | 'OTP_LOCKED'
    | string;
  message: string;
}

async function callPublicAuthEdgeFunction(
  payload: Record<string, unknown>,
  providerOverride?: CloudProviderId
): Promise<{
  status: number;
  ok: boolean;
  data: Record<string, unknown> | null;
}> {
  const provider = normalizeCloudProvider(providerOverride ?? activeCloudProvider);
  const cfg = await fetchConfig();
  const profile = getProviderProfile(cfg, provider);
  if (!profile.configured) {
    throw new ApiError(
      getMissingConfigMessage(provider),
      503,
      provider === 'arianet' ? 'ARIANET_NOT_CONFIGURED' : 'SUPABASE_NOT_CONFIGURED'
    );
  }

  const endpoint = buildPublicAuthEndpoint(profile.url);
  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: profile.anonKey,
      },
      body: JSON.stringify(payload),
    });
  } catch {
    const providerName = getProviderDisplayName(provider);
    throw new ApiError(
      `Unable to reach ${providerName} authentication service. Check your connection or ensure this site origin is allowed in ALLOWED_ORIGINS on ${providerName}'s public-auth function.`,
      502,
      'NETWORK_ERROR'
    );
  }

  const raw = await res.json().catch(() => null);
  const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  return { status: res.status, ok: res.ok, data };
}

export async function publicSignup(payload: {
  username: string;
  email: string;
  password: string;
  turnstileToken: string;
}): Promise<PublicSignupResult> {
  const normalizedUsername = payload.username.trim().toLowerCase();
  const normalizedEmail = payload.email.trim().toLowerCase();

  const { status, ok, data } = await callPublicAuthEdgeFunction({
    action: 'signup',
    username: normalizedUsername,
    email: normalizedEmail,
    password: payload.password,
    turnstile_token: payload.turnstileToken,
  });

  const code = typeof data?.code === 'string' ? data.code : undefined;
  const message =
    typeof data?.message === 'string' && data.message.trim()
      ? data.message.trim()
      : typeof data?.error === 'string' && data.error.trim()
        ? data.error.trim()
        : '';
  const responseEmail =
    typeof data?.email === 'string' && data.email.trim()
      ? data.email.trim().toLowerCase()
      : normalizedEmail;
  const responseUsername =
    typeof data?.username === 'string' && data.username.trim()
      ? data.username.trim().toLowerCase()
      : normalizedUsername;

  if (ok || status === 201) {
    return {
      status: 'verification_pending',
      code,
      email: responseEmail,
      username: responseUsername,
      message: message || 'Account created. Enter the 6-digit verification code sent to your email.',
    };
  }

  if (status === 409 && code === 'EMAIL_PENDING_VERIFICATION') {
    return {
      status: 'verification_pending',
      code,
      email: responseEmail,
      username: responseUsername,
      message:
        message ||
        'This email is already pending verification. Enter your 6-digit code or request a new one below.',
    };
  }

  if (status === 502 && code === 'EMAIL_DELIVERY_FAILED') {
    return {
      status: 'email_delivery_failed',
      code,
      email: responseEmail,
      username: responseUsername,
      message:
        message ||
        'Your account was created, but we could not send the verification email. Please request a new code below.',
    };
  }

  const fallbackMessage =
    code === 'EMAIL_TAKEN'
      ? 'This email address is already registered.'
      : code === 'USERNAME_TAKEN'
        ? 'This username is already taken.'
        : code === 'CAPTCHA_FAILED'
          ? 'Verification check failed. Please complete the challenge again.'
          : code === 'INVALID_USERNAME'
            ? 'Username must be 2–64 characters using lowercase letters, numbers, dots, underscores, or hyphens.'
            : code === 'INVALID_EMAIL'
              ? 'Please enter a valid email address.'
              : code === 'INVALID_PASSWORD'
                ? 'Password does not meet the requirements.'
                : code === 'RATE_LIMITED'
                  ? 'Too many attempts. Please wait a moment and try again.'
                  : 'Unable to create account. Please try again.';

  throw new ApiError(message || fallbackMessage, status || 400, code);
}

export async function resendVerificationOtp(payload: {
  email: string;
  turnstileToken: string;
}): Promise<ResendOtpResult> {
  const normalizedEmail = payload.email.trim().toLowerCase();

  const { status, ok, data } = await callPublicAuthEdgeFunction({
    action: 'resend_otp',
    email: normalizedEmail,
    turnstile_token: payload.turnstileToken,
  });

  const code = typeof data?.code === 'string' ? data.code : undefined;
  const message =
    typeof data?.message === 'string' && data.message.trim()
      ? data.message.trim()
      : typeof data?.error === 'string' && data.error.trim()
        ? data.error.trim()
        : '';

  if (ok) {
    return {
      ok: true,
      message: message || 'If an unverified account exists for that email, a new verification code has been sent.',
    };
  }

  const fallbackMessage =
    code === 'CAPTCHA_FAILED'
      ? 'Verification check failed. Please complete the challenge again.'
      : code === 'OTP_COOLDOWN'
        ? 'Please wait before requesting another verification code.'
        : code === 'RATE_LIMITED'
          ? 'Too many requests. Please try again later.'
          : code === 'EMAIL_DELIVERY_FAILED'
            ? 'Could not deliver the verification email right now. Please try again shortly.'
            : 'Unable to resend verification code. Please try again.';

  throw new ApiError(message || fallbackMessage, status || 400, code);
}

export async function verifyEmailOtp(payload: {
  email: string;
  code: string;
}): Promise<VerifyEmailResult> {
  const normalizedEmail = payload.email.trim().toLowerCase();
  const normalizedCode = payload.code.trim();
  const cfg = await fetchConfig();

  if (cfg.bffEnabled) {
    const res = await callBff<VerifyEmailResult>(
      '/api/auth/verify-email',
      {
        method: 'POST',
        body: JSON.stringify({ email: normalizedEmail, code: normalizedCode }),
      },
      { triggerUnauthorized: false }
    );
    return {
      ok: Boolean(res?.ok),
      verified: Boolean(res?.verified),
      code: res?.code,
      message:
        typeof res?.message === 'string' && res.message.trim()
          ? res.message.trim()
          : res?.ok
            ? 'Email verified successfully.'
            : 'Invalid verification code.',
    };
  }

  const res = await callStaticRpc<VerifyEmailResult>(
    'lb_verify_email',
    { p_email: normalizedEmail, p_code: normalizedCode },
    { triggerUnauthorized: false }
  );

  return {
    ok: Boolean(res?.ok),
    verified: Boolean(res?.verified),
    code: res?.code,
    message:
      typeof res?.message === 'string' && res.message.trim()
        ? res.message.trim()
        : res?.ok
          ? 'Email verified successfully.'
          : 'Invalid verification code.',
  };
}

export async function requestPasswordReset(payload: {
  email: string;
  turnstileToken: string;
}): Promise<{ ok: boolean; message: string }> {
  const normalizedEmail = payload.email.trim().toLowerCase();

  const { status, ok, data } = await callPublicAuthEdgeFunction({
    action: 'request_password_reset',
    email: normalizedEmail,
    turnstile_token: payload.turnstileToken,
  });

  const code = typeof data?.code === 'string' ? data.code : undefined;
  const message =
    typeof data?.message === 'string' && data.message.trim()
      ? data.message.trim()
      : typeof data?.error === 'string' && data.error.trim()
        ? data.error.trim()
        : '';

  if (ok) {
    return {
      ok: true,
      message: message || 'If an account exists for that email, a password reset code has been sent.',
    };
  }

  const fallbackMessage =
    code === 'CAPTCHA_FAILED'
      ? 'Verification check failed. Please complete the challenge again.'
      : code === 'OTP_COOLDOWN'
        ? 'Please wait before requesting another reset code.'
        : code === 'RATE_LIMITED'
          ? 'Too many requests. Please try again later.'
          : code === 'EMAIL_DELIVERY_FAILED'
            ? 'Could not deliver the reset email right now. Please try again shortly.'
            : 'Unable to send password reset code. Please try again.';

  throw new ApiError(message || fallbackMessage, status || 400, code);
}

export async function resetPassword(payload: {
  email: string;
  code: string;
  newPassword: string;
}): Promise<{ ok: boolean; code?: string; message: string }> {
  const normalizedEmail = payload.email.trim().toLowerCase();
  const normalizedCode = payload.code.trim();
  const cfg = await fetchConfig();

  if (cfg.bffEnabled) {
    const res = await callBff<{ ok: boolean; code?: string; message?: string }>(
      '/api/auth/reset-password',
      {
        method: 'POST',
        body: JSON.stringify({
          email: normalizedEmail,
          code: normalizedCode,
          newPassword: payload.newPassword,
        }),
      },
      { triggerUnauthorized: false }
    );
    return {
      ok: Boolean(res?.ok),
      code: res?.code,
      message:
        typeof res?.message === 'string' && res.message.trim()
          ? res.message.trim()
          : res?.ok
            ? 'Password reset successfully. You can now sign in.'
            : 'Invalid reset code.',
    };
  }

  const res = await callStaticRpc<{ ok: boolean; code?: string; message?: string }>(
    'lb_reset_password',
    {
      p_email: normalizedEmail,
      p_code: normalizedCode,
      p_new_password: payload.newPassword,
    },
    { triggerUnauthorized: false }
  );

  return {
    ok: Boolean(res?.ok),
    code: res?.code,
    message:
      typeof res?.message === 'string' && res.message.trim()
        ? res.message.trim()
        : res?.ok
          ? 'Password reset successfully. You can now sign in.'
          : 'Invalid reset code.',
  };
}

export async function restoreSession(providerOverride?: CloudProviderId): Promise<UserSession | null> {
  const provider = normalizeCloudProvider(providerOverride ?? activeCloudProvider);
  const epochAtStart = sessionEpoch[provider];
  const cfg = await fetchConfig();
  const profile = getProviderProfile(cfg, provider);
  if (!profile.configured) return null;

  if (cfg.bffEnabled) {
    try {
      const res = await callBff<{ user: UserSession }>(
        '/api/auth/me',
        {},
        { triggerUnauthorized: false, provider, expectedEpoch: epochAtStart, source: 'lb_me' }
      );
      if (epochAtStart !== sessionEpoch[provider]) return null;
      return normalizeUserSession(res.user, provider);
    } catch {
      return null;
    }
  }

  const tokenAtStart = getStaticToken(provider);
  if (!tokenAtStart) return null;
  try {
    const res = await callStaticRpc<UserSession>(
      'lb_me',
      { p_token: tokenAtStart },
      {
        triggerUnauthorized: false,
        provider,
        failedToken: tokenAtStart,
        expectedEpoch: epochAtStart,
        source: 'lb_me',
      }
    );
    if (epochAtStart !== sessionEpoch[provider] || tokenAtStart !== getStaticToken(provider)) {
      return null;
    }
    return normalizeUserSession(res, provider);
  } catch {
    if (epochAtStart === sessionEpoch[provider] && tokenAtStart === getStaticToken(provider)) {
      setStaticToken(null, provider);
    }
    return null;
  }
}

export async function logout(providerOverride?: CloudProviderId): Promise<void> {
  const provider = normalizeCloudProvider(providerOverride ?? activeCloudProvider);
  clearPendingSignupCredentials();
  bumpSessionEpoch(provider);
  const cfg = await fetchConfig();
  getAuthBroadcast()?.postMessage({ type: 'logout', provider });

  if (cfg.bffEnabled) {
    try {
      await callBff<{ ok: boolean }>(
        '/api/auth/logout',
        { method: 'POST' },
        { triggerUnauthorized: false, provider, source: 'lb_logout' }
      );
    } catch {
      // ignore errors during sign out
    }
    return;
  }

  const token = getStaticToken(provider);
  setStaticToken(null, provider);
  if (!token) return;
  try {
    await callStaticRpc<boolean>(
      'lb_logout',
      { p_token: token },
      { triggerUnauthorized: false, provider, failedToken: token, source: 'lb_logout' }
    );
  } catch {
    // ignore errors during sign out
  }
}

export async function changePassword(
  currentPassword: string,
  newPassword: string
): Promise<{ ok: boolean; user?: UserSession }> {
  const provider = activeCloudProvider;
  const epochAtStart = sessionEpoch[provider];
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    const res = await callBff<{ ok: boolean; user?: UserSession }>(
      '/api/auth/change-password',
      {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      },
      { triggerUnauthorized: true, provider, expectedEpoch: epochAtStart, source: 'lb_change_password' }
    );
    bumpSessionEpoch(provider);
    return {
      ok: Boolean(res.ok),
      ...(res.user ? { user: normalizeUserSession(res.user, provider) } : {}),
    };
  }

  const token = requireStaticToken(provider);
  const res = await callStaticRpc<{ ok: boolean; token?: string; user?: UserSession }>(
    'lb_change_password',
    {
      p_token: token,
      p_current_password: currentPassword,
      p_new_password: newPassword,
    },
    {
      triggerUnauthorized: true,
      provider,
      failedToken: token,
      expectedEpoch: epochAtStart,
      source: 'lb_change_password',
    }
  );
  if (res?.token) {
    setStaticToken(res.token, provider);
    bumpSessionEpoch(provider);
  }
  return {
    ok: true,
    ...(res?.user ? { user: normalizeUserSession(res.user, provider) } : {}),
  };
}

export async function setPassword(
  newPassword: string
): Promise<{ ok: boolean; user?: UserSession }> {
  const provider = activeCloudProvider;
  const epochAtStart = sessionEpoch[provider];
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    const res = await callBff<{ ok: boolean; code?: string; message?: string; user?: UserSession }>(
      '/api/auth/set-password',
      {
        method: 'POST',
        body: JSON.stringify({ newPassword }),
      },
      { triggerUnauthorized: true, provider, expectedEpoch: epochAtStart, source: 'lb_set_password' }
    );
    if (!res?.ok) {
      throw new ApiError(res?.message || 'Could not set password.', 400, res?.code);
    }
    bumpSessionEpoch(provider);
    return {
      ok: true,
      ...(res.user ? { user: normalizeUserSession(res.user, provider) } : {}),
    };
  }

  const token = requireStaticToken(provider);
  const res = await callStaticRpc<{
    ok: boolean;
    code?: string;
    message?: string;
    token?: string;
    user?: UserSession;
  }>(
    'lb_set_password',
    {
      p_token: token,
      p_new_password: newPassword,
    },
    {
      triggerUnauthorized: true,
      provider,
      failedToken: token,
      expectedEpoch: epochAtStart,
      source: 'lb_set_password',
    }
  );
  if (!res?.ok) {
    throw new ApiError(res?.message || 'Could not set password.', 400, res?.code);
  }
  if (res.token) {
    setStaticToken(res.token, provider);
    bumpSessionEpoch(provider);
  }
  return {
    ok: true,
    ...(res.user ? { user: normalizeUserSession(res.user, provider) } : {}),
  };
}

export async function changeUsername(
  newUsername: string
): Promise<{ ok: boolean; user?: UserSession }> {
  const provider = activeCloudProvider;
  const epochAtStart = sessionEpoch[provider];
  const cleanUsername = newUsername.trim().toLowerCase();
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    const res = await callBff<{ ok: boolean; code?: string; message?: string; user?: UserSession }>(
      '/api/auth/change-username',
      {
        method: 'POST',
        body: JSON.stringify({ newUsername: cleanUsername }),
      },
      { triggerUnauthorized: true, provider, expectedEpoch: epochAtStart, source: 'lb_change_username' }
    );
    if (!res?.ok) {
      throw new ApiError(res?.message || 'Could not update username.', 400, res?.code);
    }
    return {
      ok: true,
      ...(res.user ? { user: normalizeUserSession(res.user, provider) } : {}),
    };
  }

  const token = requireStaticToken(provider);
  const res = await callStaticRpc<{
    ok: boolean;
    code?: string;
    message?: string;
    user?: UserSession;
  }>(
    'lb_change_username',
    {
      p_token: token,
      p_new_username: cleanUsername,
    },
    {
      triggerUnauthorized: true,
      provider,
      failedToken: token,
      expectedEpoch: epochAtStart,
      source: 'lb_change_username',
    }
  );
  if (!res?.ok) {
    throw new ApiError(res?.message || 'Could not update username.', 400, res?.code);
  }
  return {
    ok: true,
    ...(res.user ? { user: normalizeUserSession(res.user, provider) } : {}),
  };
}

/* ---------------- Workspace Snapshot (Server-Paginated) ---------------- */
export interface WorkspaceSnapshot {
  categories: Category[];
  tags: Tag[];
  logs: LogEntry[];
  total_count: number;
  page: number;
  page_size: number;
  stats: LogStats;
}

const WORKSPACE_FILTER_PAGE_SIZE = 500;
const MAX_WORKSPACE_FILTER_PAGES = 10;

function hasActiveLogFilters(filters: LogFilters): boolean {
  return Boolean(
    filters.q.trim() ||
      filters.categoryId ||
      filters.selectedTags.length > 0 ||
      filters.dateFrom ||
      filters.pinnedOnly
  );
}

export async function fetchWorkspace(query: WorkspaceQuery): Promise<WorkspaceSnapshot> {
  const provider = activeCloudProvider;
  const epochAtStart = sessionEpoch[provider];
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    const params = new URLSearchParams({
      page: String(query.page),
      pageSize: String(query.pageSize),
      q: query.q,
      categoryId: query.categoryId,
      tags: query.selectedTags.join(','),
      tagMatchMode: query.tagMatchMode,
      dateFrom: query.dateFrom,
      pinnedOnly: String(query.pinnedOnly),
    });
    return callBff<WorkspaceSnapshot>(
      `/api/workspace?${params.toString()}`,
      {},
      { triggerUnauthorized: true, provider, expectedEpoch: epochAtStart, source: 'lb_get_workspace' }
    );
  }

  const token = requireStaticToken(provider);
  const page = Math.max(1, Math.trunc(query.page) || 1);
  const pageSize = Math.max(1, Math.min(500, Math.trunc(query.pageSize) || 20));
  const rpcOpts: UnauthorizedGuardOptions = {
    triggerUnauthorized: true,
    provider,
    failedToken: token,
    expectedEpoch: epochAtStart,
    source: 'lb_get_workspace',
  };

  if (!hasActiveLogFilters(query)) {
    return callStaticRpc<WorkspaceSnapshot>(
      'lb_get_workspace',
      {
        p_token: token,
        p_page: page,
        p_page_size: pageSize,
      },
      rpcOpts
    );
  }

  const first = await callStaticRpc<WorkspaceSnapshot>(
    'lb_get_workspace',
    {
      p_token: token,
      p_page: 1,
      p_page_size: WORKSPACE_FILTER_PAGE_SIZE,
    },
    rpcOpts
  );

  const collectedLogs: LogEntry[] = Array.isArray(first.logs) ? [...first.logs] : [];
  const totalAvailable = typeof first.total_count === 'number' ? first.total_count : collectedLogs.length;

  let nextPage = 2;
  let lastBatchLength = collectedLogs.length;
  while (
    collectedLogs.length < totalAvailable &&
    lastBatchLength >= WORKSPACE_FILTER_PAGE_SIZE &&
    nextPage <= MAX_WORKSPACE_FILTER_PAGES
  ) {
    const nextSnapshot = await callStaticRpc<WorkspaceSnapshot>(
      'lb_get_workspace',
      {
        p_token: token,
        p_page: nextPage,
        p_page_size: WORKSPACE_FILTER_PAGE_SIZE,
      },
      rpcOpts
    );
    const batch = Array.isArray(nextSnapshot.logs) ? nextSnapshot.logs : [];
    lastBatchLength = batch.length;
    if (batch.length === 0) break;
    collectedLogs.push(...batch);
    nextPage += 1;
  }

  const filtered = filterAndSortLogs(collectedLogs, query);
  const offset = (page - 1) * pageSize;
  const sliced = filtered.slice(offset, offset + pageSize);

  return {
    ...first,
    logs: sliced,
    total_count: filtered.length,
    page,
    page_size: pageSize,
  };
}

/* ---------------- API Tokens & Webhook ---------------- */
export async function listApiTokens(): Promise<ApiTokenRecord[]> {
  const provider = activeCloudProvider;
  const epochAtStart = sessionEpoch[provider];
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    const res = await callBff<{ tokens: ApiTokenRecord[] }>(
      '/api/tokens',
      {},
      { triggerUnauthorized: true, provider, expectedEpoch: epochAtStart, source: 'lb_list_api_tokens' }
    );
    return res.tokens || [];
  }
  const token = requireStaticToken(provider);
  return callStaticRpc<ApiTokenRecord[]>(
    'lb_list_api_tokens',
    {
      p_token: token,
    },
    {
      triggerUnauthorized: true,
      provider,
      failedToken: token,
      expectedEpoch: epochAtStart,
      source: 'lb_list_api_tokens',
    }
  );
}

export async function createApiToken(name: string): Promise<CreatedApiToken> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<CreatedApiToken>('/api/tokens', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  }
  return callStaticRpc<CreatedApiToken>('lb_create_api_token', {
    p_token: requireStaticToken(),
    p_name: name,
  });
}

export async function deleteApiToken(id: string): Promise<{ ok: boolean }> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<{ ok: boolean }>(`/api/tokens/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
  await callStaticRpc<boolean>('lb_delete_api_token', {
    p_token: requireStaticToken(),
    p_id: id,
  });
  return { ok: true };
}

export async function sendWebhookLog(
  rawToken: string,
  payload: { message: string; category?: string; tags?: string[]; pinned?: boolean }
): Promise<{ log: LogEntry }> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<{ log: LogEntry }>(
      '/api/webhook',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${rawToken}`,
        },
        body: JSON.stringify({
          message: payload.message,
          category: payload.category || 'Webhook',
          tags: payload.tags || [],
          pinned: Boolean(payload.pinned),
        }),
      },
      { triggerUnauthorized: false }
    );
  }

  const provider = activeCloudProvider;
  const profile = getProviderProfile(cfg, provider);
  if (!profile.configured) {
    throw new ApiError(getMissingConfigMessage(provider), 503);
  }

  const res = await fetch(buildRpcEndpoint(profile.url, 'lb_ingest_webhook'), {
    method: 'POST',
    headers: {
      apikey: profile.anonKey,
      Authorization: `Bearer ${profile.anonKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      p_raw_token: rawToken,
      p_message: payload.message,
      p_category: payload.category || 'Webhook',
      p_tags: payload.tags || [],
      p_pinned: Boolean(payload.pinned),
    }),
  });

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const errMsg = (data && (data.message || data.error)) || res.statusText || 'Webhook failed';
    throw new ApiError(errMsg.replace(/^.*UNAUTHORIZED:\s*/i, ''), res.status);
  }
  return data as { log: LogEntry };
}

/* ---------------- Categories ---------------- */
export async function createCategory(name: string, color: string): Promise<Category> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<Category>('/api/categories', {
      method: 'POST',
      body: JSON.stringify({ name, color }),
    });
  }
  return callStaticRpc<Category>('lb_create_category', {
    p_token: requireStaticToken(),
    p_name: name,
    p_color: color,
  });
}

export async function updateCategory(id: string, name: string, color: string): Promise<Category> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<Category>(`/api/categories/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name, color }),
    });
  }
  return callStaticRpc<Category>('lb_update_category', {
    p_token: requireStaticToken(),
    p_id: id,
    p_name: name,
    p_color: color,
  });
}

export async function deleteCategory(id: string): Promise<{ ok: boolean }> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<{ ok: boolean }>(`/api/categories/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
  await callStaticRpc<boolean>('lb_delete_category', {
    p_token: requireStaticToken(),
    p_id: id,
  });
  return { ok: true };
}

/* ---------------- Tags ---------------- */
export async function createTag(name: string, color?: string): Promise<Tag> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<Tag>('/api/tags', {
      method: 'POST',
      body: JSON.stringify({ name, color: color || null }),
    });
  }
  return callStaticRpc<Tag>('lb_create_or_get_tag', {
    p_token: requireStaticToken(),
    p_name: name,
    p_color: color || null,
  });
}

export async function updateTag(id: string, name: string, color: string): Promise<Tag> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<Tag>(`/api/tags/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name, color }),
    });
  }
  return callStaticRpc<Tag>('lb_update_tag', {
    p_token: requireStaticToken(),
    p_id: id,
    p_name: name,
    p_color: color,
  });
}

export async function deleteTag(id: string): Promise<{ ok: boolean }> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<{ ok: boolean }>(`/api/tags/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
  await callStaticRpc<boolean>('lb_delete_tag', {
    p_token: requireStaticToken(),
    p_id: id,
  });
  return { ok: true };
}

/* ---------------- Logs ---------------- */
export async function createLog(payload: {
  message: string;
  category_id: string | null;
  tags: string[];
  pinned: boolean;
}): Promise<LogEntry> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<LogEntry>('/api/logs', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }
  return callStaticRpc<LogEntry>('lb_create_log', {
    p_token: requireStaticToken(),
    p_message: payload.message,
    p_category_id: payload.category_id || null,
    p_tags: payload.tags,
    p_pinned: payload.pinned,
    p_created_at: null,
  });
}

export async function updateLog(
  id: string,
  payload: { message?: string; category_id?: string | null; tags?: string[]; pinned?: boolean }
): Promise<LogEntry> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<LogEntry>(`/api/logs/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }
  return callStaticRpc<LogEntry>('lb_update_log', {
    p_token: requireStaticToken(),
    p_id: id,
    p_message: payload.message ?? null,
    p_category_id: payload.category_id ?? null,
    p_clear_category: payload.category_id === null,
    p_tags: payload.tags ?? null,
    p_pinned: payload.pinned ?? null,
  });
}

export async function togglePinLog(id: string): Promise<LogEntry> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<LogEntry>(`/api/logs/${encodeURIComponent(id)}/toggle-pin`, {
      method: 'POST',
    });
  }
  return callStaticRpc<LogEntry>('lb_toggle_pin', {
    p_token: requireStaticToken(),
    p_id: id,
  });
}

export async function deleteLog(id: string): Promise<{ ok: boolean }> {
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<{ ok: boolean }>(`/api/logs/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
  await callStaticRpc<boolean>('lb_delete_log', {
    p_token: requireStaticToken(),
    p_id: id,
  });
  return { ok: true };
}

export async function bulkLogsAction(payload: {
  ids: string[];
  type: 'pin' | 'unpin' | 'delete' | 'category' | 'add_tag';
  category_id?: string | null;
  tag?: string;
}): Promise<{ affected: number }> {
  const provider = activeCloudProvider;
  const epochAtStart = sessionEpoch[provider];
  const cfg = await fetchConfig();
  if (cfg.bffEnabled) {
    return callBff<{ affected: number }>(
      '/api/logs/bulk',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      { triggerUnauthorized: true, provider, expectedEpoch: epochAtStart, source: 'lb_bulk_logs_action' }
    );
  }
  const token = requireStaticToken(provider);
  const affected = await callStaticRpc<number>(
    'lb_bulk_logs_action',
    {
      p_token: token,
      p_ids: payload.ids,
      p_action: payload.type,
      p_category_id: payload.category_id ?? null,
      p_tag: payload.tag ?? null,
    },
    {
      triggerUnauthorized: true,
      provider,
      failedToken: token,
      expectedEpoch: epochAtStart,
      source: 'lb_bulk_logs_action',
    }
  );
  return { affected: affected ?? 0 };
}

function triggerFileDownload(content: string, mime: string, filename: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/* ---------------- Export & Import ---------------- */
export function downloadSelectedLogs(
  format: 'json' | 'csv',
  selectedLogs: LogEntry[],
  categories: Category[]
): void {
  if (selectedLogs.length === 0) return;
  const content =
    format === 'csv'
      ? serializeLogsToCSV(selectedLogs)
      : serializeSelectedLogsToJSON(selectedLogs, categories);
  const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
  const filename = `logbook-selected-${new Date().toISOString().slice(0, 10)}.${format}`;
  triggerFileDownload(content, mime, filename);
}

export async function downloadExportLogs(
  format: 'json' | 'csv',
  categories: Category[],
  filters: LogFilters
): Promise<void> {
  const cfg = await fetchConfig();
  let logs: LogEntry[];

  if (cfg.bffEnabled) {
    const params = new URLSearchParams({
      q: filters.q,
      categoryId: filters.categoryId,
      tags: filters.selectedTags.join(','),
      tagMatchMode: filters.tagMatchMode,
      dateFrom: filters.dateFrom,
      pinnedOnly: String(filters.pinnedOnly),
    });
    const res = await callBff<{ logs: LogEntry[] }>(`/api/logs/export?${params.toString()}`);
    logs = res.logs || [];
  } else {
    const rawLogs = await callStaticRpc<LogEntry[]>('lb_export_logs', {
      p_token: requireStaticToken(),
    });
    const list = Array.isArray(rawLogs) ? rawLogs : [];
    logs = hasActiveLogFilters(filters) ? filterAndSortLogs(list, filters) : list;
  }

  const content = format === 'csv' ? serializeLogsToCSV(logs) : serializeLogsToJSON(logs, categories);
  const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
  triggerFileDownload(content, mime, `logbook-${new Date().toISOString().slice(0, 10)}.${format}`);
}

export async function importLogs(
  format: 'json' | 'csv',
  input: { file?: File; content?: string },
  existingTags?: Tag[]
): Promise<ImportResult> {
  if (input.file && input.file.size > MAX_IMPORT_BYTES) {
    throw new ApiError('Import file exceeds 1 MB limit.', 400);
  }
  const raw = input.file ? await input.file.text() : input.content || '';
  if (!raw.trim()) {
    throw new ApiError('No import content provided.', 400);
  }
  if (new Blob([raw]).size > MAX_IMPORT_BYTES) {
    throw new ApiError('Import payload exceeds 1 MB limit.', 400);
  }

  const parsed = format === 'csv' ? parseImportCSV(raw) : parseImportJSON(raw);
  const total = parsed.records.length + parsed.errors.length;
  const uniqueCategories = Array.from(new Set(parsed.records.map((r) => r.category).filter(Boolean)));
  const uniqueTags = Array.from(new Set(parsed.records.flatMap((r) => r.tags).filter(Boolean)));
  const previewRecords = parsed.records.slice(0, 20);

  if (parsed.records.length === 0) {
    return {
      imported: 0,
      skipped: 0,
      failed: parsed.errors.length,
      errors: parsed.errors.slice(0, 20),
      total,
      categories: uniqueCategories,
      tags: uniqueTags,
      previewRecords,
    };
  }
  if (parsed.records.length > MAX_IMPORT_RECORDS) {
    throw new ApiError(`Import is limited to ${MAX_IMPORT_RECORDS} records per request.`, 400);
  }

  const cfg = await fetchConfig();

  // Pre-create any missing tags with their exported colors before lb_import_logs runs
  // (lb_import_logs falls back to '#64748b' when creating tags it does not yet know about).
  const existingTagSet = new Set(
    (existingTags || []).map((tag) => normalizeTagName(tag.name) || tag.name.trim().toLowerCase())
  );
  for (const tagName of uniqueTags) {
    const key = normalizeTagName(tagName) || tagName.trim().toLowerCase();
    const color = parsed.tagColors[key];
    if (!color || existingTagSet.has(key)) continue;
    try {
      await createTag(tagName, color);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.code === 'UNAUTHORIZED')) {
        throw err;
      }
    }
  }

  const res = cfg.bffEnabled
    ? await callBff<ImportResult>('/api/logs/import', {
        method: 'POST',
        body: JSON.stringify({ records: parsed.records }),
      })
    : await callStaticRpc<ImportResult>('lb_import_logs', {
        p_token: requireStaticToken(),
        p_records: parsed.records,
      });

  return {
    imported: res.imported || 0,
    skipped: res.skipped || 0,
    failed: (res.failed || 0) + parsed.errors.length,
    errors: [...parsed.errors, ...(res.errors || [])].slice(0, 20),
    total,
    categories: uniqueCategories,
    tags: uniqueTags,
    previewRecords,
  };
}
