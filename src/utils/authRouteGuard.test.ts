import test from 'node:test';
import assert from 'node:assert/strict';
import type { UserSession } from '../types/logbook';
import {
  MANDATORY_PASSWORD_CHANGE_PATH,
  normalizeAppPathname,
  resolveAuthRoute,
} from './authRouteGuard';

const PROTECTED_ROUTES = ['/', '/logs', '/categories', '/tags', '/settings', '/exports', '/stats'];

test('normalizeAppPathname normalizes empty and trailing-slash routes consistently', () => {
  assert.equal(normalizeAppPathname(''), '/');
  assert.equal(normalizeAppPathname('/'), '/');
  assert.equal(normalizeAppPathname('/change-password/'), MANDATORY_PASSWORD_CHANGE_PATH);
  assert.equal(normalizeAppPathname('/stats///'), '/stats');
});

test('restoringSession always resolves to loading regardless of pathname', () => {
  for (const pathname of [...PROTECTED_ROUTES, MANDATORY_PASSWORD_CHANGE_PATH]) {
    const resolved = resolveAuthRoute({
      restoringSession: true,
      user: null,
      pathname,
    });
    assert.deepEqual(resolved, { kind: 'loading' });
  }
});

test('unauthenticated users render auth and redirect away from protected or forced-password routes', () => {
  assert.deepEqual(
    resolveAuthRoute({ restoringSession: false, user: null, pathname: '/' }),
    { kind: 'auth', redirectTo: null }
  );

  assert.deepEqual(
    resolveAuthRoute({ restoringSession: false, user: null, pathname: '/login' }),
    { kind: 'auth', redirectTo: null }
  );

  assert.deepEqual(
    resolveAuthRoute({ restoringSession: false, user: null, pathname: '/signup' }),
    { kind: 'auth', redirectTo: null }
  );

  assert.deepEqual(
    resolveAuthRoute({ restoringSession: false, user: null, pathname: '/verify-email' }),
    { kind: 'auth', redirectTo: null }
  );

  for (const pathname of ['/stats', '/logs', '/categories', '/tags', '/settings', '/exports', MANDATORY_PASSWORD_CHANGE_PATH]) {
    assert.deepEqual(
      resolveAuthRoute({ restoringSession: false, user: null, pathname }),
      { kind: 'auth', redirectTo: '/' }
    );
  }
});

test('existing user with must_change_password = false can access dashboard and stats normally', () => {
  const normalUser: UserSession = {
    id: '11111111-1111-4111-8111-111111111111',
    username: 'existing_user',
    must_change_password: false,
  };

  assert.deepEqual(
    resolveAuthRoute({ restoringSession: false, user: normalUser, pathname: '/' }),
    { kind: 'workspace', tab: 'logs', redirectTo: null }
  );

  assert.deepEqual(
    resolveAuthRoute({ restoringSession: false, user: normalUser, pathname: '/stats' }),
    { kind: 'workspace', tab: 'stats', redirectTo: null }
  );

  // Visiting /change-password or /login after password change redirects back to /
  assert.deepEqual(
    resolveAuthRoute({ restoringSession: false, user: normalUser, pathname: MANDATORY_PASSWORD_CHANGE_PATH }),
    { kind: 'workspace', tab: 'logs', redirectTo: '/' }
  );
  assert.deepEqual(
    resolveAuthRoute({ restoringSession: false, user: normalUser, pathname: '/login' }),
    { kind: 'workspace', tab: 'logs', redirectTo: '/' }
  );
  assert.deepEqual(
    resolveAuthRoute({ restoringSession: false, user: normalUser, pathname: '/signup' }),
    { kind: 'workspace', tab: 'logs', redirectTo: '/' }
  );
  assert.deepEqual(
    resolveAuthRoute({ restoringSession: false, user: normalUser, pathname: '/verify-email' }),
    { kind: 'workspace', tab: 'logs', redirectTo: '/' }
  );
});

test('user with must_change_password = true is forced to /change-password on every protected route and refresh', () => {
  const flaggedUser: UserSession = {
    id: '22222222-2222-4222-8222-222222222222',
    username: 'manual_user',
    must_change_password: true,
  };

  for (const pathname of PROTECTED_ROUTES) {
    assert.deepEqual(
      resolveAuthRoute({ restoringSession: false, user: flaggedUser, pathname }),
      {
        kind: 'mandatory_password_change',
        redirectTo: MANDATORY_PASSWORD_CHANGE_PATH,
      }
    );
  }

  assert.deepEqual(
    resolveAuthRoute({
      restoringSession: false,
      user: flaggedUser,
      pathname: MANDATORY_PASSWORD_CHANGE_PATH,
    }),
    {
      kind: 'mandatory_password_change',
      redirectTo: null,
    }
  );
});

test('transitioning must_change_password from true to false unlocks the dashboard without losing the session', () => {
  const flaggedUser: UserSession = {
    id: '33333333-3333-4333-8333-333333333333',
    username: 'manual_user',
    must_change_password: true,
  };

  // Simulates refresh or browser back button onto /stats while still flagged
  assert.deepEqual(
    resolveAuthRoute({ restoringSession: false, user: flaggedUser, pathname: '/stats' }),
    { kind: 'mandatory_password_change', redirectTo: MANDATORY_PASSWORD_CHANGE_PATH }
  );

  // Simulates successful password change updating user state
  const unlockedUser: UserSession = { ...flaggedUser, must_change_password: false };
  assert.deepEqual(
    resolveAuthRoute({
      restoringSession: false,
      user: unlockedUser,
      pathname: MANDATORY_PASSWORD_CHANGE_PATH,
    }),
    { kind: 'workspace', tab: 'logs', redirectTo: '/' }
  );

  // Subsequent navigation to dashboard & stats works normally
  assert.deepEqual(
    resolveAuthRoute({ restoringSession: false, user: unlockedUser, pathname: '/' }),
    { kind: 'workspace', tab: 'logs', redirectTo: null }
  );
  assert.deepEqual(
    resolveAuthRoute({ restoringSession: false, user: unlockedUser, pathname: '/stats' }),
    { kind: 'workspace', tab: 'stats', redirectTo: null }
  );
});
