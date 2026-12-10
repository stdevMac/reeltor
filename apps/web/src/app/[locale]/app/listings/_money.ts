// Pure money/fee parsing helpers for the listing form actions.
//
// These intentionally live OUTSIDE `_actions.ts`: that module carries the
// `'use server'` directive, and Next.js requires every export of a
// 'use server' module to be an async function. These helpers are synchronous
// and exported so they can be unit-tested directly, so they belong here.

import { getMarketProfile, type MarketCode } from '@reeltor/listings';

export type ParsedFee = {
  key: string;
  amountCents: number;
  currency: string;
  cadence: 'monthly' | 'annual';
};

/** Convert a whole-unit string ("1200") to integer cents (120000). */
export function wholeUnitsToCents(s: string | null): number | null {
  if (s == null) return null;
  const t = s.trim();
  if (t === '') return null;
  if (!/^\d*\.?\d*$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

/**
 * Non-negative integer form fields (beds, baths, parking). Rejects signed
 * values, decimals, and scientific notation so "-2" never becomes beds=-2.
 */
export function nonNegativeInt(s: string | null): number | null {
  if (s == null) return null;
  const t = s.trim();
  if (t === '') return null;
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Parse per-market fee inputs from FormData, dropping lines with no amount. */
export function parseFees(formData: FormData, market: MarketCode): ParsedFee[] {
  const profile = getMarketProfile(market);
  const out: ParsedFee[] = [];
  for (const def of profile.fees) {
    const amount = wholeUnitsToCents(formData.get(`fee_${def.key}_amount`) as string | null);
    if (amount == null || amount === 0) continue;
    const currency =
      (formData.get(`fee_${def.key}_currency`) as string | null)?.trim() || profile.defaultCurrency;
    out.push({ key: def.key, amountCents: amount, currency, cadence: def.cadence });
  }
  return out;
}
