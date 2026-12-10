const MORTGAGE_ESTIMATE_CURRENCIES = new Set(['USD', 'AED', 'EUR', 'GBP']);

export function supportsMortgageEstimate(currency: string | null | undefined): boolean {
  if (!currency) return false;
  return MORTGAGE_ESTIMATE_CURRENCIES.has(currency.toUpperCase());
}
