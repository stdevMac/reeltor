import { getTranslations } from 'next-intl/server';
import { AuthForm } from '../../_components/auth-form';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'auth.signIn' });
  return { title: t('title') };
}

export default async function SignInPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{
    priceId?: string;
    intent?: string;
    callbackUrl?: string;
    /** NextAuth failure code (e.g. Verification for an expired magic link). */
    error?: string;
  }>;
}) {
  const { locale } = await params;
  const { priceId, intent, callbackUrl, error } = await searchParams;
  return (
    <AuthForm
      locale={locale}
      mode="sign-in"
      priceId={priceId}
      intent={intent}
      callbackUrl={callbackUrl}
      error={error}
    />
  );
}
