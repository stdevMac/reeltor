/**
 * Brazilian number notation for the BR scrapers.
 *
 * pt-BR writes `1.234.567,89`: dot groups thousands, comma is the decimal
 * separator. The AR/MX parsers already in this directory assume the opposite,
 * so a BR page parsed with them turns R$ 850.000 into R$ 850. One parser,
 * three scrapers.
 */
export function parseBrlAmountCents(
  raw: string | number | null | undefined,
): number | undefined {
  if (raw == null) return undefined;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw * 100) : undefined;
  }
  const digits = raw.replace(/[^\d.,-]/g, '').trim();
  if (!digits || digits.startsWith('-')) return undefined;

  // Whichever separator appears LAST is the decimal one, when it is followed by
  // exactly one or two digits. Everything else is a grouping separator.
  const lastComma = digits.lastIndexOf(',');
  const lastDot = digits.lastIndexOf('.');
  const sepIdx = Math.max(lastComma, lastDot);
  const tail = sepIdx >= 0 ? digits.slice(sepIdx + 1) : '';
  const hasDecimals = sepIdx >= 0 && /^\d{1,2}$/.test(tail);

  const whole = (hasDecimals ? digits.slice(0, sepIdx) : digits).replace(/[.,]/g, '');
  if (!/^\d+$/.test(whole)) return undefined;
  const cents = hasDecimals ? tail.padEnd(2, '0') : '00';
  const total = Number(whole) * 100 + Number(cents);
  return Number.isFinite(total) && total > 0 ? total : undefined;
}
