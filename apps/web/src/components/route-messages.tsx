import { NextIntlClientProvider } from 'next-intl';
import { getMessages } from 'next-intl/server';
import type { Messages } from '@reeltor/i18n';
import {
  clientNamespacesForRoute,
  pickClientMessages,
  type ClientRoute,
} from '@/lib/client-messages';

/**
 * Nested provider that scopes client-side next-intl messages to a route
 * bundle (global chrome + route namespaces). Server components still use
 * getTranslations() against the full catalogue.
 */
export async function RouteMessagesProvider({
  route,
  locale,
  children,
}: {
  route: ClientRoute;
  locale: string;
  children: React.ReactNode;
}) {
  const all = (await getMessages()) as Messages;
  const messages = pickClientMessages(all, clientNamespacesForRoute(route));
  return (
    <NextIntlClientProvider locale={locale} messages={messages}>
      {children}
    </NextIntlClientProvider>
  );
}
