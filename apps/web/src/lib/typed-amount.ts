/** What `parseAmount` reads, for the `pattern` of an input. */
export const AMOUNT_PATTERN =
  "\\s*(?:[A-Za-z]{0,3}\\$)?\\s*(?:\\d{1,3}(?:(?:\\.\\d{3})+|(?:,\\d{3})+|(?:'\\d{3})+|(?:\\s\\d{3})+)|\\d+)(?:[.,]\\d{1,2})?\\s*";

/**
 * An amount as people type it: "250000", "250.000", "R$ 1.500.000,50",
 * "$250,000". A group of three digits is thousands, in any language. NaN when
 * it is not one amount.
 */
export function parseAmount(typed: string): number {
  if (!new RegExp(`^(?:${AMOUNT_PATTERN})$`).test(typed)) return NaN;
  const [, whole, cents] = /^\D*(.*?)(?:[.,](\d{1,2}))?\s*$/.exec(typed)!;
  return Number(`${whole!.replace(/\D/g, '')}.${cents ?? '0'}`);
}
