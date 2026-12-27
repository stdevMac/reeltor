/**
 * Parse an area captured as `\d+(?:[.,]\d+)?`. AR/BR pages write "40,5" and MX
 * pages "40.5"; in all of them a separator followed by exactly three digits
 * groups thousands. Stripping the separator would turn 40,5 m² into 405 m².
 */
export function parseAreaM2(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const n = Number(
    /[.,]\d{3}$/.test(s) ? s.replace(/[.,]/g, '') : s.replace(',', '.'),
  );
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
}
