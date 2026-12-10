/**
 * Markets the SaaS serves. Kept as a local union (rather than importing
 * `@reeltor/listings`) so this package stays a zero-dependency leaf.
 */
export type GeoMarket = 'AR' | 'BR' | 'UAE' | 'US' | 'MX' | 'ES' | 'UK';

/** ISO 3166-1 alpha-2 country code used to bias geocoding by market. */
const MARKET_COUNTRY: Record<GeoMarket, string> = {
  AR: 'ar',
  BR: 'br',
  UAE: 'ae',
  US: 'us',
  MX: 'mx',
  ES: 'es',
  UK: 'gb',
};

export function marketCountryCode(market: GeoMarket | null | undefined): string | null {
  if (!market) return null;
  return MARKET_COUNTRY[market] ?? null;
}
