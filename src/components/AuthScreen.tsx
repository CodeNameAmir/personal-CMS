import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  MailCheck,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
  UserPlus,
} from 'lucide-react';
import {
  ApiError,
  clearPendingSignupCredentials,
  DEFAULT_TURNSTILE_SITE_KEY,
  fetchConfig,
  fetchSupabaseSchema,
  getPendingSignupPasswordForEmail,
  isProviderConfigured,
  login,
  publicSignup,
  resendVerificationOtp,
  setPendingSignupCredentials,
  verifyEmailOtp,
} from '../api/client';
import type { AppConfig, CloudProviderId, Language, ThemeId, UserSession } from '../types/logbook';
import {
  CLOUD_PROVIDER_IDS,
  getMissingConfigMessage,
  getProviderDisplayName,
} from '../utils/cloudProvider';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../utils/logFormatters';
import { BrandLogo } from './BrandLogo';
import { TurnstileWidget, type TurnstileWidgetHandle } from './TurnstileWidget';

type AuthView = 'login' | 'signup' | 'verify';
type NoticeKind = 'info' | 'success' | 'warning' | 'error';

interface NoticeState {
  kind: NoticeKind;
  message: string;
}

const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const RESEND_COOLDOWN_SECONDS = 60;

function pathToAuthView(pathname?: string): AuthView {
  if (pathname === '/signup') return 'signup';
  if (pathname === '/verify-email') return 'verify';
  return 'login';
}

function authViewToPath(view: AuthView): string {
  if (view === 'signup') return '/signup';
  if (view === 'verify') return '/verify-email';
  return '/login';
}

function noticeClasses(kind: NoticeKind): string {
  if (kind === 'success') {
    return 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400';
  }
  if (kind === 'warning') {
    return 'bg-amber-500/10 border-amber-500/30 text-amber-300';
  }
  if (kind === 'info') {
    return 'bg-[var(--bg-canvas)] border-[var(--border-strong)] text-[var(--text-secondary)]';
  }
  return 'bg-red-500/10 border-red-500/30 text-red-400';
}

interface AuthScreenProps {
  theme: ThemeId;
  lang: Language;
  provider: CloudProviderId;
  onChangeProvider: (provider: CloudProviderId) => void;
  initialPath?: string;
  onNavigate?: (path: string, replace?: boolean) => void;
  onChangeTheme: (theme: ThemeId) => void;
  onChangeLang: (lang: Language) => void;
  onAuthenticated: (user: UserSession) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  theme,
  provider,
  onChangeProvider,
  initialPath,
  onNavigate,
  onChangeTheme,
  onAuthenticated,
}) => {
  const [view, setView] = useState<AuthView>(() => pathToAuthView(initialPath));
  const [config, setConfig] = useState<AppConfig | null>(null);

  // Login fields
  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);

  // Signup fields
  const [signupEmail, setSignupEmail] = useState('');
  const [signupUsername, setSignupUsername] = useState('');
  const [signupPassword, setSignupPassword] = useState('');
  const [showSignupPassword, setShowSignupPassword] = useState(false);
  const [signupTurnstileToken, setSignupTurnstileToken] = useState<string | null>(null);
  const [signupTurnstileError, setSignupTurnstileError] = useState<string | null>(null);
  const signupTurnstileRef = useRef<TurnstileWidgetHandle>(null);

  // Verify email fields
  const [verifyEmail, setVerifyEmail] = useState('');
  const [verifyCode, setVerifyCode] = useState('');
  const [otpLocked, setOtpLocked] = useState(false);
  const [otpExpired, setOtpExpired] = useState(false);
  const [resendTurnstileToken, setResendTurnstileToken] = useState<string | null>(null);
  const [resendTurnstileError, setResendTurnstileError] = useState<string | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resending, setResending] = useState(false);
  const [resendNotice, setResendNotice] = useState<NoticeState | null>(null);
  const resendTurnstileRef = useRef<TurnstileWidgetHandle>(null);
  const verifyCodeInputRef = useRef<HTMLInputElement>(null);

  // Shared UI status
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [schemaMissing, setSchemaMissing] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);

  const turnstileSiteKey = config?.turnstileSiteKey || DEFAULT_TURNSTILE_SITE_KEY;
  const turnstileTheme: 'light' | 'dark' = theme === 'light' ? 'light' : 'dark';

  useEffect(() => {
    fetchConfig()
      .then(setConfig)
      .catch(() => {});
  }, []);

  // Ensure any transient signup password is cleared when leaving AuthScreen
  useEffect(() => {
    return () => {
      clearPendingSignupCredentials();
    };
  }, []);

  // Sync browser back/forward path changes into the active auth view
  useEffect(() => {
    if (!initialPath) return;
    const nextView = pathToAuthView(initialPath);
    setView((current) => {
      if (current === nextView) return current;
      clearPendingSignupCredentials();
      setNotice(null);
      setResendNotice(null);
      setSchemaMissing(false);
      setLoginPassword('');
      setSignupPassword('');
      setSignupTurnstileToken(null);
      setSignupTurnstileError(null);
      setResendTurnstileToken(null);
      setResendTurnstileError(null);
      return nextView;
    });
  }, [initialPath]);

  // 60-second client-side resend cooldown ticker
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  const switchView = useCallback(
    (
      nextView: AuthView,
      options: {
        preservePendingPassword?: boolean;
        prefillEmail?: string;
        nextNotice?: NoticeState | null;
      } = {}
    ) => {
      if (!options.preservePendingPassword) {
        clearPendingSignupCredentials();
      }

      setNotice(options.nextNotice ?? null);
      setResendNotice(null);
      setSchemaMissing(false);
      setLoginPassword('');
      setSignupPassword('');
      setShowLoginPassword(false);
      setShowSignupPassword(false);
      setSignupTurnstileToken(null);
      setSignupTurnstileError(null);
      setResendTurnstileToken(null);
      setResendTurnstileError(null);

      if (nextView === 'verify') {
        setVerifyCode('');
        setOtpLocked(false);
        setOtpExpired(false);
        if (options.prefillEmail !== undefined) {
          setVerifyEmail(options.prefillEmail);
        }
      }

      if (nextView === 'login' && options.prefillEmail !== undefined) {
        setLoginIdentifier(options.prefillEmail);
      }

      setView(nextView);
      onNavigate?.(authViewToPath(nextView));
    },
    [onNavigate]
  );

  const handleProviderSwitch = useCallback(
    (nextProvider: CloudProviderId) => {
      if (nextProvider === provider) return;
      clearPendingSignupCredentials();
      setNotice(null);
      setResendNotice(null);
      setSchemaMissing(false);
      setLoginPassword('');
      setSignupPassword('');
      setShowLoginPassword(false);
      setShowSignupPassword(false);
      setVerifyCode('');
      setOtpLocked(false);
      setOtpExpired(false);
      setResendCooldown(0);
      setSignupTurnstileToken(null);
      setSignupTurnstileError(null);
      setResendTurnstileToken(null);
      setResendTurnstileError(null);
      signupTurnstileRef.current?.reset();
      resendTurnstileRef.current?.reset();
      onChangeProvider(nextProvider);
    },
    [onChangeProvider, provider]
  );

  const handleCopySql = async () => {
    try {
      const res = await fetchSupabaseSchema();
      await navigator.clipboard.writeText(res.sql);
      setCopiedSql(true);
      window.setTimeout(() => setCopiedSql(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setSchemaMissing(false);

    const trimmedIdentifier = loginIdentifier.trim().toLowerCase();
    if (!trimmedIdentifier || !loginPassword) {
      setNotice({ kind: 'error', message: 'Please enter both username or email and password.' });
      return;
    }

    if (loginPassword.length > MAX_PASSWORD_LENGTH) {
      setNotice({
        kind: 'error',
        message: `Password must be at most ${MAX_PASSWORD_LENGTH} characters.`,
      });
      return;
    }

    const activeConfig = config || (await fetchConfig().catch(() => null));
    if (!activeConfig || !isProviderConfigured(activeConfig, provider)) {
      setNotice({
        kind: 'error',
        message: getMissingConfigMessage(provider),
      });
      return;
    }

    setSubmitting(true);
    try {
      const res = await login({ username: trimmedIdentifier, password: loginPassword });
      clearPendingSignupCredentials();
      setLoginPassword('');
      onAuthenticated(res.user);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EMAIL_NOT_VERIFIED') {
        const prefill = trimmedIdentifier.includes('@') ? trimmedIdentifier : '';
        switchView('verify', {
          preservePendingPassword: false,
          prefillEmail: prefill,
          nextNotice: {
            kind: 'warning',
            message:
              err.message ||
              'Your email address has not been verified yet. Enter your 6-digit verification code or request a new one below.',
          },
        });
        return;
      }

      if (err instanceof ApiError && err.code === 'SCHEMA_MISSING') {
        setSchemaMissing(true);
      }

      setNotice({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Sign in failed. Please try again.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setSchemaMissing(false);

    const normalizedEmail = signupEmail.trim().toLowerCase();
    const normalizedUsername = signupUsername.trim().toLowerCase();

    if (!normalizedEmail || !normalizedUsername || !signupPassword) {
      setNotice({ kind: 'error', message: 'Please fill in email, username, and password.' });
      return;
    }

    if (!normalizedEmail.includes('@') || normalizedEmail.length > 254) {
      setNotice({ kind: 'error', message: 'Please enter a valid email address.' });
      return;
    }

    if (!USERNAME_PATTERN.test(normalizedUsername)) {
      setNotice({
        kind: 'error',
        message:
          'Username must be 2-64 characters using lowercase letters, numbers, dots, underscores, or hyphens.',
      });
      return;
    }

    if (signupPassword.length < MIN_PASSWORD_LENGTH) {
      setNotice({
        kind: 'error',
        message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
      });
      return;
    }

    if (signupPassword.length > MAX_PASSWORD_LENGTH) {
      setNotice({
        kind: 'error',
        message: `Password must be at most ${MAX_PASSWORD_LENGTH} characters.`,
      });
      return;
    }

    if (!signupTurnstileToken) {
      setNotice({
        kind: 'error',
        message: 'Please complete the security verification challenge.',
      });
      return;
    }

    const activeConfig = config || (await fetchConfig().catch(() => null));
    if (!activeConfig || !isProviderConfigured(activeConfig, provider)) {
      setNotice({
        kind: 'error',
        message: getMissingConfigMessage(provider),
      });
      return;
    }

    setSubmitting(true);
    try {
      const result = await publicSignup({
        email: normalizedEmail,
        username: normalizedUsername,
        password: signupPassword,
        turnstileToken: signupTurnstileToken,
      });

      // Keep signup password strictly in transient JS memory for immediate auto-login after OTP verification
      setPendingSignupCredentials(result.email, signupPassword, provider);
      setSignupPassword('');

      switchView('verify', {
        preservePendingPassword: true,
        prefillEmail: result.email,
        nextNotice: {
          kind: result.status === 'email_delivery_failed' ? 'warning' : 'success',
          message: result.message,
        },
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Unable to create account. Please try again.',
      });
      signupTurnstileRef.current?.reset();
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setResendNotice(null);

    const normalizedEmail = verifyEmail.trim().toLowerCase();
    const cleanedCode = verifyCode.replace(/\D/g, '').slice(0, 6);

    if (!normalizedEmail || !normalizedEmail.includes('@')) {
      setNotice({ kind: 'error', message: 'Please enter a valid email address.' });
      return;
    }

    if (cleanedCode.length !== 6) {
      setNotice({ kind: 'error', message: 'Please enter the 6-digit verification code.' });
      return;
    }

    const activeConfig = config || (await fetchConfig().catch(() => null));
    if (!activeConfig || !isProviderConfigured(activeConfig, provider)) {
      setNotice({
        kind: 'error',
        message: getMissingConfigMessage(provider),
      });
      return;
    }

    setSubmitting(true);
    try {
      const result = await verifyEmailOtp({ email: normalizedEmail, code: cleanedCode });

      if (result.code === 'ALREADY_VERIFIED') {
        clearPendingSignupCredentials();
        switchView('login', {
          preservePendingPassword: false,
          prefillEmail: normalizedEmail,
          nextNotice: {
            kind: 'info',
            message: result.message || 'This email address is already verified. You can sign in now.',
          },
        });
        return;
      }

      if (!result.ok) {
        if (result.code === 'OTP_LOCKED') {
          setOtpLocked(true);
          setOtpExpired(false);
        } else if (result.code === 'OTP_EXPIRED') {
          setOtpExpired(true);
        } else if (result.code === 'INVALID_OTP') {
          verifyCodeInputRef.current?.focus();
          verifyCodeInputRef.current?.select();
        }
        setNotice({
          kind: result.code === 'OTP_LOCKED' ? 'error' : 'warning',
          message: result.message || 'Verification failed. Please check your code and try again.',
        });
        return;
      }

      // Verification succeeded; attempt immediate auto-login if transient password is held in memory
      const pendingPassword = getPendingSignupPasswordForEmail(normalizedEmail, provider);
      if (pendingPassword) {
        try {
          const authRes = await login({ username: normalizedEmail, password: pendingPassword });
          onAuthenticated(authRes.user);
          return;
        } catch {
          switchView('login', {
            preservePendingPassword: false,
            prefillEmail: normalizedEmail,
            nextNotice: {
              kind: 'success',
              message:
                'Email verified successfully. Automatic sign-in could not complete, so please sign in with your password.',
            },
          });
          return;
        } finally {
          clearPendingSignupCredentials();
        }
      }

      clearPendingSignupCredentials();
      switchView('login', {
        preservePendingPassword: false,
        prefillEmail: normalizedEmail,
        nextNotice: {
          kind: 'success',
          message: result.message || 'Email verified successfully. You can now sign in.',
        },
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Unable to verify code. Please try again.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendCode = async () => {
    setResendNotice(null);

    const normalizedEmail = verifyEmail.trim().toLowerCase();
    if (!normalizedEmail || !normalizedEmail.includes('@')) {
      setResendNotice({ kind: 'error', message: 'Enter your email address above before resending.' });
      return;
    }

    if (resendCooldown > 0) {
      return;
    }

    if (!resendTurnstileToken) {
      setResendNotice({
        kind: 'error',
        message: 'Complete the security verification challenge to resend your code.',
      });
      return;
    }

    const activeConfig = config || (await fetchConfig().catch(() => null));
    if (!activeConfig || !isProviderConfigured(activeConfig, provider)) {
      setResendNotice({
        kind: 'error',
        message: getMissingConfigMessage(provider),
      });
      return;
    }

    setResending(true);
    try {
      const result = await resendVerificationOtp({
        email: normalizedEmail,
        turnstileToken: resendTurnstileToken,
      });
      setOtpLocked(false);
      setOtpExpired(false);
      setVerifyCode('');
      setResendCooldown(RESEND_COOLDOWN_SECONDS);
      setResendNotice({
        kind: 'success',
        message: result.message,
      });
    } catch (err) {
      setResendNotice({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Unable to resend verification code.',
      });
    } finally {
      setResending(false);
      resendTurnstileRef.current?.reset();
    }
  };

  return (
    <div className="min-h-screen flex flex-col justify-between bg-[var(--bg-canvas)] text-[var(--text-primary)] px-4 py-6">
      <header className="w-full max-w-5xl mx-auto flex items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <BrandLogo size={30} />
          <span className="text-lg font-semibold tracking-tight">Logbook</span>
        </div>

        <button
          type="button"
          onClick={() => onChangeTheme(theme === 'light' ? 'dark' : 'light')}
          aria-label="Toggle color theme"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] transition-colors whitespace-nowrap"
        >
          {theme === 'light' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
          <span>{theme === 'light' ? 'Dark' : 'Light'}</span>
        </button>
      </header>

      <main className="w-full max-w-[420px] mx-auto my-8">
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-7">
          <div
            role="radiogroup"
            aria-label="Cloud provider"
            className="mb-5 grid grid-cols-2 gap-1 p-1 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
          >
            {CLOUD_PROVIDER_IDS.map((providerId) => {
              const selected = provider === providerId;
              return (
                <button
                  key={providerId}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={submitting || resending}
                  onClick={() => handleProviderSwitch(providerId)}
                  className={`py-1.5 px-3 rounded-md text-xs font-medium transition-colors disabled:opacity-60 ${
                    selected
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-strong)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-transparent'
                  }`}
                >
                  {getProviderDisplayName(providerId)}
                </button>
              );
            })}
          </div>

          {view === 'login' && (
            <>
              <div className="mb-6">
                <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
                  Sign in to Logbook
                </h1>
                <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
                  Access your private log workspace.
                </p>
              </div>

              <form onSubmit={handleLoginSubmit} className="space-y-4">
                <div>
                  <label
                    htmlFor="auth-username"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
                  >
                    Username or Email
                  </label>
                  <input
                    id="auth-username"
                    type="text"
                    dir="ltr"
                    autoComplete="username"
                    maxLength={254}
                    value={loginIdentifier}
                    onChange={(e) => setLoginIdentifier(e.target.value)}
                    placeholder="username or you@example.com"
                    className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                    required
                  />
                </div>

                <div>
                  <label
                    htmlFor="auth-password"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
                  >
                    Password
                  </label>
                  <div className="relative">
                    <input
                      id="auth-password"
                      type={showLoginPassword ? 'text' : 'password'}
                      dir="ltr"
                      autoComplete="current-password"
                      maxLength={MAX_PASSWORD_LENGTH}
                      value={loginPassword}
                      onChange={(e) => setLoginPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="w-full px-3.5 py-2.5 pe-10 text-sm rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowLoginPassword((v) => !v)}
                      aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
                      className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      {showLoginPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {notice && (
                  <div
                    role="alert"
                    className={`px-3.5 py-2.5 rounded-lg text-xs font-medium border space-y-2 ${noticeClasses(notice.kind)}`}
                  >
                    <div>{notice.message}</div>
                    {schemaMissing && (
                      <button
                        type="button"
                        onClick={handleCopySql}
                        className="inline-block px-2.5 py-1 rounded bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        {copiedSql ? 'Copied' : 'Copy SQL Schema'}
                      </button>
                    )}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 px-4 rounded-lg text-sm font-medium text-white bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
                >
                  <Lock className="w-4 h-4" />
                  <span>{submitting ? 'Please wait...' : 'Sign In'}</span>
                </button>
              </form>

              <div className="mt-5 pt-4 border-t border-[var(--border-hairline)] space-y-2.5 text-center text-xs text-[var(--text-secondary)]">
                <p>
                  No account yet?{' '}
                  <button
                    type="button"
                    onClick={() => switchView('signup')}
                    className="font-medium text-[var(--accent)] hover:underline"
                  >
                    Sign Up
                  </button>
                </p>
                <p>
                  <button
                    type="button"
                    onClick={() =>
                      switchView('verify', {
                        prefillEmail: loginIdentifier.includes('@')
                          ? loginIdentifier.trim().toLowerCase()
                          : '',
                      })
                    }
                    className="text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:underline transition-colors"
                  >
                    Have a verification code?
                  </button>
                </p>
              </div>
            </>
          )}

          {view === 'signup' && (
            <>
              <div className="mb-6">
                <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
                  Create your account
                </h1>
                <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
                  Register with your email to start managing private logs.
                </p>
              </div>

              <form onSubmit={handleSignupSubmit} className="space-y-4">
                <div>
                  <label
                    htmlFor="signup-email"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
                  >
                    Email
                  </label>
                  <input
                    id="signup-email"
                    type="email"
                    dir="ltr"
                    autoComplete="email"
                    maxLength={254}
                    value={signupEmail}
                    onChange={(e) => setSignupEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                    required
                  />
                </div>

                <div>
                  <label
                    htmlFor="signup-username"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
                  >
                    Username
                  </label>
                  <input
                    id="signup-username"
                    type="text"
                    dir="ltr"
                    autoComplete="username"
                    maxLength={64}
                    value={signupUsername}
                    onChange={(e) => setSignupUsername(e.target.value)}
                    placeholder="alex.dev"
                    className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                    required
                  />
                  <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                    2-64 lowercase characters: letters, numbers, dots, underscores, or hyphens.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="signup-password"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
                  >
                    Password
                  </label>
                  <div className="relative">
                    <input
                      id="signup-password"
                      type={showSignupPassword ? 'text' : 'password'}
                      dir="ltr"
                      autoComplete="new-password"
                      minLength={MIN_PASSWORD_LENGTH}
                      maxLength={MAX_PASSWORD_LENGTH}
                      value={signupPassword}
                      onChange={(e) => setSignupPassword(e.target.value)}
                      placeholder={`Minimum ${MIN_PASSWORD_LENGTH} characters`}
                      className="w-full px-3.5 py-2.5 pe-10 text-sm rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowSignupPassword((v) => !v)}
                      aria-label={showSignupPassword ? 'Hide password' : 'Show password'}
                      className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      {showSignupPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <TurnstileWidget
                    ref={signupTurnstileRef}
                    sitekey={turnstileSiteKey}
                    theme={turnstileTheme}
                    onTokenChange={setSignupTurnstileToken}
                    onStatusError={setSignupTurnstileError}
                  />
                  {signupTurnstileError && (
                    <p className="text-[11px] text-amber-300">{signupTurnstileError}</p>
                  )}
                </div>

                {notice && (
                  <div
                    role="alert"
                    className={`px-3.5 py-2.5 rounded-lg text-xs font-medium border ${noticeClasses(notice.kind)}`}
                  >
                    {notice.message}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting || !signupTurnstileToken}
                  className="w-full py-2.5 px-4 rounded-lg text-sm font-medium text-white bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>{submitting ? 'Creating account...' : 'Sign Up'}</span>
                </button>
              </form>

              <div className="mt-5 pt-4 border-t border-[var(--border-hairline)] space-y-2.5 text-center text-xs text-[var(--text-secondary)]">
                <p>
                  Already have an account?{' '}
                  <button
                    type="button"
                    onClick={() => switchView('login')}
                    className="font-medium text-[var(--accent)] hover:underline"
                  >
                    Sign In
                  </button>
                </p>
                <p>
                  <button
                    type="button"
                    onClick={() =>
                      switchView('verify', {
                        prefillEmail: signupEmail.includes('@')
                          ? signupEmail.trim().toLowerCase()
                          : '',
                      })
                    }
                    className="text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:underline transition-colors"
                  >
                    Have a verification code?
                  </button>
                </p>
              </div>
            </>
          )}

          {view === 'verify' && (
            <>
              <div className="mb-5">
                <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
                  Verify your email
                </h1>
                <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
                  Enter the 6-digit verification code sent to your inbox.
                </p>
              </div>

              {notice && (
                <div
                  role="alert"
                  className={`mb-4 px-3.5 py-2.5 rounded-lg text-xs font-medium border flex items-start gap-2 ${noticeClasses(notice.kind)}`}
                >
                  {notice.kind === 'success' && (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  )}
                  <span>{notice.message}</span>
                </div>
              )}

              <form onSubmit={handleVerifySubmit} className="space-y-4">
                <div>
                  <label
                    htmlFor="verify-email"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
                  >
                    Email
                  </label>
                  <input
                    id="verify-email"
                    type="email"
                    dir="ltr"
                    autoComplete="email"
                    maxLength={254}
                    value={verifyEmail}
                    onChange={(e) => {
                      const nextEmail = e.target.value;
                      if (nextEmail.trim().toLowerCase() !== verifyEmail.trim().toLowerCase()) {
                        clearPendingSignupCredentials();
                      }
                      setVerifyEmail(nextEmail);
                    }}
                    placeholder="you@example.com"
                    className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                    required
                  />
                </div>

                <div>
                  <label
                    htmlFor="verify-code"
                    className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5"
                  >
                    Verification Code
                  </label>
                  <input
                    ref={verifyCodeInputRef}
                    id="verify-code"
                    type="text"
                    dir="ltr"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={verifyCode}
                    onChange={(e) => {
                      const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 6);
                      setVerifyCode(digitsOnly);
                    }}
                    placeholder="000000"
                    className="w-full px-3.5 py-2.5 text-center font-mono text-lg tracking-[0.35em] rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] placeholder:tracking-[0.35em] focus:outline-none focus:border-[var(--accent)]"
                    required
                  />
                  {(otpLocked || otpExpired) && (
                    <p className="mt-1.5 text-[11px] text-amber-300">
                      {otpLocked
                        ? 'Too many incorrect attempts. Request a new code below to continue.'
                        : 'This code has expired. Request a new code below.'}
                    </p>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={submitting || otpLocked || verifyCode.length !== 6}
                  className="w-full py-2.5 px-4 rounded-lg text-sm font-medium text-white bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
                >
                  <MailCheck className="w-4 h-4" />
                  <span>{submitting ? 'Verifying...' : 'Verify Email'}</span>
                </button>
              </form>

              <div className="mt-6 pt-5 border-t border-[var(--border-hairline)] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">
                    Need a new code?
                  </span>
                  {resendCooldown > 0 && (
                    <span className="text-xs font-mono text-[var(--text-muted)] tabular-nums">
                      Wait {resendCooldown}s
                    </span>
                  )}
                </div>

                <TurnstileWidget
                  ref={resendTurnstileRef}
                  sitekey={turnstileSiteKey}
                  theme={turnstileTheme}
                  onTokenChange={setResendTurnstileToken}
                  onStatusError={setResendTurnstileError}
                />

                {resendTurnstileError && (
                  <p className="text-[11px] text-amber-300">{resendTurnstileError}</p>
                )}

                {resendNotice && (
                  <div
                    role="status"
                    className={`px-3.5 py-2.5 rounded-lg text-xs font-medium border ${noticeClasses(resendNotice.kind)}`}
                  >
                    {resendNotice.message}
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleResendCode}
                  disabled={
                    resending ||
                    resendCooldown > 0 ||
                    !resendTurnstileToken ||
                    !verifyEmail.trim().includes('@')
                  }
                  className="w-full py-2 px-3.5 rounded-lg text-xs font-medium border border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${resending ? 'animate-spin' : ''}`} />
                  <span>
                    {resending
                      ? 'Sending code...'
                      : resendCooldown > 0
                        ? `Resend Code (${resendCooldown}s)`
                        : 'Resend Code'}
                  </span>
                </button>
              </div>

              <div className="mt-5 pt-4 border-t border-[var(--border-hairline)] flex items-center justify-between text-xs text-[var(--text-secondary)]">
                <button
                  type="button"
                  onClick={() => switchView('login', { prefillEmail: verifyEmail.trim().toLowerCase() })}
                  className="inline-flex items-center gap-1.5 hover:text-[var(--text-primary)] transition-colors"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Sign In</span>
                </button>
                <button
                  type="button"
                  onClick={() => switchView('signup')}
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:underline transition-colors"
                >
                  Create an account
                </button>
              </div>
            </>
          )}
        </div>
      </main>

      <footer className="w-full max-w-5xl mx-auto flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
        <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
        <span>Isolated per-user storage with server-verified sessions</span>
      </footer>
    </div>
  );
};
