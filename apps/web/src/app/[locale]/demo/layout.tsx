import { type ReactNode } from 'react';
import { setRequestLocale } from 'next-intl/server';
import { RouteMessagesProvider } from '@/components/route-messages';

export default async function DemoLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  return (
    <RouteMessagesProvider route="demo" locale={locale}>
      {children}
    </RouteMessagesProvider>
  );
}
