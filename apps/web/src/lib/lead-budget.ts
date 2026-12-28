import type { LeadPreferences } from '@reeltor/db';
import { getMarketProfile, type MarketCode } from '@reeltor/listings/markets';

/**
 * The currency of a lead's budget. Dollar amounts are kept apart from amounts
 * in any other currency; without an amount it is the one the market sells in.
 */
export function leadBudgetCurrency(
  prefs: LeadPreferences,
  market: MarketCode | null | undefined,
): string {
  const quoted = prefs.budgetCurrency?.toUpperCase();
  const hasNative = prefs.budgetNativeMin != null || prefs.budgetNativeMax != null;
  if (quoted && quoted !== 'USD' && hasNative) return quoted;
  if (prefs.budgetMinUsd != null || prefs.budgetMaxUsd != null) return 'USD';
  return quoted || getMarketProfile(market).priceCurrencies[0]!;
}

export function budgetFields(currency: string) {
  return currency === 'USD'
    ? (['budgetMinUsd', 'budgetMaxUsd'] as const)
    : (['budgetNativeMin', 'budgetNativeMax'] as const);
}

/** What the agent may choose: the market's currencies and the present one. */
export function budgetCurrencies(
  market: MarketCode | null | undefined,
  current: string,
): string[] {
  return [...new Set([...getMarketProfile(market).priceCurrencies, current])];
}

/** The same amounts, said to be in another currency. */
export function inCurrency(
  prefs: LeadPreferences,
  from: string,
  to: string,
): LeadPreferences {
  const [min, max] = budgetFields(from).map((field) => prefs[field]);
  const {
    budgetMinUsd: _a,
    budgetMaxUsd: _b,
    budgetNativeMin: _c,
    budgetNativeMax: _d,
    ...rest
  } = prefs;
  const [toMin, toMax] = budgetFields(to);
  return {
    ...rest,
    budgetCurrency: to,
    ...(min != null && { [toMin]: min }),
    ...(max != null && { [toMax]: max }),
  };
}
