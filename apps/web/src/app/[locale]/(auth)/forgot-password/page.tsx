import Link from 'next/link';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { getInstanceConfig } from '@/lib/instance-config';
import { ForgotPasswordForm } from '../_components/credentials-auth-form';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'auth.forgotPassword' });
  return { title: t('title') };
}

export default async function ForgotPasswordPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const [t, tAuth, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'auth.forgotPassword' }),
    getTranslations({ locale, namespace: 'auth' }),
    getInstanceConfig().catch(() => null),
  ]);

  const emailOn = instance?.authProviders.email ?? true;

  return (
    <div className="fade-up flex w-full max-w-[400px] flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="font-display text-2xl font-medium leading-tight tracking-tight text-neutral-50 md:text-3xl">
          {t('title')}
        </h1>
        <p className="text-base leading-relaxed text-neutral-400">
          {t(emailOn ? 'subtitle' : 'subtitleNoEmail')}
        </p>
      </header>

      <ForgotPasswordForm locale={locale} emailOn={emailOn} />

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
