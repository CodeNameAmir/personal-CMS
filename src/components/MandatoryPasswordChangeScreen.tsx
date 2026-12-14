import React, { useState } from 'react';
import { Eye, EyeOff, KeyRound, Languages, Lock, LogOut, Moon, ShieldCheck, Sun } from 'lucide-react';
import { changePassword, restoreSession } from '../api/client';
import { getTranslator } from '../i18n/translations';
import type { Language, ThemeId, UserSession } from '../types/logbook';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../utils/logFormatters';
import { BrandLogo } from './BrandLogo';

interface MandatoryPasswordChangeScreenProps {
  user: UserSession;
  theme: ThemeId;
  lang: Language;
  onChangeTheme: (theme: ThemeId) => void;
  onChangeLang: (lang: Language) => void;
  onPasswordChanged: (updatedUser: UserSession) => void;
  onLogout: () => Promise<void> | void;
}

export const MandatoryPasswordChangeScreen: React.FC<MandatoryPasswordChangeScreenProps> = ({
  user,
  theme,
  lang,
  onChangeTheme,
  onChangeLang,
  onPasswordChanged,
  onLogout,
}) => {
  const t = getTranslator(lang);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (!currentPassword) {
      setErrorMsg(t('currentPasswordRequired'));
      return;
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setErrorMsg(t('passwordMinLength'));
      return;
    }
    if (newPassword.length > MAX_PASSWORD_LENGTH) {
      setErrorMsg(t('passwordMaxLength'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg(t('passwordMismatch'));
      return;
    }

    setSubmitting(true);
    try {
      const res = await changePassword(currentPassword, newPassword);
      const nextUser =
        res.user ??
        (await restoreSession()) ?? {
          id: user.id,
          username: user.username,
          must_change_password: false,
        };
      onPasswordChanged({
        ...nextUser,
        must_change_password: Boolean(nextUser.must_change_password),
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update password.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await onLogout();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col justify-between bg-[var(--bg-canvas)] text-[var(--text-primary)] px-4 py-6">
      <header className="w-full max-w-5xl mx-auto flex items-center justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <BrandLogo size={30} />
          <span className="text-lg font-semibold tracking-tight">{t('appName')}</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onChangeLang(lang === 'en' ? 'fa' : 'en')}
            aria-label="Toggle language"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] transition-colors whitespace-nowrap"
          >
            <Languages className="w-3.5 h-3.5" />
            <span>{lang === 'en' ? 'فارسی' : 'English'}</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeTheme(theme === 'light' ? 'dark' : 'light')}
            aria-label="Toggle color theme"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] transition-colors whitespace-nowrap"
          >
            {theme === 'light' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
            <span>{theme === 'light' ? t('themeDark') : t('themeLight')}</span>
          </button>

          <button
            type="button"
            disabled={signingOut || submitting}
            onClick={handleSignOut}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-red-400 hover:bg-red-500/10 hover:border-red-500/30 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{t('signOut')}</span>
          </button>
        </div>
      </header>

      <main className="w-full max-w-[420px] mx-auto my-8">
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-7">
          <div className="mb-5 flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs">
            <span className="text-[var(--text-muted)]">{t('signedInAs')}</span>
            <span className="font-medium font-mono text-[var(--text-primary)] truncate">{user.username}</span>
          </div>

          <div className="mb-6">
            <div className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400 mb-2">
              <KeyRound className="w-3.5 h-3.5 shrink-0" />
              <span>{t('forcedPwRequiredNotice')}</span>
            </div>
            <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
              {t('forcedPwTitle')}
            </h1>
            <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
              {t('forcedPwSubtitle')}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="forced-cp-current" className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                {t('currentPassword')}
              </label>
              <div className="relative">
                <input
                  id="forced-cp-current"
                  type={showCurrent ? 'text' : 'password'}
                  dir={currentPassword ? 'ltr' : lang === 'fa' ? 'rtl' : 'ltr'}
                  autoComplete="current-password"
                  maxLength={MAX_PASSWORD_LENGTH}
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3.5 py-2.5 pe-10 text-sm rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowCurrent((v) => !v)}
                  aria-label={showCurrent ? t('hidePassword') : t('showPassword')}
                  className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  {showCurrent ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="forced-cp-new" className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                {t('newPassword')}
              </label>
              <div className="relative">
                <input
                  id="forced-cp-new"
                  type={showNew ? 'text' : 'password'}
                  dir={newPassword ? 'ltr' : lang === 'fa' ? 'rtl' : 'ltr'}
                  autoComplete="new-password"
                  minLength={MIN_PASSWORD_LENGTH}
                  maxLength={MAX_PASSWORD_LENGTH}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder={t('passwordPlaceholder')}
                  className="w-full px-3.5 py-2.5 pe-10 text-sm rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowNew((v) => !v)}
                  aria-label={showNew ? t('hidePassword') : t('showPassword')}
                  className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="forced-cp-confirm" className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                {t('confirmPassword')}
              </label>
              <div className="relative">
                <input
                  id="forced-cp-confirm"
                  type={showConfirm ? 'text' : 'password'}
                  dir={confirmPassword ? 'ltr' : lang === 'fa' ? 'rtl' : 'ltr'}
                  autoComplete="new-password"
                  minLength={MIN_PASSWORD_LENGTH}
                  maxLength={MAX_PASSWORD_LENGTH}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={t('passwordPlaceholder')}
                  className="w-full px-3.5 py-2.5 pe-10 text-sm rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowConfirm((v) => !v)}
                  aria-label={showConfirm ? t('hidePassword') : t('showPassword')}
                  className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  {showConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="px-3.5 py-2.5 rounded-lg text-xs font-medium bg-red-500/10 border border-red-500/30 text-red-400"
              >
                {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 rounded-lg text-sm font-medium text-white bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 transition-colors flex items-center justify-center gap-2"
            >
              <Lock className="w-4 h-4" />
              <span>{submitting ? t('updating') : t('updatePassword')}</span>
            </button>
          </form>
        </div>
      </main>

      <footer className="w-full max-w-5xl mx-auto flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
        <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
        <span>{t('forcedPwFooter')}</span>
      </footer>
    </div>
  );
};
