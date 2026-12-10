import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { ArrowLeft } from '@phosphor-icons/react/dist/ssr';

/**
 * Branded, localized "check your email" page.
 *
 * Auth.js redirects magic-link submits to `pages.verifyRequest` (configured
 * as `/sign-in/check-email` in auth.config). next-intl middleware locale-
 * prefixes bare `/sign-in/*` the same way it does `pages.signIn: '/sign-in'`,
 * so an es-AR agent lands on `/es-AR/sign-in/check-email` instead of the
 * unbranded English default at `/api/auth/verify-request`.
 *
 * Sits under `(auth)/sign-in/` so it inherits the split-screen auth chrome
 * and wins over the optional catch-all `[[...sign-in]]` for this path.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'auth.checkEmail' });
  return { title: t('title') };
}

export default async function CheckEmailPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'auth.checkEmail' });
  const tCommon = await getTranslations({ locale, namespace: 'common' });
  const signInHref = `/${locale}/sign-in`;

  return (
    <div className="fade-up flex w-full max-w-[400px] flex-col gap-7">
      <header className="flex flex-col gap-2">
        <h1 className="font-display text-2xl font-medium leading-tight tracking-tight text-neutral-50 md:text-3xl">
          {t('title')}
        </h1>
        <p className="text-base leading-relaxed text-neutral-400">
          {t('body')}
        </p>
      </header>

      <p className="rounded-xl border border-white/[0.08] bg-surface-elevated px-4 py-3 text-sm leading-relaxed text-neutral-300">
        {t('resendHint')}
      </p>

      <p className="border-t border-white/[0.06] pt-6 text-sm text-neutral-400">
        <Link
          href={signInHref}
          className="-my-2 inline-flex min-h-10 items-center gap-1.5 font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100"
        >
          <ArrowLeft size={14} weight="bold" aria-hidden="true" />
          {tCommon('signIn')}
        </Link>
      </p>
    </div>
  );
}
