import type { MarketCode } from '@reeltor/listings/markets';

const CITY_HINTS: Array<[MarketCode, RegExp]> = [
  ['AR', /\b(argentina|buenos\s*aires|caba|palermo|recoleta|cordoba|córdoba|rosario|mendoza)\b/],
  ['BR', /\b(brasil|brazil|sao\s*paulo|são\s*paulo|rio\s*de\s*janeiro|florianopolis|florianópolis|curitiba)\b/],
  ['UAE', /\b(uae|emirates|dubai|abu\s*dhabi)\b/],
  ['MX', /\b(mexico|méxico|cdmx|ciudad\s*de\s*méxico|mexico\s*city|guadalajara|monterrey)\b/],
  ['ES', /\b(spain|españa|madrid|barcelona|valencia|malaga|málaga)\b/],
  ['UK', /\b(uk|united\s*kingdom|london|manchester|birmingham)\b/],
  ['US', /\b(usa|u\.s\.|united\s*states|miami|austin|new\s*york|los\s*angeles|chicago|houston)\b/],
];

export function marketFromLocale(locale: string): MarketCode {
  if (locale.startsWith('es')) return 'AR';
  if (locale.startsWith('pt')) return 'BR';
  return 'US';
}

export function inferMarketFromCity(city: string): MarketCode | null {
  const normalized = city
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
  for (const [market, re] of CITY_HINTS) {
    if (re.test(normalized)) return market;
  }
  return null;
}

export function inferMarketFromCityOrLocale(city: string, locale: string): MarketCode {
  return inferMarketFromCity(city) ?? marketFromLocale(locale);
}
