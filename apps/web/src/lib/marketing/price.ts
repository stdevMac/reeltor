import { rentSuffix } from '@reeltor/listings/money';

/** Format a price (in cents, bigint) for poster display, e.g. "$450,000".
 *  The locale controls digit grouping ("450,000" vs "450.000") so AR/BR
 *  posters read naturally. Returns undefined when there's no price so the
 *  poster omits the line. A rent says that it is per month. */
export function formatPostPrice(
  priceCents: bigint | number | null | undefined,
  currency: string,
  locale: string = 'en-US',
  operationType?: string | null,
): string | undefined {
  if (priceCents === null || priceCents === undefined) return undefined;
  const suffix = rentSuffix(operationType, locale);
  const whole = Math.round(Number(priceCents) / 100);
  try {
    const price = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: currency || 'USD',
      maximumFractionDigits: 0,
    }).format(whole);
    return price + suffix;
  } catch {
    // Unknown currency (or locale) → fall back to a plain grouped number.
    try {
      return `${whole.toLocaleString(locale)}${suffix}`;
    } catch {
      return `${whole.toLocaleString('en-US')}${suffix}`;
    }
  }
}
