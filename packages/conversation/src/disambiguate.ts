import { getMessages, type Locale } from '@reeltor/i18n';
import type { ChatLocale } from './detect-locale';

function chatToCatalogLocale(locale: ChatLocale): Locale {
  if (locale === 'es') return 'es-AR';
  if (locale === 'pt') return 'pt-BR';
  return 'en';
}

export interface DisambiguationListing {
  label: string;
}

/**
 * How many roster entries the buyer actually SEES. The roster itself can be up
 * to ACTIVE_ROSTER_LIMIT (25) so a
 * neighborhood name still matches across the whole portfolio, but a 25-line
 * WhatsApp wall reads as spam. Beyond this we show the first page plus a
 * narrowing hint.
 */
export const DISAMBIGUATION_PAGE_SIZE = 8;

const NONE_PATTERNS = [
  /^\s*ningun[ao]s?\b/iu,
  /\bningun[ao]\s+de\s+(estas?|esos?|esas?)\b/iu,
  /^\s*nenhum[ao]?\b/iu,
  /\bnenhum[ao]\s+d(essas?|esses?)\b/iu,
  /^\s*none\b/iu,
  /\bnone\s+of\s+(these|those|them)\b/iu,
  /^\s*otr[ao]s?\s*$/iu,
  /^\s*outr[ao]s?\s*$/iu,
  /^\s*(another|other)\s*(one)?\s*$/iu,
];

/**
 * "None of these" escape hatch. A buyer who wants something outside the shown
 * page must be able to say so: without this the thread dead-ends (we re-ask the
 * same question forever) or, worse, anchors to the wrong property permanently.
 * Pure, deterministic, $0 — mirrors detect-human-intent.ts.
 */
export function isNoneOfTheseReply(text: string, listingCount: number): boolean {
  return (
    pickedNumber(text) === shownCount(listingCount) + 1 ||
    NONE_PATTERNS.some((re) => re.test(text))
  );
}

/** How many of `listingCount` listings the question shows with a number. */
const shownCount = (listingCount: number) =>
  Math.min(listingCount, DISAMBIGUATION_PAGE_SIZE);

/** Digits, or a word where nothing else fits: "the one in Belgrano" is no 1. */
const WORDS: Record<string, number> = {
  uno: 1, una: 1, um: 1, uma: 1, one: 1,
  dos: 2, dois: 2, duas: 2, two: 2,
  tres: 3, três: 3, three: 3,
  cuatro: 4, quatro: 4, four: 4,
};
const WORD = `(?:${Object.keys(WORDS).join('|')})(?!\\p{L})`;
const NUMBERED = '(?:opci[oó]n|op[cç][aã]o|option|n[uú]mero|number|nro\\.?|n[oº°])';
/** "2", "la 2", "opción 2", "la dos", "option two". */
const NUMBER =
  `(?:(?:(?:el|la|o|a|the)\\s+)?(?:${NUMBERED}\\s*)?#?\\s*(\\d{1,2})(?!\\d)` +
  `|(?:(?:el|la|o|a)\\s+|(?:(?:la|a|the)\\s+)?${NUMBERED}\\s+)(${WORD}))`;
/** The same after a verb, where "ver 2" may be two of them. */
const NUMBER_AFTER_VERB = NUMBER.replace(
  '(?:(?:el|la|o|a|the)\\s+)?(?:',
  `(?=(?:la|a|the|#|${NUMBERED})(?!\\p{L}))(?:(?:la|a|the)\\s+)?(?:`,
);
/** Spanish opens a question before the number: "¿La 2 tiene cochera?" */
const START = '^[\\s¿¡]*';
const LEAD_IN =
  '(?:(?:s[ií]|ok|okay|okey|dale|bueno|perfecto|genial|claro|hola|yes|yeah|yep|sure|great|hi|sim|bom|certo|oi)[\\s,.!¿¡]+)*';
const POLITE =
  '(?:[\\s,.!]*(?:por\\s?fa(?:vor)?|please|pls|gracias|thanks|thank you|obrigad[oa]))*[\\s.!?)]*$';
/** What may follow: "la 2 el sábado", "la 2 tiene cochera?", not "a 2 cuadras". */
const GOES_ON =
  '(?=[^\\S\\n]*\\n|\\s*(?:$|[.,;:!?¿¡)]|(?:tiene|tem|has|is|does|est[áa]|queda|fica|acepta|aceita|cu[áa]nto|quanto|cuesta|custa|por\\s?fa(?:vor)?|please|pls|el|este|on|this|no (?:s[áa]bado|domingo|fim|final|dia|pr[óo]ximo)|neste|nesta|me (?:gusta|gust[oó]|interesa|sirve|encanta|encant[oó]|conviene|queda|parece|interessa|agrada|serve)|looks|sounds|works|seems|ma[ñn]ana|amanh[ãa]|tomorrow|hoy|hoje|today)(?!\\p{L})))';
const VERB =
  '(?<!\\p{L})(?:visitar|ver|conocer|conhecer|visit|see|tour|quiero|prefiero|elijo|quero|prefiro|escolho|want|prefer|pick|choose|take|like|visita a|visit to|me interesa|me gusta|me gust[oó]|interested in|interesse n|gostei d)\\s*';
/** "Quiero el 2": in these it is no date, as in "visitar el 2 de enero". */
const CHOOSE =
  '(?<!\\p{L})(?:quiero|prefiero|elijo|me quedo con|me interesa|me gusta(?: m[áa]s)?|me gust[oó](?: m[áa]s)?|quero|prefiro|escolho|fico com|vou com|gostei d)\\s*(?:el|o)\\s+';
const PICKED_NUMBER = [
  new RegExp(`${START}${LEAD_IN}${NUMBER}${POLITE}`, 'iu'),
  new RegExp(`${START}${LEAD_IN}${NUMBER_AFTER_VERB}${GOES_ON}`, 'iu'),
  new RegExp(`${VERB}${NUMBER_AFTER_VERB}${GOES_ON}`, 'iu'),
  new RegExp(`${CHOOSE}(\\d{1,2})(?!\\d)${GOES_ON}`, 'iu'),
  // "El 2 me interesa"
  new RegExp(
    `${START}${LEAD_IN}(?:el|o)\\s+(\\d{1,2})\\s+me (?:gust|interes|sirv|encant|convien|qued|parec|agrad|serv)`,
    'iu',
  ),
  // "2" and then a question, sent as one message or two.
  new RegExp(`${START}${LEAD_IN}${NUMBER}[^\\S\\n]*(?:\\n(?!\\s*\\d)|(?=[¿¡]))`, 'iu'),
];
/** "2", "dos", "2da": said alone, there is nothing else it could be. */
const ALONE = new RegExp(`${START}${LEAD_IN}(${WORD})${POLITE}`, 'iu');
/** "La segunda", "visitar a primeira", "the third one"; "na segunda" is a Monday. */
const ORDINALS = [
  ['primer[ao]?|primeir[ao]|first', '1(?:r[ao]|er|st|[ªº])'],
  ['segund[ao]|second', '2(?:d[ao]|nd|[ªº])'],
  ['tercer[ao]?|terceir[ao]|third', '3(?:r[ao]|er|rd|[ªº])'],
  ['cuart[ao]|quart[ao]|fourth', '4(?:t[ao]|th|[ªº])'],
];
const ONE = '(?:\\s+(?:opci[oó]n|op[cç][aã]o|option|one))?';
const PICKED_ORDINAL = ORDINALS.map(
  ([word, short]) =>
    new RegExp(
      `(?:${START}${LEAD_IN}|${VERB}\\s)\\s*(?:(?:la|el|a|o|the)\\s+(?:${word}|${short})|${short})${ONE}(?:${POLITE}|(?!-feira)${GOES_ON})`,
      'iu',
    ),
);
/** "La 2 no me gusta" picks nothing. */
const REFUSED = /(?<!\p{L})(?:no|not|don['’]?t|n[ãa]o)\s+(?:me|quiero|quero|want|like|the|la|gost\p{L}*)(?!\p{L})/iu;

const pickedNumber = (raw: string): number | null => {
  const text = withoutKeycaps(raw);
  if (REFUSED.test(text)) return null;
  for (const re of [...PICKED_NUMBER, ALONE]) {
    const match = re.exec(text);
    const said = match?.[1] ?? match?.[2];
    if (said) return WORDS[said.toLowerCase()] ?? Number(said);
  }
  const ordinal = PICKED_ORDINAL.findIndex((re) => re.test(text));
  return ordinal === -1 ? null : ordinal + 1;
};

const TIME_VERB =
  '(?:(?:quiero|quisiera|prefiero|elijo|me sirve|me queda bien|me quedo con|reserv[aá]me|quero|prefiro|escolho|pode ser|fico com|i want|i prefer|i(?:[\'’]ll| will) take|let[\'’]?s do|book(?: me)?)\\s+)?';
const TIME = `(?:${NUMBER}|(${WORD})|${ORDINALS.map(
  ([word, short]) => `((?:(?:la|el|a|o|the)\\s+)?${short}${ONE}|(?:la|el|a|o|the)\\s+(?:${word})${ONE})`,
).join('|')})`;
/** "La 1 me sirve", "2 works for me" */
const SUITS =
  '(?:[\\s,.!]*(?:me (?:sirve|va(?: bien)?|queda (?:bien|perfecto|genial|c[oó]modo))|est[áa] (?:bien|perfecto|genial)|perfecto|perfeito|genial|dale|listo|serve(?: (?:para|pra) mim)?|(?:é|fica|est[áa]) (?:bom|[oó]tim[oa]|perfeito|bem)|pode ser|funciona(?: (?:para|pra) (?:m[ií]|mim))?|works(?: (?:for me|great|fine|well|perfectly))*|is (?:good|fine|great|perfect|ok)|(?:looks|sounds) (?:good|great|fine)|perfect|great|good|fine|ok|okay)(?!\\p{L}))*';
const PICKED_TIME = new RegExp(`${START}${LEAD_IN}${TIME_VERB}${TIME}${SUITS}${POLITE}`, 'iu');
/** 1️⃣ is a 1 with two marks behind it. */
const withoutKeycaps = (text: string) => text.replace(/[\uFE0F\u20E3]/gu, '');
/** In Portuguese these are also Monday and Wednesday. */
const WEEKDAY = /(?<!\p{L})a\s+(?:segunda|quarta)(?!\p{L}|\s+op[cç][aã]o)/iu;

/**
 * The offered visit time a reply picks, counted from 0. It books, so the whole
 * message has to be the pick: "la 2 el sábado" may be another time.
 */
export function pickedTimeIndex(text: string, offered: number): number | null {
  const match = WEEKDAY.test(text) ? null : PICKED_TIME.exec(withoutKeycaps(text));
  if (!match) return null;
  const [, digits, word, alone, ...ordinals] = match;
  const said = digits ?? word ?? alone;
  const picked = said
    ? (WORDS[said.toLowerCase()] ?? Number(said))
    : ordinals.findIndex(Boolean) + 1;
  return picked >= 1 && picked <= offered ? picked - 1 : null;
}

/**
 * The listing a number stands for ("2", "la 2", "visit the second one"), counted from 0. Undefined when the reply
 * is no number, null when that number had no listing beside it.
 */
export function pickedListingIndex(
  text: string,
  listingCount: number,
): number | null | undefined {
  const picked = pickedNumber(text);
  if (picked === null) return undefined;
  return picked >= 1 && picked <= shownCount(listingCount) ? picked - 1 : null;
}

/**
 * Pure builder — no DB access. Returns a numbered list of the caller-supplied
 * listings wrapped with a localized intro and outro, ready to send as a
 * WhatsApp message. At most DISAMBIGUATION_PAGE_SIZE entries are rendered; a
 * longer roster gets a narrowing hint instead of extra lines. The final
 * numbered option is always "none of these".
 *
 * The caller is responsible for passing at least two listings; the builder
 * renders whatever it receives (gating lives in the caller).
 * The buyer reads the label, so it may only hold what the agent shows publicly.
 */
export function buildDisambiguation(input: {
  listings: DisambiguationListing[];
  locale: ChatLocale;
}): string {
  const msgs = getMessages(chatToCatalogLocale(input.locale));
  const { intro, outro, more, none } = msgs.ai.disambiguate;

  const shown = input.listings.slice(0, DISAMBIGUATION_PAGE_SIZE);
  const lines = shown.map((l, i) => `${i + 1}. ${l.label.trim()}`);
  // The escape hatch is numbered one past the shown page, NOT one past the full
  // roster, so the number the buyer types always matches what they can see.
  lines.push(`${shown.length + 1}. ${none}`);

  const parts = [intro, ...lines];
  if (input.listings.length > DISAMBIGUATION_PAGE_SIZE) parts.push(more);
  parts.push(outro);

  return parts.join('\n');
}
