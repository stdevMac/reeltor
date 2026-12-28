import { describe, expect, it } from 'vitest';
import { guessMarket } from './market-inference';

describe('guessMarket', () => {
  it.each([
    ['Puebla', 'es-AR', 'America/Mexico_City', 'MX'],
    ['Doral', 'es-AR', 'America/New_York', 'US'],
    ['Birmingham, AL', 'en', 'America/Chicago', 'US'],
    ['Birmingham', 'en', 'Europe/London', 'UK'],
    ['Birmingham', 'en', '', 'UK'],
    ['Albuquerque, New Mexico', 'en', '', 'US'],
    ['Orlando', 'pt-BR', 'America/New_York', 'US'],
    ['São Paulo', 'en', 'America/New_York', 'BR'],
    ['Ciudad de México', 'es-AR', '', 'MX'],
    ['Palermo', 'en', 'America/Argentina/Buenos_Aires', 'AR'],
    ['Córdoba', 'es-AR', 'Europe/Madrid', 'ES'],
    ['Tandil', 'es-AR', 'UTC', 'AR'],
  ])('%s (%s, %s) is %s', (city, locale, zone, market) => {
    expect(guessMarket(city, locale, zone)).toBe(market);
  });
});
