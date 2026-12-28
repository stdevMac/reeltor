'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { signIn } from 'next-auth/react';
import { useTranslations } from 'next-intl';
import { Check, Circle, Lock } from '@phosphor-icons/react';
import { APP_BTN_PRIMARY, APP_CARD, APP_INPUT } from '@/components/app-chrome';
import type { RegistrationMode } from '@/lib/instance-config';

function checkPasswordRules(pw: string) {
  const lenOk = pw.length >= 12;
  const distinctCount = new Set(pw).size;
  const distinctOk = distinctCount >= 5;
  return { lenOk, distinctCount, distinctOk, allOk: lenOk && distinctOk };
}

export function CredentialsSignInForm({
  locale,
  callbackUrl,
}: {
  locale: string;
  callbackUrl: string;
}) {
  const router = useRouter();
  const t = useTranslations('auth');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setPending(true);
    try {
      const res = await signIn('credentials', {
        email: email.trim().toLowerCase(),
        password,
        redirect: false,
      });
      if (res?.error) {
        setError(t('credentials.invalidCredentials'));
        setPending(false);
        return;
      }
      router.replace(callbackUrl || `/${locale}/app`);
      router.refresh();
    } catch {
      setError(t('credentials.signInNetworkError'));
      setPending(false);
    }
  }

  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-3.5">
      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-300/25 bg-rose-400/[0.08] px-4 py-3 text-sm leading-relaxed text-rose-100"
        >
          {error}
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        <label htmlFor="cred-email" className="text-sm font-medium text-neutral-300">
          {t('emailLabel')}
        </label>
        <input
          id="cred-email"
          type="email"
          name="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={t('emailPlaceholder')}
          className={`${APP_INPUT} py-2.5`}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="cred-password" className="text-sm font-medium text-neutral-300">
            {t('passwordLabel')}
          </label>
          <Link
            href={`/${locale}/forgot-password`}
            className="text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100"
          >
            {t('forgotPasswordCta')}
          </Link>
        </div>
        <input
          id="cred-password"
          type="password"
          name="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={t('passwordPlaceholder')}
          className={`${APP_INPUT} py-2.5`}
        />
      </div>
      <button
        type="submit"
        disabled={pending}
        className={`${APP_BTN_PRIMARY} mt-1 min-h-11 w-full`}
      >
        {pending ? t('signingIn') : t('passwordSignInCta')}
      </button>
    </form>
  );
}

export function CredentialsRegisterForm({
  locale,
  callbackUrl,
  registrationMode,
  initialInviteCode = '',
  teamInvite,
}: {
  locale: string;
  callbackUrl: string;
  registrationMode: RegistrationMode;
  initialInviteCode?: string;
  /** Set when the visitor followed a team join link: no invite code needed. */
  teamInvite?: { token: string; email: string };
}) {
  const router = useRouter();
  const t = useTranslations('auth');
  const [name, setName] = useState('');
  const [email, setEmail] = useState(teamInvite?.email ?? '');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState(initialInviteCode);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (registrationMode === 'closed') {
    return (
      <div className={`${APP_CARD} text-center`}>
        <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-lg border border-white/[0.08] bg-surface-elevated text-neutral-300">
          <Lock size={20} />
        </div>
        <h2 className="mt-3 font-display text-lg font-medium text-neutral-100">
          {t('registrationClosedTitle')}
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-neutral-400">
          {t('registrationClosedBody')}
        </p>
        <Link
          href={`/${locale}/sign-in`}
          className={`${APP_BTN_PRIMARY} mt-5`}
        >
          {t('credentials.backToSignIn')}
        </Link>
      </div>
    );
  }

  const pwRules = checkPasswordRules(password);
  const needsInvite = registrationMode === 'invite' && !teamInvite;

  function mapRegisterError(code?: string): string {
    switch (code) {
      case 'email_already_registered':
        return t('credentials.errorEmailTaken');
      case 'rate_limited':
        return t('credentials.errorRateLimited');
      case 'invalid_input':
        return t('credentials.errorInvalidInput');
      case 'invalid_invite':
      case 'invite_invalid':
      case 'invite_expired':
      case 'invite_used':
      case 'invite_email_mismatch':
      case 'invite_required':
        return t('credentials.errorInvalidInvite');
      case 'registration_closed':
        return t('registrationClosedBody');
      case 'weak_password':
        return t('passwordPolicyHint');
      default:
        return t('credentials.registerFailed');
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setPending(true);
    try {
      const normalizedLocale =
        locale === 'es-AR' || locale === 'pt-BR' || locale === 'en' ? locale : 'en';

      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          password,
          name: name.trim() || undefined,
          inviteCode: inviteCode.trim() || undefined,
          teamInvite: teamInvite?.token,
          locale: normalizedLocale,
        }),
      });

      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        if (data.error === 'setup_required') {
          router.replace(`/${locale}/setup`);
          return;
        }
        setError(mapRegisterError(data.error));
        setPending(false);
        return;
      }

      const signInRes = await signIn('credentials', {
        email: email.trim().toLowerCase(),
        password,
        redirect: false,
      });

      if (signInRes?.error) {
        router.replace(`/${locale}/sign-in`);
        return;
      }

      router.replace(callbackUrl || `/${locale}/app`);
      router.refresh();
    } catch {
      setError(t('credentials.registerNetworkError'));
      setPending(false);
    }
  }

  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-3.5">
      {needsInvite && (
        <div className="rounded-xl border border-sand-300/20 bg-sand-300/[0.05] px-3.5 py-2.5 text-xs text-sand-100">
          {t('inviteCodeHint')}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-300/25 bg-rose-400/[0.08] px-4 py-3 text-sm leading-relaxed text-rose-100"
        >
          {error}
        </div>
      )}

      {needsInvite && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor="reg-invite" className="text-sm font-medium text-neutral-300">
            {t('inviteCodeLabel')}
          </label>
          <input
            id="reg-invite"
            type="text"
            name="inviteCode"
            required
            value={inviteCode}
            onChange={(e) => setInviteCode(e.target.value)}
            placeholder={t('inviteCodePlaceholder')}
            className={`${APP_INPUT} py-2.5 font-mono`}
          />
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <label htmlFor="reg-name" className="text-sm font-medium text-neutral-300">
          {t('nameLabel')}
        </label>
        <input
          id="reg-name"
          type="text"
          name="name"
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('namePlaceholder')}
          className={`${APP_INPUT} py-2.5`}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="reg-email" className="text-sm font-medium text-neutral-300">
          {t('emailLabel')}
        </label>
        <input
          id="reg-email"
          type="email"
          readOnly={Boolean(teamInvite)}
          name="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={t('emailPlaceholder')}
          className={`${APP_INPUT} py-2.5`}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="reg-password" className="text-sm font-medium text-neutral-300">
          {t('passwordLabel')}
        </label>
        <input
          id="reg-password"
          type="password"
          name="password"
          required
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={t('newPasswordPlaceholder')}
          className={`${APP_INPUT} py-2.5`}
        />
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs">
          <span
            className={`inline-flex items-center gap-1 ${pwRules.lenOk ? 'text-emerald-300' : 'text-neutral-400'}`}
          >
            {pwRules.lenOk ? <Check size={12} weight="bold" /> : <Circle size={10} />}
            {t('credentials.ruleLength')}
          </span>
          <span
            className={`inline-flex items-center gap-1 ${pwRules.distinctOk ? 'text-emerald-300' : 'text-neutral-400'}`}
          >
            {pwRules.distinctOk ? <Check size={12} weight="bold" /> : <Circle size={10} />}
            {t('credentials.ruleDistinct')}
          </span>
        </div>
      </div>

      <button
        type="submit"
        disabled={pending || !pwRules.allOk || (needsInvite && !inviteCode.trim())}
        className={`${APP_BTN_PRIMARY} mt-1 min-h-11 w-full`}
      >
        {pending ? t('creatingAccount') : t('passwordSignUpCta')}
      </button>
    </form>
  );
}

export function ForgotPasswordForm({
  locale,
  emailOn = true,
}: {
  locale: string;
  /** Without email the link is only in the log of the server. */
  emailOn?: boolean;
}) {
  const t = useTranslations('auth');
  const [email, setEmail] = useState('');
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setPending(true);
    try {
      const normalizedLocale =
        locale === 'es-AR' || locale === 'pt-BR' || locale === 'en' ? locale : 'en';
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          locale: normalizedLocale,
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(
          data.error === 'rate_limited'
            ? t('credentials.errorRateLimited')
            : t('forgotPassword.errorGeneric'),
        );
        setPending(false);
        return;
      }
      setSent(true);
      setPending(false);
    } catch {
      setError(t('forgotPassword.errorNetwork'));
      setPending(false);
    }
  }

  if (sent) {
    return (
      <div className={`${APP_CARD} space-y-4`}>
        <p className="text-sm leading-relaxed text-neutral-200">
          {t(emailOn ? 'forgotPassword.sentBody' : 'forgotPassword.sentBodyNoEmail')}
        </p>
        <Link
          href={`/${locale}/sign-in`}
          className={`${APP_BTN_PRIMARY} w-full`}
        >
          {t('credentials.backToSignIn')}
        </Link>
      </div>
    );
  }

  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-3.5">
      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-300/25 bg-rose-400/[0.08] px-4 py-3 text-sm leading-relaxed text-rose-100"
        >
          {error}
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        <label htmlFor="forgot-email" className="text-sm font-medium text-neutral-300">
          {t('emailLabel')}
        </label>
        <input
          id="forgot-email"
          type="email"
          name="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={t('emailPlaceholder')}
          className={`${APP_INPUT} py-2.5`}
        />
      </div>
      <button
        type="submit"
        disabled={pending}
        className={`${APP_BTN_PRIMARY} mt-1 min-h-11 w-full`}
      >
        {pending ? t('forgotPassword.sending') : t('forgotPassword.submit')}
      </button>
    </form>
  );
}

export function ResetPasswordForm({
  locale,
  token,
}: {
  locale: string;
  token: string;
}) {
  const t = useTranslations('auth');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!token) {
    return (
      <div className={`${APP_CARD} space-y-4`}>
        <p className="text-sm leading-relaxed text-rose-100">
          {t('resetPassword.errorInvalidToken')}
        </p>
        <Link
          href={`/${locale}/forgot-password`}
          className={`${APP_BTN_PRIMARY} w-full`}
        >
          {t('resetPassword.requestNewLink')}
        </Link>
      </div>
    );
  }

  if (done) {
    return (
      <div className={`${APP_CARD} space-y-4`}>
        <p className="text-sm leading-relaxed text-emerald-200">
          {t('resetPassword.successBody')}
        </p>
        <Link
          href={`/${locale}/sign-in`}
          className={`${APP_BTN_PRIMARY} w-full`}
        >
          {t('resetPassword.signInCta')}
        </Link>
      </div>
    );
  }

  const pwRules = checkPasswordRules(password);
  const mismatch = confirmPassword.length > 0 && password !== confirmPassword;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirmPassword) {
      setError(t('resetPassword.errorMismatch'));
      return;
    }
    setError(null);
    setPending(true);
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        switch (data.error) {
          case 'weak_password':
            setError(t('passwordPolicyHint'));
            break;
          case 'rate_limited':
            setError(t('credentials.errorRateLimited'));
            break;
          case 'invalid_or_expired_token':
            setError(t('resetPassword.errorInvalidToken'));
            break;
          default:
            setError(t('resetPassword.errorGeneric'));
        }
        setPending(false);
        return;
      }
      setDone(true);
      setPending(false);
    } catch {
      setError(t('resetPassword.errorNetwork'));
      setPending(false);
    }
  }

  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-3.5">
      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-300/25 bg-rose-400/[0.08] px-4 py-3 text-sm leading-relaxed text-rose-100"
        >
          {error}
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        <label htmlFor="reset-password" className="text-sm font-medium text-neutral-300">
          {t('passwordLabel')}
        </label>
        <input
          id="reset-password"
          type="password"
          name="password"
          required
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={t('newPasswordPlaceholder')}
          className={`${APP_INPUT} py-2.5`}
        />
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs">
          <span
            className={`inline-flex items-center gap-1 ${pwRules.lenOk ? 'text-emerald-300' : 'text-neutral-400'}`}
          >
            {pwRules.lenOk ? <Check size={12} weight="bold" /> : <Circle size={10} />}
            {t('credentials.ruleLength')}
          </span>
          <span
            className={`inline-flex items-center gap-1 ${pwRules.distinctOk ? 'text-emerald-300' : 'text-neutral-400'}`}
          >
            {pwRules.distinctOk ? <Check size={12} weight="bold" /> : <Circle size={10} />}
            {t('credentials.ruleDistinct')}
          </span>
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="reset-confirm-password" className="text-sm font-medium text-neutral-300">
          {t('confirmPasswordLabel')}
        </label>
        <input
          id="reset-confirm-password"
          type="password"
          name="confirmPassword"
          required
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          placeholder={t('confirmPasswordPlaceholder')}
          className={`${APP_INPUT} py-2.5`}
        />
        {mismatch && (
          <p className="text-xs text-rose-300">{t('resetPassword.errorMismatch')}</p>
        )}
      </div>
      <button
        type="submit"
        disabled={pending || !pwRules.allOk || password !== confirmPassword}
        className={`${APP_BTN_PRIMARY} mt-1 min-h-11 w-full`}
      >
        {pending ? t('resetPassword.saving') : t('resetPassword.submit')}
      </button>
    </form>
  );
}
