// Single money renderer — delegate to the shared implementation.
// Import from the dependency-free `/money` subpath (not the package root):
// this module is reached by client components, and the root barrel pulls in
// @reeltor/db (postgres), which cannot be bundled for the browser.
import { formatMoney, rentSuffix } from '@reeltor/listings/money';
export { formatMoney };

/**
 * Null-safe wrapper over formatMoney for existing callers that may receive
 * null/undefined priceCents (e.g. listings without a price set).
 * Returns '—' for null/undefined; otherwise delegates to formatMoney. Pass the
 * operation where nothing else says that a rent is per month.
 */
export function formatPrice(
  priceCents: number | null | undefined,
  currency: string | null | undefined,
  locale: string,
  operationType?: string | null,
): string {
  if (priceCents == null) return '—';
  return formatMoney(priceCents, currency ?? 'USD', locale) + rentSuffix(operationType, locale);
}
