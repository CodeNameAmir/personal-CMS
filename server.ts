import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  clearSessionCookie,
  csrfProtectionMiddleware,
  getClientIp,
  getRateLimitConfig,
  getRememberPreferenceCookie,
  getSessionCookie,
  isOriginAllowed,
  isPlainObject,
  isValidDateString,
  isValidHexColor,
  isValidUsername,
  isValidUuid,
  MAX_BULK_IDS,
  MAX_CATEGORY_NAME_LENGTH,
  MAX_IMPORT_RECORDS,
  MAX_LOG_MESSAGE_LENGTH,
  MAX_SEARCH_QUERY_LENGTH,
  MAX_TAGS_PER_LOG,
  normalizeUsername,
  parseStrictBoolean,
  parseTrustProxy,
  requireJsonContentType,
  setSessionCookie,
  SlidingWindowRateLimiter,
  validatePassword,
  type RateLimitStore,
} from './server/security';
import {
  BffError,
  callPublicAuthAction,
  callSupabaseRpc,
  getProviderServerConfig,
  getSupabaseServerConfig,
  normalizeCloudProvider,
  type CloudProviderId,
} from './server/supabaseProxy';
import type { LogEntry, LogFilters } from './src/types/logbook';
import { filterAndSortLogs } from './src/utils/logFormatters';

dotenv.config();
dotenv.config({ path: '.env.local', override: true });

export interface CreateAppOptions {
  rpcCaller?: typeof callSupabaseRpc;
  publicAuthCaller?: typeof callPublicAuthAction;
  rateLimiter?: RateLimitStore;
  trustProxy?: string;
}

function getRequestProvider(req: Request): CloudProviderId {
  const headerVal = req.headers['x-cloud-provider'];
  if (typeof headerVal === 'string' && headerVal.trim()) {
    return normalizeCloudProvider(headerVal.trim().toLowerCase());
  }
  if (isPlainObject(req.body) && typeof req.body.provider === 'string') {
    return normalizeCloudProvider(req.body.provider.trim().toLowerCase());
  }
  return 'supabase';
}

function parseTagsArray(input: unknown): string[] | null {
  if (!Array.isArray(input)) return null;
  if (input.length > MAX_TAGS_PER_LOG) return null;
  const out: string[] = [];
  for (const item of input) {
    if (typeof item !== 'string') return null;
    const trimmed = item.trim();
    if (trimmed) out.push(trimmed.slice(0, 64));
  }
  return Array.from(new Set(out));
}

function requireBodyObject(req: Request): Record<string, unknown> {
  if (!isPlainObject(req.body)) {
    throw new BffError('Request body must be a JSON object.', 400, 'VALIDATION_ERROR');
  }
  return req.body;
}

function requireSessionFromCookie(req: Request): { token: string; provider: CloudProviderId } {
  const provider = getRequestProvider(req);
  const token = getSessionCookie(req, provider);
  if (!token) {
    throw new BffError('Missing session cookie', 401, 'UNAUTHORIZED');
  }
  return { token, provider };
}

export function createApiRouter(options: CreateAppOptions = {}): express.Router {
  const rpc = options.rpcCaller || callSupabaseRpc;
  const publicAuth = options.publicAuthCaller || callPublicAuthAction;
  const limiter: RateLimitStore = options.rateLimiter || new SlidingWindowRateLimiter();
  const router = express.Router();

  const enforceLimit = async (
    res: Response,
    scope: string,
    key: string,
    max: number,
    windowMs: number
  ): Promise<boolean> => {
    const status = await limiter.check(scope, key, max, windowMs);
    res.setHeader('X-RateLimit-Remaining', String(status.remaining));
    if (!status.allowed) {
      res.setHeader('Retry-After', String(status.retryAfterSec));
      res.status(429).json({
        error: 'Too many requests. Please try again later.',
        code: 'RATE_LIMITED',
      });
      return false;
    }
    return true;
  };

  // Strict CORS for /api/* (never wildcard '*' on authenticated endpoints)
  router.use((req, res, next) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (origin) {
      if (!isOriginAllowed(origin, req)) {
        res.status(403).json({ error: 'Origin not allowed.', code: 'FORBIDDEN_ORIGIN' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type,X-Requested-With,Authorization,X-API-Key,X-Cloud-Provider'
      );
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // CSRF check for all cookie-authenticated mutating routes
  router.use(csrfProtectionMiddleware);

  // Import route allows up to 1 MB; all other API routes cap at 100 KB
  const jsonSmall = express.json({ limit: '100kb' });
  const jsonImport = express.json({ limit: '1mb' });

  router.use((req, res, next) => {
    if (req.path === '/logs/import') {
      jsonImport(req, res, next);
      return;
    }
    jsonSmall(req, res, next);
  });

  // Public runtime configuration (NEVER exposes secret/service_role keys)
  router.get('/config', (_req, res) => {
    const supabaseCfg = getProviderServerConfig('supabase');
    const arianetCfg = getProviderServerConfig('arianet');
    const turnstileSiteKey = (
      process.env.VITE_TURNSTILE_SITE_KEY ||
      process.env.TURNSTILE_SITE_KEY ||
      '0x4AAAAAAG0QV4EkASUoHG5K'
    ).trim();
    const googleWebClientId = (
      process.env.GOOGLE_WEB_CLIENT_ID ||
      process.env.VITE_GOOGLE_WEB_CLIENT_ID ||
      ''
    ).trim();
    res.json({
      bffEnabled: true,
      supabaseUrl: supabaseCfg.url,
      supabasePublishableKey: supabaseCfg.anonKey,
      supabaseConfigured: supabaseCfg.configured,
      providers: {
        supabase: {
          url: supabaseCfg.url,
          anonKey: supabaseCfg.anonKey,
          configured: supabaseCfg.configured,
        },
        arianet: {
          url: arianetCfg.url,
          anonKey: arianetCfg.anonKey,
          configured: arianetCfg.configured,
        },
      },
      turnstileSiteKey,
      googleWebClientId,
    });
  });

  /* ---------------- Auth ---------------- */
  router.post('/auth/signup', requireJsonContentType, (_req, res) => {
    res.status(403).json({
      error: 'Public registration is disabled. Accounts must be created by an administrator.',
      code: 'SIGNUP_DISABLED',
    });
  });

  router.post('/auth/login', requireJsonContentType, async (req, res, next) => {
    try {
      const limits = getRateLimitConfig();
      const ip = getClientIp(req);
      const body = requireBodyObject(req);
      const provider = getRequestProvider(req);
      const username = normalizeUsername(body.username);

      if (!(await enforceLimit(res, 'login_ip', ip, limits.loginIpMax, 15 * 60_000))) return;
      if (!(await enforceLimit(res, 'login_user', `${provider}:${username || 'empty'}`, limits.loginUserMax, 15 * 60_000))) return;

      const password = body.password;
      if (
        typeof body.username !== 'string' ||
        !username ||
        username.length > 254 ||
        typeof password !== 'string' ||
        !password ||
        password.length > 128
      ) {
        throw new BffError('Invalid username or password.', 400, 'VALIDATION_ERROR');
      }

      const parsedRemember = parseStrictBoolean(body.rememberMe, true);
      if (!parsedRemember.ok) {
        throw new BffError('rememberMe field must be a boolean.', 400, 'VALIDATION_ERROR');
      }

      const result = await rpc<{
        token: string;
        user: {
          id: string;
          username: string;
          email?: string | null;
          must_change_password?: boolean;
          has_password?: boolean;
        };
      }>(
        'lb_login',
        {
          p_username: username,
          p_password: password,
        },
        { provider }
      );

      setSessionCookie(res, req, result.token, provider, { rememberMe: parsedRemember.value });
      res.json({
        user: {
          id: result.user.id,
          username: result.user.username,
          ...(result.user.email !== undefined ? { email: result.user.email } : {}),
          must_change_password: Boolean(result.user.must_change_password),
          ...(typeof result.user.has_password === 'boolean'
            ? { has_password: result.user.has_password }
            : {}),
          provider,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/login/google', requireJsonContentType, async (req, res, next) => {
    try {
      const limits = getRateLimitConfig();
      const ip = getClientIp(req);
      const body = requireBodyObject(req);
      const provider = getRequestProvider(req);

      if (!(await enforceLimit(res, 'login_ip', ip, limits.loginIpMax, 15 * 60_000))) return;

      const idToken = typeof body.id_token === 'string' ? body.id_token.trim() : '';
      if (!idToken || idToken.length > 8192) {
        throw new BffError('Missing or invalid Google ID token.', 400, 'INVALID_ID_TOKEN');
      }

      const parsedRemember = parseStrictBoolean(body.rememberMe, true);
      if (!parsedRemember.ok) {
        throw new BffError('rememberMe field must be a boolean.', 400, 'VALIDATION_ERROR');
      }

      const result = await publicAuth<{
        ok?: boolean;
        token?: string;
        user?: {
          id: string;
          username: string;
          email?: string | null;
          must_change_password?: boolean;
          has_password?: boolean;
        };
        code?: string;
        message?: string;
      }>(
        {
          action: 'google_login',
          id_token: idToken,
        },
        { provider }
      );

      if (!result?.ok || !result.token || !result.user) {
        throw new BffError(
          result?.message || 'Google sign-in failed.',
          401,
          result?.code || 'GOOGLE_LOGIN_FAILED'
        );
      }

      setSessionCookie(res, req, result.token, provider, { rememberMe: parsedRemember.value });
      res.json({
        user: {
          id: result.user.id,
          username: result.user.username,
          ...(result.user.email !== undefined ? { email: result.user.email } : {}),
          must_change_password: Boolean(result.user.must_change_password),
          ...(typeof result.user.has_password === 'boolean'
            ? { has_password: result.user.has_password }
            : {}),
          provider,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/verify-email', requireJsonContentType, async (req, res, next) => {
    try {
      const ip = getClientIp(req);
      const body = requireBodyObject(req);
      const provider = getRequestProvider(req);
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const code = typeof body.code === 'string' ? body.code.trim() : '';

      if (!(await enforceLimit(res, 'verify_email_ip', ip, 20, 15 * 60_000))) return;
      if (!(await enforceLimit(res, 'verify_email_addr', `${provider}:${email || 'empty'}`, 12, 15 * 60_000))) return;

      if (!email || email.length > 254 || !email.includes('@') || !/^\d{6}$/.test(code)) {
        throw new BffError('Please enter a valid email address and 6-digit verification code.', 400, 'VALIDATION_ERROR');
      }

      const result = await rpc<{
        ok: boolean;
        verified?: boolean;
        code?: string;
        message?: string;
      }>(
        'lb_verify_email',
        {
          p_email: email,
          p_code: code,
        },
        { provider }
      );

      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/reset-password', requireJsonContentType, async (req, res, next) => {
    try {
      const ip = getClientIp(req);
      const body = requireBodyObject(req);
      const provider = getRequestProvider(req);
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const code = typeof body.code === 'string' ? body.code.trim() : '';
      const newPassword = body.newPassword;

      if (!(await enforceLimit(res, 'reset_pw_ip', ip, 20, 15 * 60_000))) return;
      if (!(await enforceLimit(res, 'reset_pw_addr', `${provider}:${email || 'empty'}`, 12, 15 * 60_000))) return;

      if (!email || email.length > 254 || !email.includes('@') || !/^\d{6}$/.test(code)) {
        throw new BffError('Please enter a valid email address and 6-digit reset code.', 400, 'VALIDATION_ERROR');
      }
      const pwError = validatePassword(newPassword);
      if (pwError) {
        throw new BffError(pwError, 400, 'VALIDATION_ERROR');
      }

      const result = await rpc<{
        ok: boolean;
        code?: string;
        message?: string;
      }>(
        'lb_reset_password',
        {
          p_email: email,
          p_code: code,
          p_new_password: newPassword,
        },
        { provider }
      );

      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/auth/me', async (req, res, next) => {
    const provider = getRequestProvider(req);
    try {
      const { token } = requireSessionFromCookie(req);
      const user = await rpc<{
        id: string;
        username: string;
        email?: string | null;
        must_change_password?: boolean;
        has_password?: boolean;
      }>(
        'lb_me',
        { p_token: token },
        { provider }
      );
      res.json({
        user: {
          id: user.id,
          username: user.username,
          ...(user.email !== undefined ? { email: user.email } : {}),
          must_change_password: Boolean(user.must_change_password),
          ...(typeof user.has_password === 'boolean' ? { has_password: user.has_password } : {}),
          provider,
        },
      });
    } catch (err) {
      if (err instanceof BffError && err.status === 401) {
        clearSessionCookie(res, req, provider);
      }
      next(err);
    }
  });

  router.post('/auth/logout', async (req, res) => {
    const provider = getRequestProvider(req);
    const token = getSessionCookie(req, provider);
    clearSessionCookie(res, req, provider);
    if (token) {
      try {
        await rpc<boolean>('lb_logout', { p_token: token }, { provider });
      } catch {
        // Ignore upstream errors on logout after clearing cookie
      }
    }
    res.json({ ok: true });
  });

  router.post('/auth/change-password', requireJsonContentType, async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      const ip = getClientIp(req);
      if (!(await enforceLimit(res, 'change_pw', ip, 10, 15 * 60_000))) return;

      const body = requireBodyObject(req);
      const currentPassword = body.currentPassword;
      const newPassword = body.newPassword;
      if (typeof currentPassword !== 'string' || !currentPassword || currentPassword.length > 128) {
        throw new BffError('Current password is required.', 400, 'VALIDATION_ERROR');
      }
      const pwError = validatePassword(newPassword);
      if (pwError) {
        throw new BffError(pwError, 400, 'VALIDATION_ERROR');
      }

      const result = await rpc<{
        ok: boolean;
        token?: string;
        user?: {
          id: string;
          username: string;
          email?: string | null;
          must_change_password?: boolean;
          has_password?: boolean;
        };
      }>(
        'lb_change_password',
        {
          p_token: token,
          p_current_password: currentPassword,
          p_new_password: newPassword,
        },
        { provider }
      );

      if (result?.token) {
        const rememberMe = getRememberPreferenceCookie(req, provider);
        setSessionCookie(res, req, result.token, provider, { rememberMe });
      }
      res.json({
        ok: true,
        ...(result?.user
          ? {
              user: {
                id: result.user.id,
                username: result.user.username,
                ...(result.user.email !== undefined ? { email: result.user.email } : {}),
                must_change_password: Boolean(result.user.must_change_password),
                ...(typeof result.user.has_password === 'boolean'
                  ? { has_password: result.user.has_password }
                  : {}),
                provider,
              },
            }
          : {}),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/set-password', requireJsonContentType, async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      const ip = getClientIp(req);
      if (!(await enforceLimit(res, 'set_pw', ip, 10, 15 * 60_000))) return;

      const body = requireBodyObject(req);
      const newPassword = body.newPassword;
      const pwError = validatePassword(newPassword);
      if (pwError) {
        throw new BffError(pwError, 400, 'VALIDATION_ERROR');
      }

      const result = await rpc<{
        ok: boolean;
        code?: string;
        message?: string;
        token?: string;
        user?: {
          id: string;
          username: string;
          email?: string | null;
          must_change_password?: boolean;
          has_password?: boolean;
        };
      }>(
        'lb_set_password',
        {
          p_token: token,
          p_new_password: newPassword,
        },
        { provider }
      );

      if (!result?.ok) {
        throw new BffError(
          result?.message || 'Could not set password.',
          result?.code === 'PASSWORD_ALREADY_SET' ? 409 : 400,
          result?.code || 'SET_PASSWORD_FAILED'
        );
      }

      if (result.token) {
        const rememberMe = getRememberPreferenceCookie(req, provider);
        setSessionCookie(res, req, result.token, provider, { rememberMe });
      }
      res.json({
        ok: true,
        ...(result.user
          ? {
              user: {
                id: result.user.id,
                username: result.user.username,
                ...(result.user.email !== undefined ? { email: result.user.email } : {}),
                must_change_password: Boolean(result.user.must_change_password),
                ...(typeof result.user.has_password === 'boolean'
                  ? { has_password: result.user.has_password }
                  : {}),
                provider,
              },
            }
          : {}),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/change-username', requireJsonContentType, async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      const ip = getClientIp(req);
      if (!(await enforceLimit(res, 'change_user', ip, 10, 15 * 60_000))) return;

      const body = requireBodyObject(req);
      const rawUsername = typeof body.newUsername === 'string' ? normalizeUsername(body.newUsername) : '';
      if (!isValidUsername(rawUsername)) {
        throw new BffError(
          'Username must be 2-64 characters using lowercase letters, numbers, dots, underscores, or hyphens.',
          400,
          'INVALID_USERNAME'
        );
      }

      const result = await rpc<{
        ok: boolean;
        code?: string;
        message?: string;
        user?: {
          id: string;
          username: string;
          email?: string | null;
          must_change_password?: boolean;
          has_password?: boolean;
        };
      }>(
        'lb_change_username',
        {
          p_token: token,
          p_new_username: rawUsername,
        },
        { provider }
      );

      if (!result?.ok) {
        throw new BffError(
          result?.message || 'Could not update username.',
          result?.code === 'USERNAME_TAKEN' ? 409 : 400,
          result?.code || 'CHANGE_USERNAME_FAILED'
        );
      }

      res.json({
        ok: true,
        ...(result.user
          ? {
              user: {
                id: result.user.id,
                username: result.user.username,
                ...(result.user.email !== undefined ? { email: result.user.email } : {}),
                must_change_password: Boolean(result.user.must_change_password),
                ...(typeof result.user.has_password === 'boolean'
                  ? { has_password: result.user.has_password }
                  : {}),
                provider,
              },
            }
          : {}),
      });
    } catch (err) {
      next(err);
    }
  });

  /* ---------------- Workspace, Pagination & Export ---------------- */
  router.get('/workspace', async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      const pageRaw = Number(req.query.page ?? 1);
      const pageSizeRaw = Number(req.query.pageSize ?? 20);
      const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1;
      const pageSize =
        Number.isFinite(pageSizeRaw) && pageSizeRaw >= 1 ? Math.min(100, Math.floor(pageSizeRaw)) : 20;

      const q = typeof req.query.q === 'string' ? req.query.q.slice(0, MAX_SEARCH_QUERY_LENGTH) : '';
      const categoryIdRaw = typeof req.query.categoryId === 'string' ? req.query.categoryId.trim() : '';
      if (categoryIdRaw && !isValidUuid(categoryIdRaw)) {
        throw new BffError('Invalid category ID.', 400, 'VALIDATION_ERROR');
      }

      const tagsRaw = typeof req.query.tags === 'string' ? req.query.tags : '';
      const selectedTags = tagsRaw
        ? tagsRaw
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean)
            .slice(0, MAX_TAGS_PER_LOG)
        : [];

      const tagMatchMode = req.query.tagMatchMode === 'all' ? 'all' : 'any';
      const dateFromRaw = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
      if (dateFromRaw && !isValidDateString(dateFromRaw)) {
        throw new BffError('Invalid date filter.', 400, 'VALIDATION_ERROR');
      }
      const pinnedOnly = req.query.pinnedOnly === 'true';

      const filters: LogFilters = {
        q,
        categoryId: categoryIdRaw,
        selectedTags,
        tagMatchMode,
        dateFrom: dateFromRaw,
        pinnedOnly,
      };
      const hasFilters = Boolean(
        filters.q.trim() ||
          filters.categoryId ||
          filters.selectedTags.length > 0 ||
          filters.dateFrom ||
          filters.pinnedOnly
      );

      if (!hasFilters) {
        const data = await rpc(
          'lb_get_workspace',
          {
            p_token: token,
            p_page: page,
            p_page_size: pageSize,
          },
          { provider }
        );
        res.json(data);
        return;
      }

      const WORKSPACE_FILTER_PAGE_SIZE = 500;
      const MAX_WORKSPACE_FILTER_PAGES = 10;
      const first = (await rpc(
        'lb_get_workspace',
        {
          p_token: token,
          p_page: 1,
          p_page_size: WORKSPACE_FILTER_PAGE_SIZE,
        },
        { provider }
      )) as Record<string, unknown> | null;

      const collectedLogs: LogEntry[] =
        first && Array.isArray(first.logs) ? [...(first.logs as LogEntry[])] : [];
      const totalAvailable =
        first && typeof first.total_count === 'number' ? first.total_count : collectedLogs.length;

      let nextPage = 2;
      let lastBatchLength = collectedLogs.length;
      while (
        collectedLogs.length < totalAvailable &&
        lastBatchLength >= WORKSPACE_FILTER_PAGE_SIZE &&
        nextPage <= MAX_WORKSPACE_FILTER_PAGES
      ) {
        const nextSnapshot = (await rpc(
          'lb_get_workspace',
          {
            p_token: token,
            p_page: nextPage,
            p_page_size: WORKSPACE_FILTER_PAGE_SIZE,
          },
          { provider }
        )) as { logs?: LogEntry[] } | null;
        const batch = nextSnapshot && Array.isArray(nextSnapshot.logs) ? nextSnapshot.logs : [];
        lastBatchLength = batch.length;
        if (batch.length === 0) break;
        collectedLogs.push(...batch);
        nextPage += 1;
      }

      const filtered = filterAndSortLogs(collectedLogs, filters);
      const offset = (page - 1) * pageSize;
      const sliced = filtered.slice(offset, offset + pageSize);

      res.json({
        ...(first || {}),
        logs: sliced,
        total_count: filtered.length,
        page,
        page_size: pageSize,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/logs/export', async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      const ip = getClientIp(req);
      if (!(await enforceLimit(res, 'export', ip, 20, 5 * 60_000))) return;

      const q = typeof req.query.q === 'string' ? req.query.q.slice(0, MAX_SEARCH_QUERY_LENGTH) : '';
      const categoryIdRaw = typeof req.query.categoryId === 'string' ? req.query.categoryId.trim() : '';
      if (categoryIdRaw && !isValidUuid(categoryIdRaw)) {
        throw new BffError('Invalid category ID.', 400, 'VALIDATION_ERROR');
      }

      const tagsRaw = typeof req.query.tags === 'string' ? req.query.tags : '';
      const selectedTags = tagsRaw
        ? tagsRaw
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean)
            .slice(0, MAX_TAGS_PER_LOG)
        : [];
      const tagMatchMode = req.query.tagMatchMode === 'all' ? 'all' : 'any';
      const dateFromRaw = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
      if (dateFromRaw && !isValidDateString(dateFromRaw)) {
        throw new BffError('Invalid date filter.', 400, 'VALIDATION_ERROR');
      }
      const pinnedOnly = req.query.pinnedOnly === 'true';

      const filters: LogFilters = {
        q,
        categoryId: categoryIdRaw,
        selectedTags,
        tagMatchMode,
        dateFrom: dateFromRaw,
        pinnedOnly,
      };
      const hasFilters = Boolean(
        filters.q.trim() ||
          filters.categoryId ||
          filters.selectedTags.length > 0 ||
          filters.dateFrom ||
          filters.pinnedOnly
      );

      const rawLogs = await rpc(
        'lb_export_logs',
        {
          p_token: token,
        },
        { provider }
      );
      const list = Array.isArray(rawLogs) ? (rawLogs as LogEntry[]) : [];
      const logs = hasFilters ? filterAndSortLogs(list, filters) : list;

      res.json({ logs });
    } catch (err) {
      next(err);
    }
  });

  /* ---------------- Categories ---------------- */
  router.post('/categories', requireJsonContentType, async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      const body = requireBodyObject(req);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (body.color !== undefined && body.color !== null && typeof body.color !== 'string') {
        throw new BffError('Category color must be a valid #RRGGBB hex code.', 400, 'VALIDATION_ERROR');
      }
      const color = typeof body.color === 'string' && body.color.trim() ? body.color.trim() : '#3b82f6';
      if (!name || name.length > MAX_CATEGORY_NAME_LENGTH) {
        throw new BffError(
          `Category name must be between 1 and ${MAX_CATEGORY_NAME_LENGTH} characters.`,
          400,
          'VALIDATION_ERROR'
        );
      }
      if (!isValidHexColor(color)) {
        throw new BffError('Category color must be a valid #RRGGBB hex code.', 400, 'VALIDATION_ERROR');
      }

      const cat = await rpc(
        'lb_create_category',
        {
          p_token: token,
          p_name: name,
          p_color: color,
        },
        { provider }
      );
      res.status(201).json(cat);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/categories/:id', requireJsonContentType, async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      if (!isValidUuid(req.params.id)) {
        throw new BffError('Invalid category ID.', 400, 'VALIDATION_ERROR');
      }
      const body = requireBodyObject(req);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (body.color !== undefined && body.color !== null && typeof body.color !== 'string') {
        throw new BffError('Category color must be a valid #RRGGBB hex code.', 400, 'VALIDATION_ERROR');
      }
      const color = typeof body.color === 'string' && body.color.trim() ? body.color.trim() : '#3b82f6';
      if (!name || name.length > MAX_CATEGORY_NAME_LENGTH) {
        throw new BffError(
          `Category name must be between 1 and ${MAX_CATEGORY_NAME_LENGTH} characters.`,
          400,
          'VALIDATION_ERROR'
        );
      }
      if (!isValidHexColor(color)) {
        throw new BffError('Category color must be a valid #RRGGBB hex code.', 400, 'VALIDATION_ERROR');
      }

      const cat = await rpc(
        'lb_update_category',
        {
          p_token: token,
          p_id: req.params.id,
          p_name: name,
          p_color: color,
        },
        { provider }
      );
      res.json(cat);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/categories/:id', async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      if (!isValidUuid(req.params.id)) {
        throw new BffError('Invalid category ID.', 400, 'VALIDATION_ERROR');
      }
      await rpc('lb_delete_category', { p_token: token, p_id: req.params.id }, { provider });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  /* ---------------- Tags ---------------- */
  router.post('/tags', requireJsonContentType, async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      const body = requireBodyObject(req);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (body.color !== undefined && body.color !== null && typeof body.color !== 'string') {
        throw new BffError('Tag color must be a valid #RRGGBB hex code.', 400, 'VALIDATION_ERROR');
      }
      const color = typeof body.color === 'string' && body.color.trim() ? body.color.trim() : null;
      if (!name || name.length > 64) {
        throw new BffError('Tag name is required.', 400, 'VALIDATION_ERROR');
      }
      if (color !== null && !isValidHexColor(color)) {
        throw new BffError('Tag color must be a valid #RRGGBB hex code.', 400, 'VALIDATION_ERROR');
      }

      const tag = await rpc(
        'lb_create_or_get_tag',
        {
          p_token: token,
          p_name: name,
          p_color: color,
        },
        { provider }
      );
      res.status(201).json(tag);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/tags/:id', requireJsonContentType, async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      if (!isValidUuid(req.params.id)) {
        throw new BffError('Invalid tag ID.', 400, 'VALIDATION_ERROR');
      }
      const body = requireBodyObject(req);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (body.color !== undefined && body.color !== null && typeof body.color !== 'string') {
        throw new BffError('Tag color must be a valid #RRGGBB hex code.', 400, 'VALIDATION_ERROR');
      }
      const color = typeof body.color === 'string' && body.color.trim() ? body.color.trim() : '#64748b';
      if (!name || name.length > 64) {
        throw new BffError('Tag name is required.', 400, 'VALIDATION_ERROR');
      }
      if (!isValidHexColor(color)) {
        throw new BffError('Tag color must be a valid #RRGGBB hex code.', 400, 'VALIDATION_ERROR');
      }

      const tag = await rpc(
        'lb_update_tag',
        {
          p_token: token,
          p_id: req.params.id,
          p_name: name,
          p_color: color,
        },
        { provider }
      );
      res.json(tag);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/tags/:id', async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      if (!isValidUuid(req.params.id)) {
        throw new BffError('Invalid tag ID.', 400, 'VALIDATION_ERROR');
      }
      await rpc('lb_delete_tag', { p_token: token, p_id: req.params.id }, { provider });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  /* ---------------- Logs CRUD, Bulk & Import ---------------- */
  router.post('/logs', requireJsonContentType, async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      const body = requireBodyObject(req);
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message || message.length > MAX_LOG_MESSAGE_LENGTH) {
        throw new BffError(
          `Log message must be between 1 and ${MAX_LOG_MESSAGE_LENGTH.toLocaleString()} characters.`,
          400,
          'VALIDATION_ERROR'
        );
      }

      const categoryId = body.category_id ?? null;
      if (categoryId !== null && !isValidUuid(categoryId)) {
        throw new BffError('Invalid category ID.', 400, 'VALIDATION_ERROR');
      }

      const tags = parseTagsArray(body.tags ?? []);
      if (tags === null) {
        throw new BffError(`Tags must be an array of at most ${MAX_TAGS_PER_LOG} strings.`, 400, 'VALIDATION_ERROR');
      }

      const parsedPinned = parseStrictBoolean(body.pinned, false);
      if (!parsedPinned.ok) {
        throw new BffError('Pinned field must be a boolean.', 400, 'VALIDATION_ERROR');
      }

      const log = await rpc(
        'lb_create_log',
        {
          p_token: token,
          p_message: message,
          p_category_id: categoryId,
          p_tags: tags,
          p_pinned: parsedPinned.value,
          p_created_at: null,
        },
        { provider }
      );
      res.status(201).json(log);
    } catch (err) {
      next(err);
    }
  });

  router.post('/logs/bulk', requireJsonContentType, async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      const ip = getClientIp(req);
      if (!(await enforceLimit(res, 'bulk_ip', ip, 40, 60_000))) return;

      const body = requireBodyObject(req);
      const ids = body.ids;
      if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_BULK_IDS || !ids.every(isValidUuid)) {
        throw new BffError(
          `Bulk action requires between 1 and ${MAX_BULK_IDS} valid log IDs.`,
          400,
          'VALIDATION_ERROR'
        );
      }

      const actionType = body.type;
      if (typeof actionType !== 'string' || !['pin', 'unpin', 'delete', 'category', 'add_tag'].includes(actionType)) {
        throw new BffError('Unsupported bulk action.', 400, 'VALIDATION_ERROR');
      }

      const hasCategoryId = body.category_id !== undefined && body.category_id !== null;
      if (actionType !== 'category' && hasCategoryId) {
        throw new BffError('category_id is only allowed for category bulk actions.', 400, 'VALIDATION_ERROR');
      }
      const categoryId = actionType === 'category' ? (body.category_id ?? null) : null;
      if (actionType === 'category' && categoryId !== null && !isValidUuid(categoryId)) {
        throw new BffError('Invalid category ID.', 400, 'VALIDATION_ERROR');
      }

      const tag = typeof body.tag === 'string' ? body.tag.trim().slice(0, 64) : null;
      if (actionType === 'add_tag' && (!tag || tag.length === 0)) {
        throw new BffError('Tag name is required.', 400, 'VALIDATION_ERROR');
      }

      const affected = await rpc<number>(
        'lb_bulk_logs_action',
        {
          p_token: token,
          p_ids: ids,
          p_action: actionType,
          p_category_id: categoryId,
          p_tag: actionType === 'add_tag' ? tag : null,
        },
        { provider }
      );

      res.json({ affected: affected ?? 0 });
    } catch (err) {
      next(err);
    }
  });

  router.post('/logs/import', requireJsonContentType, async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      const ip = getClientIp(req);
      if (!(await enforceLimit(res, 'import_ip', ip, 10, 5 * 60_000))) return;

      const body = requireBodyObject(req);
      const records = body.records;
      if (!Array.isArray(records) || records.length === 0 || records.length > MAX_IMPORT_RECORDS) {
        throw new BffError(
          `Import requires between 1 and ${MAX_IMPORT_RECORDS} records per request.`,
          400,
          'VALIDATION_ERROR'
        );
      }

      const sanitizedRecords: Array<{
        message: string;
        category: string;
        tags: string[];
        pinned: boolean;
        created_at?: string;
      }> = [];

      for (let i = 0; i < records.length; i += 1) {
        const rec = records[i];
        if (!isPlainObject(rec)) {
          throw new BffError(`Import record ${i + 1} must be an object.`, 400, 'VALIDATION_ERROR');
        }
        const message = typeof rec.message === 'string' ? rec.message.trim() : '';
        if (!message || message.length > MAX_LOG_MESSAGE_LENGTH) {
          throw new BffError(
            `Import record ${i + 1}: message must be between 1 and ${MAX_LOG_MESSAGE_LENGTH.toLocaleString()} characters.`,
            400,
            'VALIDATION_ERROR'
          );
        }

        if (rec.category !== undefined && rec.category !== null && typeof rec.category !== 'string') {
          throw new BffError(`Import record ${i + 1}: category must be a string.`, 400, 'VALIDATION_ERROR');
        }
        const category =
          typeof rec.category === 'string' && rec.category.trim()
            ? rec.category.trim().slice(0, MAX_CATEGORY_NAME_LENGTH)
            : 'General';

        const tags = parseTagsArray(rec.tags ?? []);
        if (tags === null) {
          throw new BffError(
            `Import record ${i + 1}: tags must be an array of at most ${MAX_TAGS_PER_LOG} strings.`,
            400,
            'VALIDATION_ERROR'
          );
        }

        const parsedPinned = parseStrictBoolean(rec.pinned, false);
        if (!parsedPinned.ok) {
          throw new BffError(`Import record ${i + 1}: pinned must be a boolean.`, 400, 'VALIDATION_ERROR');
        }

        let createdAt: string | undefined;
        if (rec.created_at !== undefined && rec.created_at !== null && rec.created_at !== '') {
          if (typeof rec.created_at !== 'string' || Number.isNaN(Date.parse(rec.created_at))) {
            throw new BffError(`Import record ${i + 1}: invalid created_at timestamp.`, 400, 'VALIDATION_ERROR');
          }
          createdAt = new Date(rec.created_at).toISOString();
        }

        sanitizedRecords.push({
          message,
          category,
          tags,
          pinned: parsedPinned.value,
          ...(createdAt ? { created_at: createdAt } : {}),
        });
      }

      const result = await rpc(
        'lb_import_logs',
        {
          p_token: token,
          p_records: sanitizedRecords,
        },
        { provider }
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/logs/:id', requireJsonContentType, async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      if (!isValidUuid(req.params.id)) {
        throw new BffError('Invalid log ID.', 400, 'VALIDATION_ERROR');
      }
      const body = requireBodyObject(req);

      const message =
        body.message === undefined || body.message === null
          ? null
          : typeof body.message === 'string'
            ? body.message.trim()
            : '';

      if (message !== null && (!message || message.length > MAX_LOG_MESSAGE_LENGTH)) {
        throw new BffError(
          `Log message must be between 1 and ${MAX_LOG_MESSAGE_LENGTH.toLocaleString()} characters.`,
          400,
          'VALIDATION_ERROR'
        );
      }

      const hasCategoryField = Object.prototype.hasOwnProperty.call(body, 'category_id');
      const categoryId = body.category_id ?? null;
      if (categoryId !== null && !isValidUuid(categoryId)) {
        throw new BffError('Invalid category ID.', 400, 'VALIDATION_ERROR');
      }

      let tags: string[] | null = null;
      if (body.tags !== undefined && body.tags !== null) {
        tags = parseTagsArray(body.tags);
        if (tags === null) {
          throw new BffError(`Tags must be an array of at most ${MAX_TAGS_PER_LOG} strings.`, 400, 'VALIDATION_ERROR');
        }
      }

      let pinned: boolean | null = null;
      if (body.pinned !== undefined && body.pinned !== null) {
        const parsedPinned = parseStrictBoolean(body.pinned);
        if (!parsedPinned.ok) {
          throw new BffError('Pinned field must be a boolean.', 400, 'VALIDATION_ERROR');
        }
        pinned = parsedPinned.value;
      }

      const log = await rpc(
        'lb_update_log',
        {
          p_token: token,
          p_id: req.params.id,
          p_message: message,
          p_category_id: categoryId,
          p_clear_category: hasCategoryField && categoryId === null,
          p_tags: tags,
          p_pinned: pinned,
        },
        { provider }
      );
      res.json(log);
    } catch (err) {
      next(err);
    }
  });

  router.post('/logs/:id/toggle-pin', async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      if (!isValidUuid(req.params.id)) {
        throw new BffError('Invalid log ID.', 400, 'VALIDATION_ERROR');
      }
      const log = await rpc('lb_toggle_pin', { p_token: token, p_id: req.params.id }, { provider });
      res.json(log);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/logs/:id', async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      if (!isValidUuid(req.params.id)) {
        throw new BffError('Invalid log ID.', 400, 'VALIDATION_ERROR');
      }
      await rpc('lb_delete_log', { p_token: token, p_id: req.params.id }, { provider });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  /* ---------------- API Tokens & Webhook ---------------- */
  router.get('/tokens', async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      const tokens = await rpc('lb_list_api_tokens', { p_token: token }, { provider });
      res.json({ tokens });
    } catch (err) {
      next(err);
    }
  });

  router.post('/tokens', requireJsonContentType, async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      const ip = getClientIp(req);
      if (!(await enforceLimit(res, 'create_token_ip', ip, 15, 15 * 60_000))) return;

      const body = requireBodyObject(req);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > 64) {
        throw new BffError('Token name must be between 1 and 64 characters.', 400, 'VALIDATION_ERROR');
      }
      const created = await rpc('lb_create_api_token', { p_token: token, p_name: name }, { provider });
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/tokens/:id', async (req, res, next) => {
    try {
      const { token, provider } = requireSessionFromCookie(req);
      if (!isValidUuid(req.params.id)) {
        throw new BffError('Invalid token ID.', 400, 'VALIDATION_ERROR');
      }
      await rpc('lb_delete_api_token', { p_token: token, p_id: req.params.id }, { provider });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.post('/webhook', requireJsonContentType, async (req, res, next) => {
    try {
      const limits = getRateLimitConfig();
      const ip = getClientIp(req);
      if (!(await enforceLimit(res, 'webhook_ip', ip, limits.webhookIpMax, 60_000))) return;

      const body = requireBodyObject(req);
      const provider = getRequestProvider(req);
      const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
      const bearerToken = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
      const headerKey = typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : '';
      const bodyToken = typeof body.p_raw_token === 'string' ? body.p_raw_token.trim() : '';
      const rawToken = bearerToken || headerKey || bodyToken;

      if (!rawToken || !rawToken.startsWith('lbk_') || rawToken.length < 16 || rawToken.length > 128) {
        throw new BffError('Missing or invalid API token.', 401, 'UNAUTHORIZED');
      }

      const rawMsg = body.message ?? body.p_message;
      const message = typeof rawMsg === 'string' ? rawMsg.trim() : '';
      if (!message || message.length > MAX_LOG_MESSAGE_LENGTH) {
        throw new BffError(
          `Log message must be between 1 and ${MAX_LOG_MESSAGE_LENGTH.toLocaleString()} characters.`,
          400,
          'VALIDATION_ERROR'
        );
      }

      const rawCategory = body.category ?? body.p_category;
      if (rawCategory !== undefined && rawCategory !== null && typeof rawCategory !== 'string') {
        throw new BffError('Category must be a string.', 400, 'VALIDATION_ERROR');
      }
      const category =
        typeof rawCategory === 'string' && rawCategory.trim()
          ? rawCategory.trim().slice(0, MAX_CATEGORY_NAME_LENGTH)
          : 'Webhook';

      const rawTags = body.tags ?? body.p_tags ?? [];
      const tags = parseTagsArray(rawTags);
      if (tags === null) {
        throw new BffError(`Tags must be an array of at most ${MAX_TAGS_PER_LOG} strings.`, 400, 'VALIDATION_ERROR');
      }

      const rawPinned = body.pinned !== undefined ? body.pinned : body.p_pinned;
      const parsedPinned = parseStrictBoolean(rawPinned, false);
      if (!parsedPinned.ok) {
        throw new BffError('Pinned field must be a boolean.', 400, 'VALIDATION_ERROR');
      }

      const data = await rpc(
        'lb_ingest_webhook',
        {
          p_raw_token: rawToken,
          p_message: message,
          p_category: category,
          p_tags: tags,
          p_pinned: parsedPinned.value,
        },
        { provider }
      );

      res.status(201).json(data);
    } catch (err) {
      next(err);
    }
  });

  // Safe API error handler (never leaks stack traces or internal PG details)
  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof BffError) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }

    if (err && typeof err === 'object') {
      const e = err as { type?: string; status?: number };
      if (e.type === 'entity.too.large' || e.status === 413) {
        res.status(413).json({ error: 'Request payload is too large.', code: 'PAYLOAD_TOO_LARGE' });
        return;
      }
      if (e.type === 'entity.parse.failed' || e.status === 400) {
        res.status(400).json({ error: 'Malformed JSON request body.', code: 'INVALID_JSON' });
        return;
      }
    }

    res.status(500).json({ error: 'Internal server error.', code: 'INTERNAL_ERROR' });
  });

  return router;
}

export function createApp(options: CreateAppOptions = {}): express.Express {
  const app = express();
  const isProd = process.env.NODE_ENV === 'production';

  app.disable('x-powered-by');
  app.set('trust proxy', options.trustProxy !== undefined ? parseTrustProxy(options.trustProxy) : parseTrustProxy());

  const supabaseCfg = getProviderServerConfig('supabase');
  const arianetCfg = getProviderServerConfig('arianet');
  const supabaseOrigin = (() => {
    try {
      return supabaseCfg.url ? new URL(supabaseCfg.url).origin : '';
    } catch {
      return '';
    }
  })();
  const arianetOrigin = (() => {
    try {
      return arianetCfg.url ? new URL(arianetCfg.url).origin : '';
    } catch {
      return '';
    }
  })();

  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    next();
  });

  app.use(
    helmet({
      // AI Studio preview runs inside an iframe on aistudio.google.com; frame-ancestors handles framing safely
      frameguard: false,
      hsts: isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: isProd
            ? ["'self'", 'https://challenges.cloudflare.com', 'https://accounts.google.com']
            : ["'self'", "'unsafe-inline'", 'https://challenges.cloudflare.com', 'https://accounts.google.com'],
          frameSrc: ["'self'", 'https://challenges.cloudflare.com', 'https://accounts.google.com'],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://accounts.google.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:', 'blob:', 'https://lh3.googleusercontent.com'],
          connectSrc: Array.from(
            new Set([
              "'self'",
              ...(!isProd ? ['ws://localhost:*', 'ws://127.0.0.1:*'] : []),
              ...(supabaseOrigin ? [supabaseOrigin] : []),
              ...(arianetOrigin ? [arianetOrigin] : []),
              'https://*.baas.arianet.app',
              'https://challenges.cloudflare.com',
              'https://accounts.google.com',
              'https://oauth2.googleapis.com',
            ])
          ),
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'self'", 'https://aistudio.google.com', 'https://*.google.com'],
          upgradeInsecureRequests: isProd ? [] : null,
        },
      },
    })
  );

  app.use('/api', createApiRouter(options));
  return app;
}

async function startServer() {
  const app = createApp();
  const PORT = Number(process.env.PORT || 3000);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Periodic background session & rate-limit cleanup if server-side secret keys are configured
  const cleanupIntervalMs = 6 * 60 * 60 * 1000;
  const supabaseCfg = getSupabaseServerConfig();
  const arianetCfg = getProviderServerConfig('arianet');
  if (
    (supabaseCfg.supabaseConfigured && supabaseCfg.supabaseSecretKey) ||
    (arianetCfg.configured && arianetCfg.secretKey)
  ) {
    const timer = setInterval(() => {
      if (supabaseCfg.supabaseConfigured && supabaseCfg.supabaseSecretKey) {
        callSupabaseRpc<number>(
          'lb_cleanup_expired_sessions',
          { p_batch_size: 1000 },
          { useServiceRole: true, provider: 'supabase' }
        ).catch(() => {});
      }
      if (arianetCfg.configured && arianetCfg.secretKey) {
        callSupabaseRpc<number>(
          'lb_cleanup_expired_sessions',
          { p_batch_size: 1000 },
          { useServiceRole: true, provider: 'arianet' }
        ).catch(() => {});
      }
    }, cleanupIntervalMs);
    timer.unref();
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Logbook server listening on http://0.0.0.0:${PORT}`);
  });
}

const isEntrypoint =
  typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
