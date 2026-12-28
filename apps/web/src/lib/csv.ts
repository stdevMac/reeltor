// Shared CSV serialisation helpers for the data-export routes
// (/api/me/export/*.csv). Kept in one place so the escaping rules — which guard
// against spreadsheet formula injection — can't drift between routes.

// UTF-8 BOM so Excel auto-detects the encoding.
export const CSV_BOM = '﻿';

// Chars that, when they LEAD a cell, make Excel / Google Sheets treat the cell
// as a formula (CSV / "spreadsheet formula" injection). Buyer-controlled fields
// (buyerName, message bodyText, preferences) are exported verbatim, so a cell
// like `=HYPERLINK(...)` or `+cmd|...` would execute when the agent opens the
// file. Note: '-' is included even though it's also a legit minus sign — a cell
// starting `-` can begin a formula, so we neutralise it; legitimate negative
// numbers still read fine with the leading quote.
const FORMULA_LEAD_CHARS = new Set(['=', '+', '-', '@', '\t', '\r']);

/** "2026-12-27 23:03" on the agent's clock: spreadsheets read and sort it. */
export function csvDate(at: Date | null, timeZone: string | null | undefined): string {
  if (!at) return '';
  const format = (zone: string) =>
    new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short', timeZone: zone }).format(at);
  try {
    return format(timeZone || 'UTC');
  } catch {
    return format('UTC');
  }
}

/**
 * Escape a single CSV cell.
 *  - null/undefined → empty string.
 *  - If the value would be interpreted as a formula (leading = + - @ TAB CR),
 *    prefix a single quote and always wrap in quotes — the leading quote tells
 *    spreadsheet apps to treat the cell as literal text.
 *  - Otherwise quote only when the value contains a comma, quote, or newline.
 * Embedded double quotes are always doubled per RFC 4180.
 */
export function escapeCsv(val: unknown): string {
  if (val == null) return '';
  const s = String(val);
  const escaped = s.replace(/"/g, '""');

  if (s.length > 0 && FORMULA_LEAD_CHARS.has(s[0]!)) {
    // Prefix a literal single quote AND wrap in quotes. Wrapping guarantees a
    // leading TAB/CR (also whitespace in CSV) is preserved as part of the cell.
    return `"'${escaped}"`;
  }

  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${escaped}"`;
  }
  return s;
}
