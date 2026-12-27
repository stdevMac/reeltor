import { formatMoney } from '@reeltor/listings/money';
import {
  DEFAULT_MARKET,
  getMarketProfile,
  M2_TO_SQFT,
  type MarketCode,
} from '@reeltor/listings/markets';

// Map a listing market to a representative BCP-47 locale, purely for DIGIT
// GROUPING in the video overlay (and never FX). es-AR/es-MX/es-ES/pt-BR group
// thousands with a dot; en-US/en-GB/en-AE with a comma. This mirrors the
// locale-aware formatting every other money surface uses (formatMoney /
// formatListingPrice) instead of the old hardcoded en-US grouping.
const MARKET_LOCALE: Record<MarketCode, string> = {
  AR: 'es-AR',
  BR: 'pt-BR',
  UAE: 'en-AE',
  US: 'en-US',
  MX: 'es-MX',
  ES: 'es-ES',
  UK: 'en-GB',
};

/** Locale used to GROUP overlay digits, derived from the listing's market. */
export function overlayLocaleForMarket(market: MarketCode | null | undefined): string {
  return MARKET_LOCALE[market ?? DEFAULT_MARKET] ?? MARKET_LOCALE[DEFAULT_MARKET];
}

/**
 * Build the "<CODE> <grouped-amount>" overlay price line for a listing, grouped
 * by the listing's MARKET locale (L16) — e.g. an AR listing renders 280.000,
 * not 280,000. Returns '' when there is no price to show (the overlay omits the
 * line). Delegates the grouping to the shared formatMoney helper so the overlay
 * matches /p, /v, the inbox and the AI context.
 */
export function buildOverlayPrice(
  priceCents: number | null | undefined,
  currency: string | null | undefined,
  market: MarketCode | null | undefined,
): string {
  if (priceCents == null) return '';
  return formatMoney(priceCents, currency ?? 'USD', overlayLocaleForMarket(market));
}

/** Area for the video overlay and narration, in the unit the market uses. */
export function buildOverlayArea(
  m2: number | null,
  market: MarketCode | null | undefined,
): { sqm?: number; sqft?: number } {
  if (m2 == null) return {};
  return getMarketProfile(market).areaUnit === 'sqft'
    ? { sqft: Math.round(m2 * M2_TO_SQFT) }
    : { sqm: m2 };
}
