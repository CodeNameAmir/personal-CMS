import type { UserSession } from '../types/logbook';

export const MANDATORY_PASSWORD_CHANGE_PATH = '/change-password';

export type ResolvedAuthRoute =
  | { kind: 'loading' }
  | { kind: 'auth'; redirectTo: string | null }
  | { kind: 'mandatory_password_change'; redirectTo: string | null }
  | { kind: 'workspace'; tab: 'logs' | 'stats'; redirectTo: string | null };

export function normalizeAppPathname(pathname: string): string {
  const trimmed = (pathname || '/').trim();
  if (!trimmed || trimmed === '/') return '/';
  const withoutTrailing = trimmed.replace(/\/+$/, '');
  return withoutTrailing || '/';
}

export function resolveAuthRoute(params: {
  restoringSession: boolean;
  user: UserSession | null;
  pathname: string;
}): ResolvedAuthRoute {
  const normalizedPath = normalizeAppPathname(params.pathname);

  if (params.restoringSession) {
    return { kind: 'loading' };
  }

  if (!params.user) {
    const isPublicAuthPath =
      normalizedPath === '/' ||
      normalizedPath === '/login' ||
      normalizedPath === '/signup' ||
      normalizedPath === '/verify-email' ||
      normalizedPath === '/forgot-password';
    return {
      kind: 'auth',
      redirectTo: isPublicAuthPath ? null : '/',
    };
  }

  if (params.user.must_change_password) {
    return {
      kind: 'mandatory_password_change',
      redirectTo: normalizedPath === MANDATORY_PASSWORD_CHANGE_PATH ? null : MANDATORY_PASSWORD_CHANGE_PATH,
    };
  }

  if (
    normalizedPath === MANDATORY_PASSWORD_CHANGE_PATH ||
    normalizedPath === '/login' ||
    normalizedPath === '/signup' ||
    normalizedPath === '/verify-email' ||
    normalizedPath === '/forgot-password'
  ) {
    return {
      kind: 'workspace',
      tab: 'logs',
      redirectTo: '/',
    };
  }

  return {
    kind: 'workspace',
    tab: normalizedPath === '/stats' ? 'stats' : 'logs',
    redirectTo: null,
  };
}
