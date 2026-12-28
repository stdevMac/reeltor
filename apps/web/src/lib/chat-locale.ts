import type { ChatLocale } from '@reeltor/conversation';
import type { Locale } from '@reeltor/i18n';

/**
 * Map a conversation ChatLocale ('es' | 'en' | 'pt') to the i18n catalog
 * locale used by getMessages(). Shared by the listing-chat routes so canned
 * AI-side strings (opt-out ack, contact ack, escalation ack) localize the
 * same way everywhere.
 */
export function chatToCatalogLocale(locale: 'es' | 'en' | 'pt'): Locale {
  if (locale === 'es') return 'es-AR';
  if (locale === 'pt') return 'pt-BR';
  return 'en';
}

/**
 * Map the page's app locale to the short ChatLocale used for replies and kept on
 * the conversation. This is the buyer's READING language and the single most
 * reliable prior we have for a short/ambiguous turn: without it, a zero-scoring
 * message (e.g. a plain "como estas") falls through detectLocale to the 'en'
 * default even on a Spanish page. Returns undefined for an unknown/absent value.
 */
export function pageToChatLocale(
  locale: string | null | undefined,
): ChatLocale | undefined {
  if (!locale) return undefined;
  if (locale.startsWith('pt')) return 'pt';
  if (locale.startsWith('en')) return 'en';
  if (locale.startsWith('es')) return 'es';
  return undefined;
}

/** Where a buyer follows their viewing request, in the first language known. */
export function viewingPagePath(
  buyerToken: string,
  ...languages: Array<string | null | undefined>
): string {
  const known = languages.map(pageToChatLocale).find(Boolean);
  return `/${known ? chatToCatalogLocale(known) : 'en'}/vi/${buyerToken}`;
}
