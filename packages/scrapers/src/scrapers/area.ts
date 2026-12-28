/**
 * Parse an area such as "40,5", "40.5", "1.200" or "1.234,56" to two decimals.
 * AR/BR pages write a decimal comma and MX pages a decimal point; in all of them
 * a lone separator followed by exactly three digits groups thousands.
 */
export function parseAreaM2(s: string | undefined): number | undefined {
  const raw = s?.replace(/(?<![.,])[.,]+$/, '');
  if (!raw) return undefined;
  const last = Math.max(raw.lastIndexOf('.'), raw.lastIndexOf(','));
  const separators = new Set(raw.match(/[.,]/g));
  // The last separator is the decimal one, unless it groups thousands.
  const hasDecimals = last >= 0 && (separators.size === 2 || !/^\d{1,3}(?:[.,]\d{3})+$/.test(raw));
  const n = hasDecimals
    ? Number(`${raw.slice(0, last).replace(/[.,]/g, '')}.${raw.slice(last + 1)}`)
    : Number(raw.replace(/[.,]/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : undefined;
}

/** The first number of a text such as "1.250 m² construidos". */
export function firstAreaM2(s: string | undefined): number | undefined {
  return parseAreaM2(s?.match(/\d[\d.,]*/)?.[0]);
}
