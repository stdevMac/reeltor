// Area is stored in m² with two decimals (single source of truth; enough to
// return the exact ft² an agent typed). On display we
// surface the locale-customary unit: m² for AR / BR (and any other locale
// we add), ft² for en-US. The conversion factor is exact by definition
// (1 ft = 0.3048 m, so 1 m² = 10.7639104 ft²).

export const M2_TO_SQFT = 10.7639104;

/** For machine-readable output: the same precision people are shown. */
export function roundM2(m2: number): number {
  return Math.round(m2 * 10) / 10;
}

function localeUsesImperial(locale: string): boolean {
  // Whitelist explicitly to keep the rule visible; default to metric so
  // adding a new locale doesn't silently swap units.
  return locale === 'en' || locale === 'en-US';
}

export function formatArea(m2: number, locale: string): string {
  return formatAreaUnit(m2, localeUsesImperial(locale) ? 'sqft' : 'm2', locale);
}

// Market-aware area formatter: the UNIT follows the listing's market
// (m² for AR/BR, ft² for US), while `locale` only controls digit grouping.
// Public listing pages must use this — a Buenos Aires listing is in m²
// regardless of whether the buyer opens the /en or /es-AR URL.
export function formatAreaUnit(
  m2: number,
  areaUnit: 'm2' | 'sqft',
  locale: string,
): string {
  const imperial = areaUnit === 'sqft';
  const value = imperial ? m2 * M2_TO_SQFT : m2;
  const symbol = imperial ? 'ft²' : 'm²';
  let formatted: string;
  try {
    formatted = new Intl.NumberFormat(locale, {
      maximumFractionDigits: imperial ? 0 : 1,
    }).format(value);
  } catch {
    formatted = String(Math.round(value));
  }
  return `${formatted} ${symbol}`;
}
