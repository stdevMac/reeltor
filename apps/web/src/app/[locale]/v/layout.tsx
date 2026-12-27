import { type ReactNode } from 'react';
import { setRequestLocale } from 'next-intl/server';
import { RouteMessagesProvider } from '@/components/route-messages';

/** Public video pages share the listing gallery, which translates in the browser. */
export default async function PublicVideoLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  return (
    <RouteMessagesProvider route="public" locale={locale}>
      {children}
    </RouteMessagesProvider>
  );
}
