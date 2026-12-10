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
