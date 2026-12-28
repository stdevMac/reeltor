import { MAX_LISTING_TEXT } from './html';
import { operationFromPeriod } from './pasted-amounts';
import type { ScrapedListing } from './types';

/** Whole-word, accent-aware matcher (`\b` treats "à" and "á" as separators). */
function words(names: string): RegExp {
  return new RegExp(`(?<!\\p{L})(?:${names})(?!\\p{L})`, 'giu');
}

// "Short-term rentals allowed" and "temporary rate buydown" come with a sale.
const NOT_OFFERED =
  '(?!(?:[\\s-]+(?:rentals?|lets?|stays?))?(?:\\s+(?:is|are|est[áa]n?))?[\\s-]+(?:allowed|permitted|ok|okay|friendly|welcome|income|potential|permitid[oa]s?|rate|buy ?down)(?!\\p{L}))';
const TEMPORARY = words(`(?:short[- ]term|temporary|temporal|(?<!larga )temporad[ao]s?(?! escolar)|tempor[aá]ri[oa]s?|(?:vacation|holiday) (?:rentals?|lets?|stays?)|vacacional|(?:renta|alquiler|alquilo|aluguel|rental?) (?:por|per) (?:noches?|d[íi]as?|semana|noite|night|day))(?!\\p{L})${NOT_OFFERED}`);

// What the listing offers, in so many words. A line that opens with "Venta" or
// "Alquiler" is a heading and says the same.
const SALE_PHRASE = [
  words('for sale|(?:en|a la|para la|para) venta|se vende|due[ñn]o vende|preventa|vendo|vende-se|(?:para|à|a) venda'),
  /^[^\p{L}\n]*(?:venta|venda|sale)(?!\p{L})/gimu,
  // "venta en USD 66.000"
  /(?<!\p{L})(?:venta|venda)(?=:?\s+(?:(?:en|por)\s+)?(?:USD|U\$|US\$|R\$|[$€]))/giu,
];
const RENT_PHRASE = [
  words(
    '(?:for|to) rent|for lease|to let|(?:en|para) (?:alquiler|renta|arriendo)|se (?:alquila|renta|arrienda)|due[ñn]o alquila|alquilo|rento|para alugar|alugo|aluga-se|para loca[cç][aã]o',
  ),
  /^[^\p{L}\n]*(?:alquiler|renta|aluguel|loca[cç][aã]o|arriendo|rent)(?!\p{L})/gimu,
];

// Words that also appear in the other kind of listing ("great rental yield").
const SALE_WORD = [words('venta|venda|vende|venden|buy')];
const RENT_WORD = [
  words(
    'rental(?! (?:yield|income|returns?|potential|history|demand|value|investment|program|restrictions|pool|allowed|permitted|friendly)s?)|(?<!(?:ground|lot|pet|parking|current) )rent(?! (?:control|roll|guarantee))|alquiler|renta|arriendo|aluguel|loca[cç][aã]o',
  ),
];

const NEGATED =
  /(?<!\p{L})(?:not|no|n[ãa]o|sin|sem|nem|never|\p{L}+n['’]t)(?:\s+(?:est[áa]|é|es|is|be|currently|available|disponible|dispon[íi]vel|se|la|a|à|en|em|para|for|to)){0,4}\s+$/iu;
/** Portuguese "no" is "in the" ("desconto no aluguel"). */
const PORTUGUESE_NO = /(?<!\p{L})no\s+$/iu;
/** "Actualmente se alquila" is how the property earns, not what is offered. */
const CURRENTLY = /(?<!\p{L})(?:actualmente|atualmente|currently|hoy|hoje)\s+$/iu;

/** Position of the first mention that is not negated; Infinity without one. */
function firstMention(text: string, patterns: RegExp[], ignore?: RegExp): number {
  let first = Infinity;
  for (const pattern of patterns) {
    for (const m of text.matchAll(pattern)) {
      const lead = text.slice(Math.max(0, m.index - 60), m.index);
      const negated =
        NEGATED.test(lead) && !(/^(?:aluguel|loca)/i.test(m[0]) && PORTUGUESE_NO.test(lead));
      if (negated || ignore?.test(lead)) continue;
      first = Math.min(first, m.index);
      break;
    }
  }
  return first;
}

function firstOf(text: string, sale: RegExp[], rent: RegExp[], ignore?: RegExp): 'sale' | 'rent' | undefined {
  const s = firstMention(text, sale, ignore);
  const r = firstMention(text, rent, ignore);
  if (s === r) return undefined;
  return s < r ? 'sale' : 'rent';
}

/** Sale, rent or temporary, read from free text in English, Spanish or Portuguese. */
export function inferOperationType(raw: string): ScrapedListing['operationType'] {
  const text = raw.slice(0, MAX_LISTING_TEXT);
  const offered = firstOf(text, SALE_PHRASE, RENT_PHRASE, CURRENTLY);
  if (offered === 'sale') return 'sale';
  if (firstMention(text, [TEMPORARY]) < Infinity) return 'temporary';
  return offered ?? operationFromPeriod(text) ?? firstOf(text, SALE_WORD, RENT_WORD);
}

/** Navent and OLX put the operation in the URL slug. "Venda Nova" is a district. */
export function operationFromUrl(url: string): ScrapedListing['operationType'] {
  const slug = url.replace(/venda[-_ ]nova/gi, '');
  if (/temporada/i.test(slug)) return 'temporary';
  if (/alug(?:uel|ar|o\b|a-se)|aluguel|loca[çc][ãa]o/i.test(slug)) return 'rent';
  return /venda|comprar/i.test(slug) ? 'sale' : undefined;
}
