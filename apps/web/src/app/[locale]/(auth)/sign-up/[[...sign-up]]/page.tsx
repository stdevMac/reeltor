import { getTranslations } from 'next-intl/server';
import { AuthForm } from '../../_components/auth-form';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'auth.signUp' });
  return { title: t('title') };
}

export default async function SignUpPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{
    priceId?: string;
    intent?: string;
    callbackUrl?: string;
    invite?: string;
    code?: string;
    error?: string;
  }>;
}) {
  const { locale } = await params;
  const { callbackUrl, invite, code, error } = await searchParams;
  return (
    <AuthForm
      locale={locale}
      mode="sign-up"
      callbackUrl={callbackUrl}
      inviteCode={invite ?? code}
      error={error}
    />
  );
}
