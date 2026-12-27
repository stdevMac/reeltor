import Link from 'next/link';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ResetPasswordForm } from '../_components/credentials-auth-form';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'auth.resetPassword' });
  return { title: t('title') };
}

export default async function ResetPasswordPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ token?: string }>;
}) {
  const { locale } = await params;
  const { token } = await searchParams;
  setRequestLocale(locale);
  const [t, tAuth] = await Promise.all([
    getTranslations({ locale, namespace: 'auth.resetPassword' }),
    getTranslations({ locale, namespace: 'auth' }),
  ]);

  return (
    <div className="fade-up flex w-full max-w-[400px] flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="font-display text-2xl font-medium leading-tight tracking-tight text-neutral-50 md:text-3xl">
          {t('title')}
        </h1>
        <p className="text-base leading-relaxed text-neutral-400">
          {t('subtitle')}
        </p>
      </header>

      <ResetPasswordForm locale={locale} token={token ?? ''} />

      <p className="border-t border-white/[0.06] pt-5 text-sm text-neutral-400">
        <Link
          href={`/${locale}/sign-in`}
          className="inline-flex min-h-10 items-center font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100"
        >
          {tAuth('credentials.backToSignIn')}
        </Link>
      </p>
    </div>
  );
}
