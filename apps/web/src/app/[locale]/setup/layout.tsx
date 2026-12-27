import { type ReactNode } from 'react';
import { setRequestLocale } from 'next-intl/server';
import { RouteMessagesProvider } from '@/components/route-messages';

/** The wizard is a client component, so its copy must be shipped to the browser. */
export default async function SetupLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  return (
    <RouteMessagesProvider route="setup" locale={locale}>
      {children}
    </RouteMessagesProvider>
  );
}
