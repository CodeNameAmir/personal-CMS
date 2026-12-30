export type CloudProviderId = 'supabase' | 'arianet';

export interface ProviderServerConfig {
  provider: CloudProviderId;
  url: string;
  anonKey: string;
  secretKey: string;
  configured: boolean;
}

export interface SupabaseServerConfig {
  supabaseUrl: string;
  supabasePublishableKey: string;
  supabaseSecretKey: string;
  supabaseConfigured: boolean;
}

export function normalizeCloudProvider(value: unknown): CloudProviderId {
  return value === 'arianet' ? 'arianet' : 'supabase';
}

export class BffError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function getProviderServerConfig(provider: CloudProviderId = 'supabase'): ProviderServerConfig {
  const normalized = normalizeCloudProvider(provider);
  if (normalized === 'arianet') {
    const url = (process.env.ARIANET_URL || process.env.VITE_ARIANET_URL || '').trim();
    const anonKey = (process.env.ARIANET_ANON_KEY || process.env.VITE_ARIANET_ANON_KEY || '').trim();
    const secretKey = (process.env.ARIANET_SERVICE_ROLE_KEY || '').trim();
    return {
      provider: 'arianet',
      url,
      anonKey,
      secretKey,
      configured: Boolean(url && anonKey),
    };
  }

  const url = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
  const anonKey = (
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    ''
  ).trim();
  const secretKey = (
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    ''
  ).trim();

  return {
    provider: 'supabase',
    url,
    anonKey,
    secretKey,
    configured: Boolean(url && anonKey),
  };
}

export function getSupabaseServerConfig(): SupabaseServerConfig {
  const cfg = getProviderServerConfig('supabase');
  return {
    supabaseUrl: cfg.url,
    supabasePublishableKey: cfg.anonKey,
    supabaseSecretKey: cfg.secretKey,
    supabaseConfigured: cfg.configured,
  };
}

const SAFE_VALIDATION_MESSAGES = [
  'Username must be between',
  'Username may only contain',
  'Username is already registered.',
  'Password must be between',
  'Invalid username or password.',
  'New password must be between',
  'Current password is incorrect.',
  'Search query is too long',
  'Too many filter tags',
  'Too many tags per log',
  'A log cannot have more than',
  'Category name must be between',
  'Category color must be a valid',
  'Category already exists.',
  'Category not found',
  'Category not found or access denied.',
  'Tag name is required.',
  'Tag color must be a valid',
  'Tag already exists.',
  'Tag not found.',
  'Log message must be between',
  'Log not found.',
  'Bulk action is limited to',
  'Unsupported bulk action.',
  'Import records must be a JSON array.',
  'Import is limited to',
  'Import payload exceeds',
  'Token name must be between',
  'Maximum of 25 active API tokens',
];

export function mapSupabaseRpcError(
  status: number,
  body: { message?: string; code?: string } | null,
  provider: CloudProviderId = 'supabase'
): BffError {
  const msg = typeof body?.message === 'string' ? body.message : '';
  const code = typeof body?.code === 'string' ? body.code : '';
  const providerName = normalizeCloudProvider(provider) === 'arianet' ? 'Arianet' : 'Supabase';

  if (msg.includes('RATE_LIMITED:')) {
    const clean =
      stripVerboseSupabaseMetadata(msg.replace(/^.*RATE_LIMITED:\s*/i, '')) ||
      'Too many requests. Please try again later.';
    return new BffError(clean, 429, 'RATE_LIMITED');
  }

  if (msg.includes('UNAUTHORIZED:')) {
    const clean =
      stripVerboseSupabaseMetadata(msg.replace(/^.*UNAUTHORIZED:\s*/i, '')) ||
      'Session expired or invalid.';
    return new BffError(clean, 401, 'UNAUTHORIZED');
  }

  if (msg.includes('PASSWORD_CHANGE_REQUIRED:')) {
    const clean =
      stripVerboseSupabaseMetadata(msg.replace(/^.*PASSWORD_CHANGE_REQUIRED:\s*/i, '')) ||
      'Password change is required before accessing this resource.';
    return new BffError(clean, 403, 'PASSWORD_CHANGE_REQUIRED');
  }

  if (msg.includes('EMAIL_NOT_VERIFIED')) {
    const clean =
      stripVerboseSupabaseMetadata(msg.replace(/^.*EMAIL_NOT_VERIFIED:\s*/i, '')) ||
      'Please verify your email address before signing in.';
    return new BffError(clean, 403, 'EMAIL_NOT_VERIFIED');
  }

  if (msg.includes('PUBLIC_SIGNUP_DISABLED:')) {
    const clean =
      msg.replace(/^.*PUBLIC_SIGNUP_DISABLED:\s*/i, '').trim() ||
      'Public registration is disabled.';
    return new BffError(clean, 403, 'SIGNUP_DISABLED');
  }

  if (
    code === 'PGRST202' ||
    code === 'PGRST205' ||
    code === '42P01' ||
    code === '42883' ||
    msg.includes('Could not find the function') ||
    msg.includes('Could not find the table') ||
    msg.includes('does not exist')
  ) {
    return new BffError(
      `${providerName} database schema is not initialized or migrated yet. Run the SQL schema/migration in your ${providerName} SQL Editor.`,
      400,
      'SCHEMA_MISSING'
    );
  }

  for (const prefix of SAFE_VALIDATION_MESSAGES) {
    if (msg.startsWith(prefix)) {
      return new BffError(msg, 400, 'VALIDATION_ERROR');
    }
  }

  if (status >= 500) {
    return new BffError('Database service temporarily unavailable.', 502, 'UPSTREAM_ERROR');
  }

  return new BffError('Request could not be completed.', 400, 'BAD_REQUEST');
}

export async function callSupabaseRpc<T>(
  fn: string,
  params: Record<string, unknown>,
  options: { useServiceRole?: boolean; provider?: CloudProviderId } = {}
): Promise<T> {
  const provider = normalizeCloudProvider(options.provider);
  const cfg = getProviderServerConfig(provider);
  if (!cfg.configured) {
    if (provider === 'arianet') {
      throw new BffError(
        'Arianet environment variables (ARIANET_URL / ARIANET_ANON_KEY) are not configured yet.',
        503,
        'ARIANET_NOT_CONFIGURED'
      );
    }
    throw new BffError(
      'Supabase environment variables (SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY) are not configured yet.',
      503,
      'SUPABASE_NOT_CONFIGURED'
    );
  }

  const key = options.useServiceRole && cfg.secretKey ? cfg.secretKey : cfg.anonKey;
  const endpoint = `${cfg.url.replace(/\/+$/, '')}/rest/v1/rpc/${encodeURIComponent(fn)}`;

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new BffError('Unable to reach database service.', 502, 'UPSTREAM_UNREACHABLE');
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
    const errObj = data && typeof data === 'object' ? (data as { message?: string; code?: string }) : null;
    throw mapSupabaseRpcError(res.status, errObj, provider);
  }

  return data as T;
}

export function stripVerboseSupabaseMetadata(raw: string): string {
  return raw
    .replace(/\b(?:URL|Headers|Code|Hint|Details)\s*:\s*[^\n\r]*/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export async function callPublicAuthAction<T>(
  payload: Record<string, unknown>,
  options: { provider?: CloudProviderId } = {}
): Promise<T> {
  const provider = normalizeCloudProvider(options.provider);
  const cfg = getProviderServerConfig(provider);
  if (!cfg.configured) {
    if (provider === 'arianet') {
      throw new BffError(
        'Arianet environment variables (ARIANET_URL / ARIANET_ANON_KEY) are not configured yet.',
        503,
        'ARIANET_NOT_CONFIGURED'
      );
    }
    throw new BffError(
      'Supabase environment variables (SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY) are not configured yet.',
      503,
      'SUPABASE_NOT_CONFIGURED'
    );
  }

  const endpoint = `${cfg.url.replace(/\/+$/, '')}/functions/v1/public-auth`;
  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        apikey: cfg.anonKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new BffError('Unable to reach authentication service.', 502, 'UPSTREAM_UNREACHABLE');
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
    const rawMessage = errObj?.message || errObj?.error || 'Authentication failed.';
    const cleanMessage = stripVerboseSupabaseMetadata(rawMessage) || 'Authentication failed.';
    throw new BffError(cleanMessage, res.status, errObj?.code || 'AUTH_FAILED');
  }

  return data as T;
}

export const callCloudRpc = callSupabaseRpc;
