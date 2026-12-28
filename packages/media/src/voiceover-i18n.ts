import type { ListingMeta } from './types';
import { cardinalEs, spellIntegersInText } from './number-to-words-es';
import { cardinalPt, spellIntegersInTextPt } from './number-to-words-pt';

export type Lang = 'en' | 'es' | 'pt';

export const SUPPORTED_LANGUAGES: Lang[] = ['en', 'es', 'pt'];

/** Map an app locale (es-AR | en | pt-BR | …) to a pipeline voiceover language. */
export function localeToLang(locale: string | null | undefined): Lang {
  if (!locale) return 'en';
  if (locale.startsWith('es')) return 'es';
  if (locale.startsWith('pt')) return 'pt';
  return 'en';
}

/** Overlay price text for a listing with no published price. */
export const PRICE_ON_REQUEST: Record<Lang, string> = {
  en: 'Price on request',
  es: 'Precio a consultar',
  pt: 'Preço sob consulta',
};

interface Phrases {
  welcome: (addr: string) => string;
  bedsBaths: (beds: number, baths: number) => string;
  bedsOnly: (beds: number) => string;
  sqft: (n: string) => string;
  sqm: (n: string) => string;
  offered: (price: string, operation: ListingMeta['operationType']) => string;
  cta: string;
}

const PHRASES: Record<Lang, Phrases> = {
  en: {
    welcome: (a) => `Welcome to ${a}.`,
    bedsBaths: (b, ba) =>
      `${b} bedroom${b === 1 ? '' : 's'}, ${ba} bathroom${ba === 1 ? '' : 's'}.`,
    bedsOnly: (b) => `${b} bedroom${b === 1 ? '' : 's'}.`,
    sqft: (n) => `${n} square feet.`,
    sqm: (n) => `${n} square meters.`,
    offered: (p, op) => {
      const price = stripDigitGrouping(p);
      if (op === 'rent') return `For rent at ${price} per month.`;
      if (op === 'temporary') return `Short-term rental at ${price}.`;
      return `Offered at ${price}.`;
    },
    cta: 'Schedule a viewing today.',
  },
  es: {
    // Spell every number out so the TTS never reads raw digits in Spanish:
    // the street number ("Honduras cuatro mil ochocientos"), the counts with
    // their apocope ("un baño", not "uno baño"), the area, and the price.
    welcome: (a) => `Bienvenido a ${spellIntegersInText(a)}.`,
    bedsBaths: (b, ba) =>
      `${cardinalEs(b, { apocope: true })} ${b === 1 ? 'dormitorio' : 'dormitorios'}, ` +
      `${cardinalEs(Math.floor(ba), { apocope: true })} ${ba < 2 ? 'baño' : 'baños'}${ba % 1 ? ' y medio' : ''}.`,
    bedsOnly: (b) =>
      `${cardinalEs(b, { apocope: true })} ${b === 1 ? 'dormitorio' : 'dormitorios'}.`,
    sqft: (n) =>
      `${cardinalEs(Number(n), { apocope: true })} pie${Number(n) === 1 ? '' : 's'} cuadrado${Number(n) === 1 ? '' : 's'}.`,
    sqm: (n) =>
      `${cardinalEs(Number(n), { apocope: true })} metro${Number(n) === 1 ? '' : 's'} cuadrado${Number(n) === 1 ? '' : 's'}.`,
    offered: (p, op) => {
      const price = spellPriceEs(p);
      if (op === 'sale') return `En venta por ${price}.`;
      if (op === 'rent') return `En alquiler por ${price} por mes.`;
      if (op === 'temporary') return `En alquiler temporal por ${price}.`;
      return `Precio: ${price}.`;
    },
    // Read the same in Argentina, Mexico and Spain.
    cta: 'Coordinemos una visita hoy.',
  },
  pt: {
    // Spell numbers out (same rationale as es): street number, counts, area,
    // and price+currency, so the pt-BR voice never reads raw digits.
    welcome: (a) => `Bem-vindo a ${spellIntegersInTextPt(a)}.`,
    bedsBaths: (b, ba) =>
      `${cardinalPt(b)} quarto${b === 1 ? '' : 's'}, ` +
      `${cardinalPt(Math.floor(ba))} banheiro${ba < 2 ? '' : 's'}${ba % 1 ? ' e meio' : ''}.`,
    bedsOnly: (b) => `${cardinalPt(b)} quarto${b === 1 ? '' : 's'}.`,
    sqft: (n) =>
      `${cardinalPt(Number(n))} pé${Number(n) === 1 ? '' : 's'} quadrado${Number(n) === 1 ? '' : 's'}.`,
    sqm: (n) =>
      `${cardinalPt(Number(n))} metro${Number(n) === 1 ? '' : 's'} quadrado${Number(n) === 1 ? '' : 's'}.`,
    offered: (p, op) => {
      const price = spellPricePt(p);
      if (op === 'sale') return `À venda por ${price}.`;
      if (op === 'rent') return `Para alugar por ${price} por mês.`;
      if (op === 'temporary') return `Aluguel por temporada por ${price}.`;
      return `Preço: ${price}.`;
    },
    cta: 'Agende uma visita hoje.',
  },
};

// Thousands-grouping separators we strip before handing a number to the TTS:
// comma, period, regular space, narrow / thin / non-breaking spaces.
const GROUP_SEP = '[.,\\u202f\\u00a0\\u2009 ]';

/**
 * Remove thousands separators from any number in a string so a multilingual
 * TTS reads it whole. Without this, ElevenLabs reads "1,200" as "one point two
 * hundred" in Spanish (comma = decimal separator) and "1.200" the same way in
 * English. Only a separator followed by complete groups of exactly three digits
 * to the end of the number is stripped — a real 1- or 2-digit decimal like
 * "12,5" is left intact.
 */
export function stripDigitGrouping(s: string): string {
  return s.replace(
    new RegExp(`(\\d)${GROUP_SEP}(?=\\d{3}(?:${GROUP_SEP}\\d{3})*(?!\\d))`, 'g'),
    '$1',
  );
}

// Spanish currency nouns, keyed by ISO code. Markets we serve plus a few
// neighbours. A code outside this map falls back to a digit reading.
const CURRENCY_WORDS_ES: Record<string, string> = {
  ARS: 'pesos',
  MXN: 'pesos',
  CLP: 'pesos',
  COP: 'pesos',
  UYU: 'pesos',
  USD: 'dólares',
  EUR: 'euros',
  GBP: 'libras',
  BRL: 'reales',
  AED: 'dirhams',
};

/**
 * Spell a formatted price string ("ARS 24.500.000", "USD 1,200,000") into
 * Spanish words with its currency noun — "veinticuatro millones quinientos mil
 * pesos". The integer is read whole, never digit-by-digit, and a round million
 * takes the "…de pesos" form ("un millón de pesos"). Falls back to the
 * grouping-stripped digits when there's nothing safe to spell: an unknown
 * currency, no integer ("Price on request"), or a genuine decimal part.
 */
export function spellPriceEs(price: string): string {
  // Strip thousands grouping first; a genuine decimal (digit-separator-digit)
  // survives, which lets us detect and bail on it just below.
  const stripped = stripDigitGrouping(price);
  const code = (stripped.match(/[A-Za-z]{2,3}/)?.[0] ?? '').toUpperCase();
  const word = CURRENCY_WORDS_ES[code];
  const intToken = stripped.match(/\d+/)?.[0];
  const hasDecimal = /\d[.,]\d/.test(stripped);
  if (!word || !intToken || hasDecimal) return stripped;
  const value = parseInt(intToken, 10);
  // A round million reads "un millón de pesos"; anything with thousands/units
  // after the million drops the "de" ("veinticuatro millones quinientos mil…").
  const de = value >= 1_000_000 && value % 1_000_000 === 0 ? ' de' : '';
  return `${cardinalEs(value, { apocope: true })}${de} ${word}`;
}

// Portuguese currency nouns (same markets as es). Unknown code → digit reading.
const CURRENCY_WORDS_PT: Record<string, string> = {
  ARS: 'pesos',
  MXN: 'pesos',
  CLP: 'pesos',
  COP: 'pesos',
  UYU: 'pesos',
  USD: 'dólares',
  EUR: 'euros',
  GBP: 'libras',
  BRL: 'reais',
  AED: 'dirhams',
};

/** Portuguese counterpart of spellPriceEs — "vinte e quatro milhões e
 *  quinhentos mil pesos", with "…de reais" for a round million. Same fallbacks
 *  (unknown currency / no integer / decimal → grouping-stripped digits). */
export function spellPricePt(price: string): string {
  const stripped = stripDigitGrouping(price);
  const code = (stripped.match(/[A-Za-z]{2,3}/)?.[0] ?? '').toUpperCase();
  const word = CURRENCY_WORDS_PT[code];
  const intToken = stripped.match(/\d+/)?.[0];
  const hasDecimal = /\d[.,]\d/.test(stripped);
  if (!word || !intToken || hasDecimal) return stripped;
  const value = parseInt(intToken, 10);
  const de = value >= 1_000_000 && value % 1_000_000 === 0 ? ' de' : '';
  return `${cardinalPt(value)}${de} ${word}`;
}

/** Build the voiceover narration text for a listing in the given language. */
export function buildScriptFor(meta: ListingMeta, lang: Lang): string {
  const p = PHRASES[lang];
  const parts: string[] = [p.welcome(meta.address)];
  if (meta.beds && meta.baths) parts.push(p.bedsBaths(meta.beds, meta.baths));
  else if (meta.beds) parts.push(p.bedsOnly(meta.beds));
  // Areas are emitted as bare digits ("1200"), never locale-grouped, so the
  // TTS never mistakes a grouping separator for a decimal point. Whole units:
  // sizes are stored with decimals, which nobody says out loud.
  if (meta.sqft) parts.push(p.sqft(String(Math.round(meta.sqft))));
  else if (meta.sqm) parts.push(p.sqm(String(Math.round(meta.sqm))));
  // "En venta por Precio a consultar" is not a sentence: say it on its own.
  parts.push(
    !meta.price || Object.values(PRICE_ON_REQUEST).includes(meta.price)
      ? `${PRICE_ON_REQUEST[lang]}.`
      : p.offered(meta.price, meta.operationType),
  );
  parts.push(p.cta);
  return parts.join(' ');
}
