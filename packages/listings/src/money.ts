/**
 * The ONLY money renderer. Takes an integer amount in minor units (cents) and
 * returns "<CODE> <grouped-amount>", e.g. formatMoney(120000,'USD','en') →
 * "USD 1,200". No FX conversion — currency is whatever was stored.
 */
export function formatMoney(cents: number, currency: string, locale: string): string {
  const code = (currency || 'USD').toUpperCase();
  const amount = cents / 100;
  let grouped: string;
  try {
    grouped = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(amount);
  } catch {
    grouped = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(amount);
  }
  return `${code} ${grouped}`;
}
