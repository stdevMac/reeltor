import { M2_TO_SQFT } from './markets';

/**
 * Shared price-per-area computation for the public listing (/p) and video (/v)
 * pages. Returns the per-area price in CENTS (the caller formats it through
 * formatPrice), or null when the stat is not meaningful / not allowed.
 *
 * Guards (must stay identical on both surfaces so the rule cannot drift):
 *  - operationType must be 'sale'. A monthly rent ÷ area "valuation" is
 *    nonsensical, so rentals/temporary listings suppress the stat (mirrors the
 *    /p sale-only guard).
 *  - priceCents > 0 and areaM2 ≥ 10 — avoids absurd numbers on tiny/blank rows.
 *
 * The divisor follows the market's display unit: price ÷ ft² for US/UAE
 * (areaUnit 'sqft'), price ÷ m² for AR/BR ('m2'). Stored area is always m².
 */
export function computePricePerArea(args: {
  priceCents: number | null | undefined;
  areaM2: number | null | undefined;
  areaUnit: 'm2' | 'sqft';
  operationType: 'sale' | 'rent' | 'temporary' | null | undefined;
}): number | null {
  const { priceCents, areaM2, areaUnit, operationType } = args;
  if (operationType !== 'sale') return null;
  if (priceCents == null || priceCents <= 0) return null;
  if (areaM2 == null || areaM2 < 10) return null;
  const divisor = areaUnit === 'sqft' ? areaM2 * M2_TO_SQFT : areaM2;
  return Math.round(priceCents / divisor);
}
