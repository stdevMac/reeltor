// Pure money/fee parsing helpers for the listing form actions.
//
// These intentionally live OUTSIDE `_actions.ts`: that module carries the
// `'use server'` directive, and Next.js requires every export of a
// 'use server' module to be an async function. These helpers are synchronous
// and exported so they can be unit-tested directly, so they belong here.

import { parseAmount } from '@/lib/typed-amount';
import { getMarketProfile, type MarketCode } from '@reeltor/listings';

export type ParsedFee = {
  key: string;
  amountCents: number;
  currency: string;
  cadence: 'monthly' | 'annual';
};

/** Convert a typed amount ("1200", "1.200") to integer cents (120000). */
export function wholeUnitsToCents(s: string | null): number | null {
  if (s == null) return null;
  const n = parseAmount(s);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

/** The price field. NaN, which the schema refuses, when it cannot be read. */
export function priceToCents(s: string | null): number | null {
  return s?.trim() ? (wholeUnitsToCents(s) ?? NaN) : null;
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

/** Baths, which also come in halves. NaN, which the schema refuses, for anything else. */
export function halfSteps(s: FormDataEntryValue | null): number | null {
  const t = typeof s === 'string' ? s.trim() : '';
  if (t === '') return null;
  return /^\d+(?:[.,][05])?$/.test(t) ? Number(t.replace(',', '.')) : NaN;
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
