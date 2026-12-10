import { notFound } from 'next/navigation';
import { setRequestLocale, getTranslations } from 'next-intl/server';
import { isLocale } from '@reeltor/i18n';
import { MarketingJsonLd } from './_components/marketing-jsonld';
import { RouteMessagesProvider } from '@/components/route-messages';
import { SkipLink } from '@/components/skip-link';

export default async function MarketingLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  if (!isLocale(locale)) notFound();
  const tCommon = await getTranslations({ locale, namespace: 'common' });
  return (
    <RouteMessagesProvider route="public" locale={locale}>
      <MarketingJsonLd />
      <SkipLink label={tCommon('skipToContent')} />
      {children}
    </RouteMessagesProvider>
  );
}
