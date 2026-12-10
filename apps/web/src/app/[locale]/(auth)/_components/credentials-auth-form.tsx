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
    <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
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
        <label htmlFor="cred-password" className="text-sm font-medium text-neutral-300">
          {t('passwordLabel')}
        </label>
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
}: {
  locale: string;
  callbackUrl: string;
  registrationMode: RegistrationMode;
  initialInviteCode?: string;
}) {
  const router = useRouter();
  const t = useTranslations('auth');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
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
  const needsInvite = registrationMode === 'invite';

  function mapRegisterError(code?: string, message?: string): string {
    if (message && !/^[a-z0-9_]+$/.test(message)) return message;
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
          locale: normalizedLocale,
        }),
      });

      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          message?: string;
        };
        setError(mapRegisterError(data.error, data.message));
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
    <form onSubmit={onSubmit} className="flex flex-col gap-3.5">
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
