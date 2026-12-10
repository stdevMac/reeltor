import enMessages from './messages/en.json' with { type: 'json' };
import esARMessages from './messages/es-AR.json' with { type: 'json' };
import ptBRMessages from './messages/pt-BR.json' with { type: 'json' };

export const locales = ['es-AR', 'en', 'pt-BR'] as const;
export type Locale = (typeof locales)[number];

// Single-`en` locale design decision (C-33):
// UAE and US are deliberately served by one `en` locale — no `en-US` / `en-AE`
// geo-split. This avoids duplicating the entire message catalog and hreflang
// cluster before there is enough English-market traffic to justify market-specific
// pricing copy or content. Revisit only if a flagship English market emerges that
// needs geo-specific content, pricing phrasing, or currency display that cannot be
// handled by a runtime market-detection flag alone.
export const defaultLocale: Locale = 'es-AR';

export type Messages = typeof enMessages;

const catalogs: Record<Locale, Messages> = {
  'es-AR': esARMessages as Messages,
  en: enMessages,
  'pt-BR': ptBRMessages as Messages,
};

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (locales as readonly string[]).includes(value);
}

export function getMessages(locale: Locale): Messages {
  return catalogs[locale];
}

export function pickLocale(acceptLanguage: string | null | undefined): Locale {
  if (!acceptLanguage) return defaultLocale;
  const candidates = acceptLanguage
    .split(',')
    .map((chunk) => chunk.split(';')[0]?.trim().toLowerCase())
    .filter((s): s is string => !!s);
  for (const candidate of candidates) {
    if (candidate.startsWith('es')) return 'es-AR';
    if (candidate.startsWith('pt')) return 'pt-BR';
    if (candidate.startsWith('en')) return 'en';
  }
  return defaultLocale;
}
