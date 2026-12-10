export type PosterLang = 'en' | 'es' | 'pt';
export type MarketingDialect =
  | 'en-US'
  | 'en-GB'
  | 'es-AR'
  | 'es-MX'
  | 'es-ES'
  | 'pt-BR';
export type PostLang = MarketingDialect | PosterLang;

const MARKET_DIALECT: Record<string, MarketingDialect> = {
  AR: 'es-AR',
  MX: 'es-MX',
  ES: 'es-ES',
  BR: 'pt-BR',
  US: 'en-US',
  UK: 'en-GB',
  UAE: 'en-GB',
};

export function normalizePostLanguage(
  language: string | null | undefined,
): MarketingDialect {
  switch (language?.trim().toLowerCase()) {
    case 'es-ar':
      return 'es-AR';
    case 'es-mx':
      return 'es-MX';
    case 'es-es':
      return 'es-ES';
    case 'pt-br':
      return 'pt-BR';
    case 'en-gb':
      return 'en-GB';
    case 'en-us':
      return 'en-US';
    case 'es':
      return 'es-AR';
    case 'pt':
      return 'pt-BR';
    case 'en':
      return 'en-US';
    default:
      return 'en-US';
  }
}

export function posterLangForDialect(
  language: PostLang | string | null | undefined,
): PosterLang {
  const dialect = normalizePostLanguage(language);
  if (dialect.startsWith('es-')) return 'es';
  if (dialect.startsWith('pt-')) return 'pt';
  return 'en';
}

/** Resolve caption/copy language: listing market -> agent locale -> en-US. */
export function resolvePostLanguage(
  market: string | null | undefined,
  locale: string | null | undefined,
): MarketingDialect {
  const marketKey = market?.trim().toUpperCase();
  if (marketKey && MARKET_DIALECT[marketKey]) {
    return MARKET_DIALECT[marketKey];
  }

  const normalizedLocale = locale?.trim().toLowerCase();
  if (normalizedLocale?.startsWith('es-mx')) return 'es-MX';
  if (normalizedLocale?.startsWith('es-es')) return 'es-ES';
  if (normalizedLocale?.startsWith('es')) return 'es-AR';
  if (normalizedLocale?.startsWith('pt')) return 'pt-BR';
  if (normalizedLocale?.startsWith('en-gb')) return 'en-GB';
  return 'en-US';
}
