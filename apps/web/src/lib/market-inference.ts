import type { MarketCode } from '@reeltor/listings/markets';

type Hints = Array<[MarketCode, RegExp]>;

/** Matched without accents, in lower case. */
const PLACES: Hints = [
  ['AR', /\b(argentina|buenos\s*aires|caba|recoleta)\b/],
  ['BR', /\b(brasil|brazil|sao\s*paulo|rio\s*de\s*janeiro|florianopolis|curitiba)\b/],
  ['UAE', /\b(uae|emirates|dubai|abu\s*dhabi)\b/],
  ['MX', /(?<!new\s)\bmexico\b|\bcdmx\b/],
  ['ES', /\b(spain|espana|madrid|barcelona)\b/],
  ['UK', /\b(uk|united\s*kingdom|london)\b/],
  ['US', /\b(usa|united\s*states|new\s*mexico|miami|austin|new\s*york|los\s*angeles|chicago|houston)\b/],
];
/** Other countries have one of these too, so the visitor's clock decides first. */
const SHARED_NAMES: Hints = [
  ['AR', /\b(palermo|cordoba|rosario|mendoza)\b/],
  ['MX', /\b(guadalajara|monterrey)\b/],
  ['ES', /\b(valencia|malaga)\b/],
  ['UK', /\b(manchester|birmingham)\b/],
];
const TIME_ZONES: Hints = [
  ['AR', /^America\/(Argentina\/|Buenos_Aires$|Cordoba$|Rosario$|Mendoza$)/],
  ['BR', /^America\/(Sao_Paulo|Bahia|Fortaleza|Recife|Belem|Manaus|Cuiaba|Campo_Grande|Porto_Velho|Rio_Branco|Boa_Vista|Maceio|Araguaina|Santarem|Noronha|Eirunepe)$/],
  ['MX', /^America\/(Mexico_City|Cancun|Merida|Monterrey|Matamoros|Chihuahua|Ciudad_Juarez|Ojinaga|Hermosillo|Tijuana|Mazatlan|Bahia_Banderas)$/],
  ['US', /^(America\/(New_York|Detroit|Chicago|Denver|Boise|Phoenix|Los_Angeles|Anchorage|Juneau|Indiana\/.*|Indianapolis|Kentucky\/.*|Louisville|Menominee|North_Dakota\/.*)|Pacific\/Honolulu)$/],
  ['ES', /^(Europe\/Madrid|Africa\/Ceuta|Atlantic\/Canary)$/],
  ['UK', /^Europe\/(London|Belfast)$/],
  ['UAE', /^Asia\/Dubai$/],
];

const find = (hints: Hints, text: string) =>
  hints.find(([, re]) => re.test(text))?.[0] ?? null;

export function marketFromLocale(locale: string): MarketCode {
  if (locale.startsWith('es')) return 'AR';
  if (locale.startsWith('pt')) return 'BR';
  return 'US';
}

/** A first guess for the person to confirm, never the last word. */
export function guessMarket(city: string, locale: string, timeZone = ''): MarketCode {
  const place = city
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
  return (
    find(PLACES, place) ??
    find(TIME_ZONES, timeZone) ??
    find(SHARED_NAMES, place) ??
    marketFromLocale(locale)
  );
}
