import { describe, it, expect } from 'vitest';
import { statsLine, numberLocaleForLang } from '../src/overlay-stats';

describe('numberLocaleForLang', () => {
  it('maps the three supported voiceover languages', () => {
    expect(numberLocaleForLang('en')).toBe('en-US');
    expect(numberLocaleForLang('es')).toBe('es-AR');
    expect(numberLocaleForLang('pt')).toBe('pt-BR');
  });
});

describe('statsLine', () => {
  it('uses Spanish abbreviations and dot grouping for es', () => {
    const line = statsLine({ beds: 3, baths: 2, sqm: 1100 }, { lang: 'es' });
    expect(line).toBe('3 dorm  ·  2 baños  ·  1.100 m²');
  });

  it('uses Portuguese abbreviations for pt', () => {
    const line = statsLine({ beds: 2, baths: 1, sqm: 84 }, { lang: 'pt' });
    expect(line).toBe('2 quartos  ·  1 banheiro  ·  84 m²');
  });

  it('uses imperial units and comma grouping for a sqft market', () => {
    expect(statsLine({ baths: 2.5 }, { lang: 'en' })).toMatch(/^2\.5 /);
    expect(statsLine({ baths: 2.5 }, { lang: 'es' })).toMatch(/^2,5 /);
    const line = statsLine({ beds: 4, baths: 3, sqft: 2450 }, { lang: 'en' });
    expect(line).toBe('4 bd  ·  3 ba  ·  2,450 ft²');
  });

  it('converts stored m2 to ft2 when the market is imperial', () => {
    const line = statsLine({ sqm: 100 }, { lang: 'en', areaUnit: 'sqft' });
    expect(line).toBe('1,076 ft²');
  });

  it('singularizes the localized bedroom and bathroom nouns', () => {
    expect(statsLine({ beds: 1, baths: 1 }, { lang: 'es' })).toBe(
      '1 dorm  ·  1 baño',
    );
  });

  it('returns an empty string when there is nothing to say', () => {
    expect(statsLine({}, { lang: 'en' })).toBe('');
  });
});
