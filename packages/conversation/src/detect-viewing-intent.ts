import { detectConfidentialIntent } from './detect-confidential-intent';
import { detectHumanIntent } from './detect-human-intent';
import { detectPhotoIntent } from './detect-media-intent';

/**
 * Deterministic viewing-intent detection, mirroring detect-human-intent.ts.
 *
 * Runs BEFORE the LLM so a buyer asking to see a property always triggers
 * the scheduling flow, regardless of model confidence. Covers EN, ES, and PT
 * phrasing. Only affirmative request patterns match — a generic question like
 * "what is the price?" must not trigger.
 */

const PATTERNS = [
  // EN
  /\bviewing\b/i,
  /\bsee (the|this|it|the place|the apartment|the flat)\b/i,
  /\bschedule\b.*\b(visit|viewing|tour)\b/i,
  /\btour\b/i,
  /\bvisit(ing|ar|a)?\b/i,
  // ES
  /\bvisitar\b/i,
  /\bvisita\b/i,
  /\bconocer (el|la|lo)\b/i,
  /\bver el (depto|departamento|piso|inmueble)\b/i,
  /\b(verlo|verla|verlos|verlas)\b/i,
  /\bagendar\b/i,
  // PT
  /\bagendar (uma )?visita\b/i,
  /\bvisitar (o|a)\b/i,
  /\bconhecer (o|a) (im[oó]vel|apartamento)\b/i,
];

const VISIT_VERB =
  /\b(visit(?:ing|ar|a)?|viewing|agendar|conocer (el|la|lo)|ver el (depto|departamento|piso|inmueble)|verlo|verla)\b/i;

export function detectViewingIntent(text: string): boolean {
  // "can I see the photos?" matches the loose "see the" pattern. That is a
  // media ask, not a viewing, unless a real visit verb is also present.
  if (detectPhotoIntent(text) && !VISIT_VERB.test(text)) return false;
  return PATTERNS.some((re) => re.test(text));
}

export function hasRecentViewingIntent(
  history: Array<{ who: string; text: string }> | null | undefined,
): boolean {
  return (history ?? [])
    .filter((entry) => entry.who === 'buyer')
    .slice(-3)
    .some((entry) => detectViewingIntent(entry.text));
}

const ANSWERABLE_FACT_PATTERNS = [
  /\b(precio|valor|cu[aá]nto\s+(sale|cuesta|vale)|expensas|ambientes?|dormitorios?|habitaciones?|bañ?os?|metros?|m2|m²|amenities|amenidades|cochera)\b/i,
  /\b(price|how much|hoa|fees?|bedrooms?|beds?|bathrooms?|baths?|square feet|sq ft|sqft|amenities|parking)\b/i,
  /\b(pre[cç]o|valor|quanto custa|condom[ií]nio|quartos?|dormit[oó]rios?|banheiros?|metros?|m2|m²|amenidades|garagem|vaga)\b/i,
];

export function hasAnswerableFactAsk(text: string): boolean {
  return ANSWERABLE_FACT_PATTERNS.some((re) => re.test(text));
}

export function hasViewingIntentWithAnswerableFactAsk(text: string): boolean {
  return detectViewingIntent(text) && hasAnswerableFactAsk(text);
}

/**
 * Viewing short-circuit must not swallow a photo / price / confidential /
 * human ask. A clean numbered slot pick is NOT deferred (no competing ask).
 */
export function shouldDeferViewingShortCircuit(text: string): boolean {
  return (
    detectPhotoIntent(text) ||
    detectConfidentialIntent(text) ||
    detectHumanIntent(text) ||
    hasAnswerableFactAsk(text)
  );
}
