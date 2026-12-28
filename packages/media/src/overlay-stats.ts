import { M2_TO_SQFT } from '@reeltor/listings/markets';
import type { ListingMeta } from './types';
import type { Lang } from './voiceover-i18n';

/**
 * The overlay stats line ("3 dorm · 2 baños · 110 m²").
 *
 * MARKET-AGNOSTIC BY CONSTRUCTION. Two independent axes:
 *   - `lang` selects the WORDS and the digit grouping locale.
 *   - `areaUnit` selects the UNIT, and comes from the listing's market profile
 *     (MARKET_PROFILES[market].areaUnit in @reeltor/listings/markets), not from
 *     the viewer. A Buenos Aires listing stays in m² for an English viewer.
 * Adding a market means adding a MARKET_PROFILES entry; adding a language means
 * adding one STATS_WORDS row. Nothing here is keyed to a country.
 */
export type AreaUnit = 'm2' | 'sqft';

interface StatsWords {
  bedOne: string;
  bedMany: string;
  bathOne: string;
  bathMany: string;
}

const STATS_WORDS: Record<Lang, StatsWords> = {
  en: { bedOne: 'bd', bedMany: 'bd', bathOne: 'ba', bathMany: 'ba' },
  es: {
    bedOne: 'dorm',
    bedMany: 'dorm',
    bathOne: 'baño',
    bathMany: 'baños',
  },
  pt: {
    bedOne: 'quarto',
    bedMany: 'quartos',
    bathOne: 'banheiro',
    bathMany: 'banheiros',
  },
};

const NUMBER_LOCALES: Record<Lang, string> = {
  en: 'en-US',
  es: 'es-AR',
  pt: 'pt-BR',
};

/** Digit-grouping locale for a voiceover language. */
export function numberLocaleForLang(lang: Lang): string {
  return NUMBER_LOCALES[lang];
}

function group(value: number, lang: Lang, decimals = 0): string {
  try {
    return new Intl.NumberFormat(numberLocaleForLang(lang), {
      maximumFractionDigits: decimals,
    }).format(value);
  } catch {
    return String(Math.round(value));
  }
}

export interface StatsLineOptions {
  lang: Lang;
  /** Market area unit. Defaults to whichever field the meta carries. */
  areaUnit?: AreaUnit;
}

export function statsLine(
  meta: Pick<ListingMeta, 'beds' | 'baths' | 'sqft' | 'sqm'>,
  options: StatsLineOptions,
): string {
  const { lang } = options;
  const words = STATS_WORDS[lang];
  const bits: string[] = [];

  if (meta.beds) {
    bits.push(
      `${group(meta.beds, lang)} ${meta.beds === 1 ? words.bedOne : words.bedMany}`,
    );
  }
  if (meta.baths) {
    bits.push(
      `${group(meta.baths, lang, 1)} ${meta.baths === 1 ? words.bathOne : words.bathMany}`,
    );
  }

  const unit: AreaUnit =
    options.areaUnit ?? (meta.sqft != null && meta.sqm == null ? 'sqft' : 'm2');
  // Stored area is m² everywhere; sqft markets convert on display only.
  const m2 =
    meta.sqm ?? (meta.sqft != null ? meta.sqft / M2_TO_SQFT : undefined);
  if (m2 != null) {
    const value = unit === 'sqft' ? m2 * M2_TO_SQFT : m2;
    bits.push(`${group(value, lang, unit === 'sqft' ? 0 : 1)} ${unit === 'sqft' ? 'ft²' : 'm²'}`);
  }

  return bits.join('  ·  ');
}
