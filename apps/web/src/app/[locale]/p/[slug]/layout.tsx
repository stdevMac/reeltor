import { type ReactNode } from 'react';
import { setRequestLocale } from 'next-intl/server';
import { RouteMessagesProvider } from '@/components/route-messages';

export default async function PublicListingLayout({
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
      <div className="min-h-[100dvh] bg-canvas text-neutral-100">{children}</div>
    </RouteMessagesProvider>
  );
}
