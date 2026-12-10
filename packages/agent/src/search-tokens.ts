/**
 * Diacritic-folded tokenization shared by the operator-help and product-knowledge
 * searches.
 *
 * WHY: the assistant answers in en / es-AR / pt-BR. A raw `haystack.includes(query)`
 * cannot match "cómo conecto whatsapp" against a catalog entry written "conectar
 * whatsapp" — the whole query has to appear verbatim. Folding accents (so `ó→o`,
 * `ç→c`, `ã→a`) and scoring per token instead of per phrase makes the three
 * locales share one index without duplicating every entry unaccented.
 */

/** Lowercase + strip combining marks so `créditos` and `creditos` are one term. */
export function foldText(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * Split on anything non-alphanumeric and drop 1-character tokens — single
 * letters ("a", "o", "y", "e") are articles/conjunctions in ES/PT and match
 * everything.
 */
export function tokenize(value: string): string[] {
  return foldText(value)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2);
}

/** Token set for a haystack, for O(1) per-query-token lookups. */
export function tokenSet(value: string): Set<string> {
  return new Set(tokenize(value));
}
