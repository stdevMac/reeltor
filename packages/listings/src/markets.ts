export const MARKET_CODES = ['AR', 'BR', 'UAE', 'US', 'MX', 'ES', 'UK'] as const;
export type MarketCode = (typeof MARKET_CODES)[number];
export type FeeCadence = 'monthly' | 'annual';

/**
 * Exact m² → ft² conversion factor (1 ft = 0.3048 m → 1 m² = 10.7639104 ft²).
 * Stored area is always m²; sqft markets (US/UAE) convert for display. Mirrors
 * apps/web/src/lib/format-area.ts (the web layer keeps its own copy so it stays
 * client-bundle-safe); both must agree on this physical constant.
 */
export const M2_TO_SQFT = 10.7639104;

/** ft² → stored m², with the two decimals needed to show the same ft² again. */
export function sqftToM2(sqft: number): number {
  return Math.round((sqft / M2_TO_SQFT) * 100) / 100;
}

export interface FeeDef {
  key: string;
  cadence: FeeCadence;
  /** i18n key under listings.fees.<key> */
  labelKey: string;
}

export interface MarketProfile {
  code: MarketCode;
  defaultCurrency: string;
  priceCurrencies: string[];
  areaUnit: 'm2' | 'sqft';
  fees: FeeDef[];
}

export const MARKET_PROFILES: Record<MarketCode, MarketProfile> = {
  AR: {
    code: 'AR',
    defaultCurrency: 'ARS',
    priceCurrencies: ['USD', 'ARS'],
    areaUnit: 'm2',
    fees: [{ key: 'expensas', cadence: 'monthly', labelKey: 'listings.fees.expensas' }],
  },
  BR: {
    code: 'BR',
    defaultCurrency: 'BRL',
    priceCurrencies: ['BRL'],
    areaUnit: 'm2',
    fees: [
      { key: 'condominio', cadence: 'monthly', labelKey: 'listings.fees.condominio' },
      { key: 'iptu', cadence: 'annual', labelKey: 'listings.fees.iptu' },
    ],
  },
  UAE: {
    code: 'UAE',
    defaultCurrency: 'AED',
    priceCurrencies: ['AED', 'USD'],
    areaUnit: 'sqft',
    fees: [{ key: 'service_charge', cadence: 'annual', labelKey: 'listings.fees.service_charge' }],
  },
  US: {
    code: 'US',
    defaultCurrency: 'USD',
    priceCurrencies: ['USD'],
    areaUnit: 'sqft',
    fees: [
      { key: 'hoa', cadence: 'monthly', labelKey: 'listings.fees.hoa' },
      { key: 'property_tax', cadence: 'annual', labelKey: 'listings.fees.property_tax' },
    ],
  },
  MX: {
    code: 'MX',
    defaultCurrency: 'MXN',
    priceCurrencies: ['MXN', 'USD'],
    areaUnit: 'm2',
    fees: [
      { key: 'mantenimiento', cadence: 'monthly', labelKey: 'listings.fees.mantenimiento' },
      { key: 'predial', cadence: 'annual', labelKey: 'listings.fees.predial' },
    ],
  },
  ES: {
    code: 'ES',
    defaultCurrency: 'EUR',
    priceCurrencies: ['EUR'],
    areaUnit: 'm2',
    fees: [
      { key: 'comunidad', cadence: 'monthly', labelKey: 'listings.fees.comunidad' },
      { key: 'ibi', cadence: 'annual', labelKey: 'listings.fees.ibi' },
    ],
  },
  UK: {
    code: 'UK',
    defaultCurrency: 'GBP',
    priceCurrencies: ['GBP'],
    areaUnit: 'sqft',
    fees: [
      { key: 'service_charge', cadence: 'annual', labelKey: 'listings.fees.service_charge' },
      { key: 'ground_rent', cadence: 'annual', labelKey: 'listings.fees.ground_rent' },
    ],
  },
};

// The product is Argentine-first: a row with no market is legacy AR data, never
// US. So an unknown/absent market resolves to AR (m²/ARS), not US (ft²/USD) —
// using US silently mislabeled every market-less listing's area unit + currency.
export const DEFAULT_MARKET: MarketCode = 'AR';

export function getMarketProfile(code: MarketCode | null | undefined): MarketProfile {
  return (code && MARKET_PROFILES[code]) || MARKET_PROFILES[DEFAULT_MARKET];
}

/** The market of a listing: its own, else its agent's; null when neither has one. */
export function knownMarket(
  listingMarket: string | null | undefined,
  workspaceMarket: string | null | undefined,
): MarketCode | null {
  const code = listingMarket ?? workspaceMarket;
  return code && code in MARKET_PROFILES ? (code as MarketCode) : null;
}

/** listing market overrides workspace market; AR (DEFAULT_MARKET) is the final fallback. */
export function resolveMarket(
  listingMarket: MarketCode | null | undefined,
  workspaceMarket: MarketCode | null | undefined,
): MarketCode {
  return getMarketProfile(knownMarket(listingMarket, workspaceMarket)).code;
}
