import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

// Accents and apostrophes, which people leave out when they type a search.
const IGNORED_MARKS = "[\\u0300-\\u036f'’]";

/**
 * Agents type "maria" and expect "María", so the query and the stored text go
 * through the same folding: lowercase, no accents, no apostrophes.
 */
export function foldSearchText(text: string): string {
  const lower = text.toLowerCase();
  const folded = lower.normalize('NFD').replace(new RegExp(IGNORED_MARKS, 'g'), '');
  // An empty needle would match every row.
  return folded || lower;
}

/** True when the column contains the (already folded) text, taken literally. */
export function containsFolded(column: SQLWrapper, folded: string): SQL {
  const pattern = `%${folded.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  return sql`regexp_replace(normalize(lower(${column}), NFD), ${IGNORED_MARKS}, '', 'g') LIKE ${pattern}`;
}

/**
 * The digits to look for when the whole query is a phone number, however it is
 * punctuated. Long numbers are cut to their last eight digits: country codes,
 * trunk zeros and Argentina's mobile 9 are written inconsistently.
 */
export function phoneSearchDigits(query: string): string | null {
  if (!/^[+(\d][\d\s().-]*$/.test(query.trim())) return null;
  const digits = query.replace(/\D/g, '');
  if (digits.length < 6) return null;
  return digits.length >= 10
    ? digits.slice(-8)
    : digits.replace(/^0+/, '') || null;
}
