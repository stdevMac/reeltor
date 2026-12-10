import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { setRequestLocale } from 'next-intl/server';
import { getSettings, isSettingsLocked, needsInitialSetup } from '@reeltor/db';
import { SetupWizard } from './_components/setup-wizard';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Setup',
  robots: { index: false, follow: false },
  alternates: { canonical: null },
};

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
    <div className="min-h-[100dvh] bg-canvas text-neutral-100">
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
    </div>
  );
}
