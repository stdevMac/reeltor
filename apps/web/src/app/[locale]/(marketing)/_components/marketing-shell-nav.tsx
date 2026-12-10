import { getTranslations } from 'next-intl/server';
import { type Locale } from '@reeltor/i18n';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import { MarketingNav } from './marketing-nav';

/**
 * The public shell nav label plumbing in ONE place.
 */
export async function MarketingShellNav({ locale }: { locale: string }) {
  const [common, nav, help, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'common' }),
    getTranslations({ locale, namespace: 'nav' }),
    getTranslations({ locale, namespace: 'help' }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const brand = instance.productName || 'Realtor';
  return (
    <MarketingNav
      labels={{
        brand: common('brand', { brand }),
        problem: help('indexTitle'),
        surfaces: 'Demo',
        pricing: '',
        compare: '',
        signIn: common('signIn'),
        ctaShort: common('signUp'),
        dashboard: nav('home'),
        toggleMenu: nav('toggleMenu'),
      }}
      logoUrl={instance.logoUrl}
      signInHref={`/${locale}/sign-in`}
      signUpHref={`/${locale}/register`}
      dashboardHref={`/${locale}/app`}
      signedIn={false}
      hydrateSession
      locale={locale as Locale}
    />
  );
}
