import { requireAdmin } from '@/lib/admin';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { AdminNav } from './_components/admin-nav';

export const dynamic = 'force-dynamic';
export const metadata = { robots: { index: false, follow: false } };

export default async function AdminLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireAdmin();
  const t = await getTranslations({ locale, namespace: 'admin' });

  return (
    <div className="mx-auto max-w-[1040px] px-5 py-10">
      <AdminNav
        locale={locale}
        labels={{
          overview: t('nav.overview'),
          users: t('nav.users'),
          ops: t('nav.ops'),
          funnel: t('nav.funnel'),
          attribution: t('nav.attribution'),
          audit: t('nav.audit'),
          backToApp: t('nav.backToApp'),
        }}
      />
      {children}
    </div>
  );
}
