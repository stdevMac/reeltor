import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { signIn } from '@/auth';
import { authErrorType } from '@/lib/auth-error-type';
import { sanitizeCallbackUrl } from '@/lib/callback-url';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import { APP_BTN_SECONDARY, APP_INPUT } from '@/components/app-chrome';
import { SubmitButton } from './submit-button';
import {
  CredentialsRegisterForm,
  CredentialsSignInForm,
} from './credentials-auth-form';

type Mode = 'sign-in' | 'sign-up';

function GoogleMark() {
  return (
    <svg viewBox="0 0 18 18" aria-hidden="true" className="h-[18px] w-[18px]">
      <path
        fill="#4285F4"
        d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z"
      />
      <path
        fill="#34A853"
        d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z"
      />
      <path
        fill="#FBBC05"
        d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33Z"
      />
      <path
        fill="#EA4335"
        d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.42 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z"
      />
    </svg>
  );
}

const AUTH_ERROR_KEYS = [
  'Verification',
  'AccessDenied',
  'OAuthAccountNotLinked',
  'GoogleAddressChanged',
  'Configuration',
  'Default',
] as const;
type AuthErrorKey = (typeof AUTH_ERROR_KEYS)[number];

function authErrorKey(code: string | undefined): AuthErrorKey | null {
  if (!code) return null;
  return (AUTH_ERROR_KEYS as readonly string[]).includes(code)
    ? (code as AuthErrorKey)
    : 'Default';
}

export async function AuthForm({
  locale,
  mode,
  callbackUrl,
  inviteCode,
  teamInvite,
  error,
}: {
  locale: string;
  mode: Mode;
  priceId?: string;
  intent?: string;
  callbackUrl?: string;
  inviteCode?: string;
  teamInvite?: { token: string; email: string };
  error?: string;
}) {
  const [t, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'auth' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);

  const isSignUp = mode === 'sign-up';
  const ns = isSignUp ? 'signUp' : 'signIn';
  const errorKey = authErrorKey(error);
  const brand = instance.productName || 'Realtor';

  const safeCallback = sanitizeCallbackUrl(callbackUrl);
  const qs = safeCallback ? `?callbackUrl=${encodeURIComponent(safeCallback)}` : '';
  const callbackTarget = safeCallback ?? `/${locale}/app`;
  const altHref = `/${locale}/${isSignUp ? 'sign-in' : 'register'}${qs}`;

  const showGoogle = instance.authProviders.google;
  const showMagicLink = instance.authProviders.email;
  // On /register, only offer Google OAuth / Magic-Link when open self-signup is active;
  // in invite-only or closed mode, new accounts must go through the invite code flow.
  const showAltProviders =
    (!isSignUp || instance.registrationMode === 'open') &&
    (showGoogle || showMagicLink);

  return (
    <div className="fade-up flex w-full max-w-[400px] flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="font-display text-2xl font-medium leading-tight tracking-tight text-neutral-50 md:text-3xl">
          {t(`${ns}.title` as 'signUp.title')}
        </h1>
        <p className="text-base leading-relaxed text-neutral-400">
          {t(`${ns}.subtitle` as 'signUp.subtitle')}
        </p>
      </header>

      {errorKey && (
        <div
          role="alert"
          className="rounded-xl border border-rose-300/25 bg-rose-400/[0.08] px-4 py-3 text-sm leading-relaxed text-rose-100"
        >
          {t(`error.${errorKey}` as 'error.Default')}
        </div>
      )}

      {/* Always-available Email + Password form (or Register / Closed state) */}
      {isSignUp ? (
        <CredentialsRegisterForm
          locale={locale}
          callbackUrl={callbackTarget}
          registrationMode={instance.registrationMode}
          initialInviteCode={inviteCode ?? ''}
          teamInvite={teamInvite}
        />
      ) : (
        <CredentialsSignInForm locale={locale} callbackUrl={callbackTarget} />
      )}

      {showAltProviders && (
        <>
          <div className="flex items-center gap-4 text-xs font-medium text-neutral-400">
            <span className="h-px flex-1 bg-white/[0.08]" />
            {t('dividerOr')}
            <span className="h-px flex-1 bg-white/[0.08]" />
          </div>

          {showGoogle && (
            <form
              action={async () => {
                'use server';
                try {
                  await signIn('google', { redirectTo: callbackTarget });
                } catch (err) {
                  const type = authErrorType(err);
                  if (!type) throw err;
                  redirect(`/${locale}/sign-in?error=${encodeURIComponent(type)}`);
                }
              }}
            >
              <SubmitButton
                pendingLabel={t('googlePending')}
                className="inline-flex min-h-11 w-full items-center justify-center gap-3 rounded-lg bg-white px-4 py-2.5 text-sm font-medium text-neutral-900 transition-colors duration-150 ease-out hover:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:cursor-not-allowed disabled:opacity-60"
              >
                <GoogleMark />
                {t('googleCta')}
              </SubmitButton>
            </form>
          )}

          {showMagicLink && (
            <form
              action={async (formData) => {
                'use server';
                const rawEmail = formData.get('email');
                const email = typeof rawEmail === 'string' ? rawEmail.trim() : '';
                if (!email) return;
                const rawRedirect = formData.get('redirectTo');
                const safeRedirect =
                  sanitizeCallbackUrl(
                    typeof rawRedirect === 'string' ? rawRedirect : undefined,
                  ) ?? callbackTarget;
                try {
                  await signIn('resend', { email, redirectTo: safeRedirect });
                } catch (err) {
                  // e.g. AccessDenied for an unknown email on an invite-only
                  // instance. Unhandled, it would replace the page with a crash.
                  const type = authErrorType(err);
                  if (!type) throw err;
                  redirect(`/${locale}/sign-in?error=${encodeURIComponent(type)}`);
                }
              }}
              className="flex flex-col gap-2"
            >
              <input type="hidden" name="redirectTo" value={callbackTarget} />
              <label
                htmlFor="magic-email"
                className="text-sm font-medium text-neutral-300"
              >
                {t('emailLabel')}
              </label>
              <input
                id="magic-email"
                type="email"
                name="email"
                required
                autoComplete="email"
                placeholder={t('emailPlaceholder')}
                className={`${APP_INPUT} py-2.5`}
              />
              <SubmitButton
                pendingLabel={t('magicPending')}
                className={`${APP_BTN_SECONDARY} w-full min-h-11`}
              >
                {t('magicCta')}
              </SubmitButton>
            </form>
          )}
        </>
      )}

      <p className="border-t border-white/[0.06] pt-5 text-sm text-neutral-400">
        {t(`${ns}.altPrompt` as 'signUp.altPrompt', { brand })}{' '}
        <Link
          href={altHref}
          className="inline-flex min-h-10 items-center font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100"
        >
          {t(`${ns}.altCta` as 'signUp.altCta')}
        </Link>
      </p>
    </div>
  );
}
