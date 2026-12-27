import { getTranslations } from 'next-intl/server';
import { findUsableInvitation } from '@reeltor/db';
import { sanitizeCallbackUrl } from '@/lib/callback-url';
import { AuthForm } from '../_components/auth-form';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'auth.signUp' });
  return { title: t('title') };
}

/** The invitation behind a team join link the visitor was sent here from. */
async function teamInviteFrom(callbackUrl: string | undefined) {
  const path = sanitizeCallbackUrl(callbackUrl);
  if (!path) return undefined;
  const url = new URL(path, 'http://localhost');
  const token = url.searchParams.get('token');
  if (!token || !url.pathname.endsWith('/app/team/join')) return undefined;
  const invite = await findUsableInvitation(token);
  return invite ? { token, email: invite.email } : undefined;
}

export default async function RegisterPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{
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
      teamInvite={await teamInviteFrom(callbackUrl)}
      error={error}
    />
  );
}
