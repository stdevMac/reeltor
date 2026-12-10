import { type ReactNode } from 'react';
import { setRequestLocale } from 'next-intl/server';
import { RouteMessagesProvider } from '@/components/route-messages';

/** Public agent profiles + listing details share the public client catalogue. */
export default async function PublicAgentLayout({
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
