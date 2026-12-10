/**
 * Deterministic, $0 "what else do you have?" detector, mirroring
 * detect-viewing-intent.ts and detect-video-intent.
 *
 * WHY A DETECTOR AND NOT ALWAYS-ON RETRIEVAL: the portfolio candidate block
 * costs input tokens on every turn it is present, and docs/PRICING.md §5 sizes
 * the whole reply cost model on ~1,800 input tokens. Gating the block behind
 * this detector keeps ordinary fact turns at today's exact cost and spends the
 * extra ~150 tokens only on the turns that are actually about inventory.
 *
 * Conservative by design: a MISS falls through to the normal single-listing
 * answer path (today's behaviour), so a false negative costs nothing but a
 * missed upsell. A false positive costs tokens, so bare "otra"/"other" does NOT
 * match on its own.
 */
const PATTERNS = [
  // es-AR
  /\b(ten[eé]s|tiene[ns]?|hay|manej[aá]s|tienen)\b[^?.!]{0,30}\b(algo|alguna|alguno|otra|otro|otras|otros|m[aá]s)\b/iu,
  /\bqu[eé]\s+(otras?|otros?|m[aá]s)\b/iu,
  /\b(mostrame|mandame|pasame|ense[nñ]ame)\b[^?.!]{0,20}\b(m[aá]s|otras?|otros?|opciones)\b/iu,
  /\botras?\s+(propiedades|opciones|unidades|deptos?|departamentos|casas)\b/iu,
  // pt-BR
  /\b(tem|tens|possui|voc[eê]\s+tem)\b[^?.!]{0,30}\b(algo|outra|outro|outras|outros|mais)\b/iu,
  /\bquais\s+(outros?|outras?)\b/iu,
  /\boutr[ao]s\s+(im[oó]veis|op[cç][oõ]es|unidades|apartamentos|casas)\b/iu,
  // en
  /\b(do\s+you\s+have|got|have\s+you\s+got|are\s+there)\b[^?.!]{0,30}\b(anything|another|other|more|else)\b/iu,
  /\bwhat\s+else\b/iu,
  /\bany\s+other\s+(listings?|properties|options|units|homes?)\b/iu,
  /\bshow\s+me\s+(more|other)\b/iu,
];

export function detectInventoryIntent(text: string): boolean {
  return PATTERNS.some((re) => re.test(text));
}
