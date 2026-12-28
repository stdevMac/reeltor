import {
  findPhoneNumbersInText,
  type CountryCode,
} from 'libphonenumber-js/max';
import type { MarketCode } from '@reeltor/listings';
import { normalizePhoneE164 } from './normalize-phone';

// Server only: the numbering metadata is far too large for the browser bundle.
// Forms use normalizePhoneE164, which has none.

const COUNTRY: Record<MarketCode, CountryCode> = {
  AR: 'AR',
  BR: 'BR',
  UAE: 'AE',
  US: 'US',
  MX: 'MX',
  ES: 'ES',
  UK: 'GB',
};

/** The links that are a phone: wa.me/5491155554444, api.whatsapp.com/send?phone=... */
const PHONE_LINK_RE =
  /(?:https?:\/\/)?(?:www\.)?(?:wa\.me\/|api\.whatsapp\.com\/send\/?\?(?:[^\s#]*&)?phone=)(?:\+|%2b)?(\d{8,15})(?!\d)\S*/gi;

const CURRENCY =
  'usd|ars|brl|aed|dhs?|mxn|eur|gbp|pesos|d[oó]lar(?:es)?|dollars?|reais|euros?|pounds?|dirhams?';
const FIGURE = '\\d(?:[\\d.,]*\\d)?';

/**
 * Figures the numbering plans cannot tell from a phone. Each is replaced by a
 * separator before looking, so the rest of the sentence is still searched.
 */
const NOT_A_PHONE: RegExp[] = [
  // Emails and links: portals number their listings with as many digits.
  /[\p{L}\d._%+-]+@[\p{L}\d.-]+\.\p{L}{2,}/gu,
  /(?<![\p{L}\d])(?:[a-z][a-z\d+.-]*:\/\/|www\.)\S+/giu,
  /(?<![\p{L}\d.-])(?=[\p{L}\d.-]*\p{L}[\p{L}\d-]*\.)(?:[\p{L}\d-]+\.)+(?:[a-z]{2,6}\/\S*|(?:com|net|org|co|ar|br|es|mx|ae|uk)(?![\p{L}\d]))/giu,
  // Identity numbers and postcodes, by shape and by name.
  /(?<!\d)\d{3}\.\d{3}\.\d{3}-\d{2}(?!\d)/g,
  /(?<!\d)\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}(?!\d)/g,
  /\b(?:cpf|cnpj|cep|dni|cuit|nie|rg|zip)\b(?:[\s:.#]|é|es|is|n[ºo°]){0,8}\d[\d./-]*/gi,
  // Dates: 27-12-2026, 2026/12/27, 20 01 2027. A date stands alone, unlike the
  // date-shaped middle of "612-34-56-78".
  /(?<![\d+][-./]?)(?:19|20)\d{2}([-./])\d{1,2}\1\d{1,2}(?![-./]?\d)/g,
  /(?<![\d+][-./]?)(?:0?[1-9]|[12]\d|3[01])([-./])(?:0?[1-9]|[12]\d|3[01])\1(?:(?:19|20)\d{2}|\d{2})(?![-./]?\d)/g,
  /(?<![\d+][-.\s]?)(?:0?[1-9]|[12]\d|3[01])\s(?:0?[1-9]|1[0-2])\s20\d{2}(?!\d|[-.]\d|\s\d{3})/g,
  // Money, by the mark right next to it. A mark between two figures belongs to
  // the first one: "200000 usd 11 5555 4444".
  /(?<!\d[^\S\n]*)(?:[$€£]|\b(?:usd|ars|brl|aed|dhs?|mxn|eur|gbp))[^\S\n]*\d[\d.,]*/gi,
  new RegExp(
    `${FIGURE}[^\\S\\n]*(?:(?:mil|k)\\s+(?:de\\s+)?)?(?:[$€£]|(?:${CURRENCY})\\b)(?!\\s*\\d)`,
    'gi',
  ),
  new RegExp(
    `${FIGURE}[^\\S\\n]*(?:millones|milh[õo]es|million)\\b(?!\\s+(?:de\\s+)?(?:gracias|obrigad|thanks))`,
    'gi',
  ),
  /(?:budget|presupuesto|orçamento|price|precio|preço|valor)(?:\s*:|\s+(?:is|es|é|de|of|até|hasta))\s*\d[\d.,]*/gi,
  // Round amounts: 1150000000, 25000000, 450000.
  /(?<![\d+().-]\s?)[1-9]\d{1,4}000(?![\d.-])/g,
  /(?<![\d+])(?=\d{6,9}(?!\d))[1-9]\d*0{5,}(?!\d)/g,
  /(?<![\d+])[1-9]\d*0{7,}(?!\d)/g,
];

/** A size, a time or a scale. Also ordinary words: "am I", "mil gracias". */
const WITH_UNIT_RE = new RegExp(
  `(${FIGURE})[^\\S\\n]*(?:(m2|m²|mts?|metros|sq\\.?\\s?(?:ft|m)|sqft|sqm|ft2|ft²|km)|hs|hrs|h|am|pm|k|mil)(?![\\p{L}\\d])`,
  'giu',
);

const RANGE_RE =
  /(?<![\d)+./-]\s*)([1-9]\d{2,4}|\d{1,3}\.\d{3})(\s*-\s*|\s+)([1-9]\d{2,4}|\d{1,3}\.\d{3})(?!\d|[-./]\d|\s\d{3})/g;
const GROUPED_AMOUNT_RE = /(?<![\d+.])\d{1,3}(?:[.,]\d{3}){2,}(?![\d-])/g;

function isIncrease(from: string, to: string): boolean {
  const [low, high] = [from, to].map((s) => Number(s.replace('.', '')));
  return high! > low! && high! <= low! * 4;
}

function isRange(from: string, separator: string, to: string): boolean {
  if (!isIncrease(from, to)) return false;
  return separator.includes('-') || (from.endsWith('00') && to.endsWith('00'));
}

/** One phone and nothing else in `span`. */
function parseSpan(span: string, country?: CountryCode): string | null {
  const digits = span.replace(/\D/g, '').length;
  if (digits < 8 || digits > 17) return null;
  const [found] = findPhoneNumbersInText(span, country);
  return found?.number.number ?? null;
}

/**
 * Whether the digits before a unit word are a phone, or complete one. A valid
 * phone wins over the unit; one that was already complete without the figure
 * ("1155551234 15hs") leaves it a quantity.
 */
function isPartOfPhone(before: string, figure: string, country?: CountryCode): boolean {
  if (figure.replace(/\D/g, '').length >= 8) return true;
  const run = /\+?\(?\d[\d\s().+/-]*$/.exec(before)?.[0] ?? '';
  const endsInPhone = (digits: string) => {
    const parts = digits.trim().split(/\s+/);
    return parts.some((_, i) => parseSpan(parts.slice(i).join(' '), country));
  };
  return endsInPhone(run + figure) && !endsInPhone(run);
}

function withoutOtherFigures(
  text: string,
  market?: string | null,
  country?: CountryCode,
): string {
  let out = text
    .replace(PHONE_LINK_RE, ' +$1 ; ')
    .replace(/(?<!\p{L})tel:(?:\/\/)?/giu, 'tel ')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u00a0\u2000-\u200a\u202f]/g, ' ')
    .replace(/\(0\)/g, '')
    .replace(/(?<![\d+])00(?=[1-9])/g, '+')
    // Mexico dropped the 1 after its country code; people still write it.
    .replace(/(?<!\d)(\+?52)[\s-]*1[\s-]*(?=[2-9](?:[\s-]*\d){9}(?!\d))/g, '$1 ');
  for (const re of NOT_A_PHONE) out = out.replace(re, ' ; ');
  return out
    .replace(
      WITH_UNIT_RE,
      (all, figure: string, size: string | undefined, at: number, whole: string) => {
        const before = whole.slice(Math.max(0, at - 30), at);
        // "4550 5250 sqft"
        const low = size && /(?<!\d[\s().+/-]*)[1-9]\d{2,4}(?=[\s-]+$)/.exec(before)?.[0];
        if (low && isIncrease(low, figure)) return ' ; ';
        return isPartOfPhone(before, figure, country) ? all : ' ; ';
      },
    )
    .replace(RANGE_RE, (all, from: string, separator: string, to: string) =>
      isRange(from, separator, to) ? ' ; ' : all,
    )
    .replace(GROUPED_AMOUNT_RE, (all) =>
      // "612.345.678" is how Spaniards write a phone.
      market === 'ES' && /^[6-9]\d\d\.\d{3}\.(?!000)\d{3}$/.test(all) ? all : ' ; ',
    );
}

export interface PhoneInText {
  phone: string;
  /** The message around it, without the other figures. */
  before: string;
  after: string;
}

// Nobody leaves more numbers than this in one message.
const MAX_PHONES = 4;

/** The phone numbers in free text, in order. */
export function findPhonesInText(text: string, market?: string | null): PhoneInText[] {
  const country = market ? COUNTRY[market as MarketCode] : undefined;
  const clean = withoutOtherFigures(text, market, country);
  const found: PhoneInText[] = [];
  for (const run of clean.matchAll(/\+?\(?\d[\d\s().+/-]*/g)) {
    let before = clean.slice(0, run.index);
    // A full stop or line break right after the number stays with what follows.
    const rest = clean.slice(run.index + run[0].replace(/[\s.]+$/, '').length);
    let parts = run[0].trim().split(/\s+/);
    while (found.length < MAX_PHONES) {
      const hit = firstPhone(parts, country);
      if (!hit) break;
      const after = parts.slice(hit.end);
      before = [before, ...parts.slice(0, hit.start)].join(' ');
      found.push({ phone: hit.phone, before, after: [...after, rest].join(' ') });
      before = [before, ...parts.slice(hit.start, hit.end)].join(' ');
      parts = after;
    }
  }
  return found;
}

/**
 * "(305) 555-1234 3 beds": a number may share its run with other figures, so
 * try every stretch of it, longest first.
 */
function firstPhone(
  parts: string[],
  country?: CountryCode,
): { phone: string; start: number; end: number } | null {
  for (let size = Math.min(parts.length, 9); size > 0; size--) {
    for (let start = 0; start + size <= parts.length; start++) {
      const end = start + size;
      const stretch = parts.slice(start, end);
      const phone = parseSpan(stretch.join(' '), country);
      if (!phone) continue;
      // Where lengths vary ("+49 151 2345678 2") a room count can fit too.
      const shorter =
        size > 1 && /^\d{1,2}$/.test(stretch.at(-1)!)
          ? parseSpan(stretch.slice(0, -1).join(' '), country)
          : null;
      return {
        phone: normalizePhoneE164(shorter ?? phone)!,
        start,
        end: shorter ? end - 1 : end,
      };
    }
  }
  return null;
}

/**
 * First phone number in free text, or null. Local numbers are read as the
 * market's. A number that lacks its area code is null: the caller asks for it.
 */
export function findPhoneInText(text: string, market?: string | null): string | null {
  return findPhonesInText(text, market)[0]?.phone ?? null;
}

const words = (list: string) => new Set(list.split(/\s+/).filter(Boolean));
const CONTACT_WORDS = words(`
  number phone cell cellphone mobile whatsapp whats wsp wpp wasap watsap wa zap
  numero nro telefono telefone tel cel celu celular movil`);
const CORRECTION_WORDS = words(`
  sorry oops wrong mistake typo correct correction corrected meant actually
  perdon perdona disculpa disculpas equivoque confundi corrijo correccion correcto error quise
  desculpa desculpe errei errado corrigindo correcao correto certo opa`);
/** All that may surround a buyer's own number. Any other word is about more. */
const PLAIN_WORDS = new Set([
  ...CONTACT_WORDS,
  ...CORRECTION_WORDS,
  ...words(`
    my mi meu new nuevo novo hi hello hola oi ola ok yes si sim no not nope wait
    it its is isnt was the this that a i at on right please thanks thank you
    es era el este en realidad decir me al por favor gracias
    e o este na verdade foi eh obrigado obrigada`),
]);
const OWN_NUMBER_RE = new RegExp(
  `\\b(?:my|mi|meu)(?: (?:new|nuevo|novo|correct|right|real))?(?: (?:${[...CONTACT_WORDS].join('|')}))+(?: (?:is|es|e|eh|its|no|actually))*$`,
);
const REACH_ME_RE =
  /\b(?:(?:call|text|message|whatsapp|reach) me|llam[ae]me|llamenme|escrib[ie]me|escribanme|me (?:liga|ligue|chama|chame))(?: (?:at|on|al|a|no|en|em|to|por|whatsapp|wsp))*$/;

const SOMEONE =
  'wife|husband|spouse|partner|girlfriend|boyfriend|brother|sister|mother|mom|father|dad|son|daughter|friend|boss|agent|realtor|broker|lawyer|assistant' +
  '|espos[oa]|marido|mujer|novi[oa]|pareja|herman[oa]|madre|mama|padre|papa|hij[oa]|amig[oa]|jef[ea]|agente|corredora?|abogad[oa]|asistente' +
  '|mulher|namorad[oa]|irmao|irma|mae|pai|filh[oa]|chefe|corretora?|advogad[oa]';
const NUMBER_WORDS = `(?:(?:${[...CONTACT_WORDS].join('|')}) ?)+`;
const IS = '(?: ?(?:is|es|e|eh))?';
/** "my wife's number is", "el celular de mi hermano:", "call my agent at", "I called" */
const SOMEONE_BEFORE_RE = new RegExp(
  `\\b(?:(?:${SOMEONE})s? ${NUMBER_WORDS}${IS}` +
    `|${NUMBER_WORDS}(?:de|del|do|da|of) (?:(?:my|mi|meu|minha|the|el|la|o|a) )?(?:${SOMEONE})${IS}` +
    `|(?:my|mi|meu|minha) (?:${SOMEONE}) (?:is|es|e|at|on|al|no)|i called|liguei(?: (?:para|pro|no))?)$`,
);
/** "... is my wife", "... es de mi hermano" */
const SOMEONE_AFTER_RE = new RegExp(
  `^(?:is|es|e|eh) (?:(?:de|do|da) )?(?:my|mi|meu|minha) (?:${SOMEONE})s?\\b`,
);

const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f'’]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\d.,;:!?\n]+/gu, ' ');
const clause = (text: string) => text.replace(/[.,;:!?\n]/g, ' ').replace(/\s+/g, ' ').trim();
/** The sentence a number is in, before it; what comes after a comma is another matter. */
const leadOf = (before: string) =>
  plain(before).split(/[.;!?\n]/).filter((s) => s.trim()).at(-1) ?? '';

/** Whether the buyer says the number is another person's, so it is no way to reach them. */
export function isSomeoneElsesNumber({ before, after }: PhoneInText): boolean {
  const lead = clause(leadOf(before));
  return (
    !OWN_NUMBER_RE.test(lead) &&
    (SOMEONE_BEFORE_RE.test(lead) || SOMEONE_AFTER_RE.test(clause(plain(after))))
  );
}

/**
 * Whether a number in a later message replaces the one the buyer already left.
 * Buyers also mention other people's numbers, so it has to be a bare number, a
 * correction ("sorry, it's ...") or said to be their own ("mi número es ...").
 */
export function isOwnNewNumber({ before, after }: PhoneInText): boolean {
  const isPlain = (text: string) =>
    clause(text)
      .split(' ')
      .every((word) => !word || /^\d+$/.test(word) || PLAIN_WORDS.has(word));

  const lead = leadOf(before);
  const [tail = ''] = plain(after).split(/[.,;:!\n]/);
  const near = clause(lead.split(/[,:]/).at(-1) || lead);
  if (OWN_NUMBER_RE.test(clause(lead)) || REACH_ME_RE.test(near)) return true;
  // "Is this the right number: ...?" asks about somebody else's.
  return !tail.includes('?') && isPlain(lead) && isPlain(tail);
}
