import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { getSetting, getSettings, isSettingsLocked, needsInitialSetup } from '@reeltor/db';
import { SetupWizard } from './_components/setup-wizard';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'setup' });
  const brand = (await getSetting('PRODUCT_NAME').catch(() => undefined)) ?? 'Realtor';
  return {
    title: { absolute: t('metaTitle', { brand }) },
    robots: { index: false, follow: false },
    alternates: { canonical: null },
  };
}

export default async function SetupPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const needed = await needsInitialSetup().catch(() => false);
  if (!needed) {
    redirect(`/${locale}/app`);
  }

  const defaults = await getSettings([
    'PRODUCT_NAME',
    'COMPANY_NAME',
    'BRAND_COLOR',
    'LOGO_URL',
  ]).catch(() => ({} as Record<string, string | undefined>));

  return (
    <main className="min-h-[100dvh] bg-canvas text-neutral-100">
      <div className="mx-auto max-w-[680px] px-6 py-12 md:py-16">
        <SetupWizard
          locale={locale}
          settingsLocked={isSettingsLocked()}
          defaults={{
            productName: defaults.PRODUCT_NAME ?? 'Realtor',
            companyName: defaults.COMPANY_NAME ?? '',
            brandColor: defaults.BRAND_COLOR ?? '#d4b896',
            logoUrl: defaults.LOGO_URL ?? '',
          }}
        />
      </div>
    </main>
  );
}
