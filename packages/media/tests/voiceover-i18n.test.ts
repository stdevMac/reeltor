import { describe, it, expect } from 'vitest';
import {
  buildScriptFor,
  localeToLang,
  spellPriceEs,
  spellPricePt,
  stripDigitGrouping,
  SUPPORTED_LANGUAGES,
} from '../src/voiceover-i18n';
import { ingestFromUpload } from '../src/ingest/from-upload';
import type { ListingMeta } from '../src/types';

const meta: ListingMeta = {
  address: '123 Ocean Drive',
  price: 'USD 1,200,000',
  operationType: 'sale',
  beds: 3,
  baths: 2,
  sqm: 180,
};

describe('localeToLang', () => {
  it('maps app locales to pipeline languages', () => {
    expect(localeToLang('es-AR')).toBe('es');
    expect(localeToLang('pt-BR')).toBe('pt');
    expect(localeToLang('en')).toBe('en');
    expect(localeToLang(null)).toBe('en');
    expect(localeToLang('fr')).toBe('en'); // unsupported → en
  });
});

describe('buildScriptFor', () => {
  it.each([
    ['en', 2.5, '2.5 bathrooms.'], ['es', 2.5, 'dos baños y medio.'], ['es', 1.5, 'un baño y medio.'], ['es', 2, 'dos baños.'],
    ['pt', 2.5, 'dois banheiros e meio.'], ['pt', 1.5, 'um banheiro e meio.'],
  ] as const)('says half baths in %s: %s', (lang, baths, said) => {
    expect(buildScriptFor({ address: 'X', price: 'P', beds: 3, baths }, lang)).toContain(said);
  });

  it('exposes exactly en, es, pt', () => {
    expect(SUPPORTED_LANGUAGES).toEqual(['en', 'es', 'pt']);
  });

  it('builds an English script', () => {
    const s = buildScriptFor(meta, 'en');
    expect(s).toContain('Welcome to 123 Ocean Drive.');
    expect(s).toContain('3 bedrooms, 2 bathrooms.');
    expect(s).toContain('180 square meters.');
    // Thousands separators are stripped so the TTS reads the whole number.
    expect(s).toContain('Offered at USD 1200000.');
    expect(s).toContain('Schedule a viewing today.');
  });

  it('builds a Portuguese script with spelled numbers', () => {
    const s = buildScriptFor(meta, 'pt');
    expect(s).toContain('Bem-vindo a cento e vinte e três Ocean Drive.');
    expect(s).toContain('três quartos, dois banheiros.');
    expect(s).toContain('cento e oitenta metros quadrados.');
    expect(s).toContain('À venda por um milhão e duzentos mil dólares.');
  });

  it('singularizes one bedroom and omits baths when absent', () => {
    const s = buildScriptFor({ address: 'X', price: 'P', beds: 1 }, 'en');
    expect(s).toContain('1 bedroom.');
    expect(s).not.toContain('bathroom');
  });

  // The Spanish narration spells every number out in words — the TTS garbles
  // raw digits in Spanish (street numbers, "uno baño", large prices).
  describe('Spanish spells numbers out', () => {
    it('builds the full AR demo script with spelled numbers', () => {
      const ar: ListingMeta = {
        address: 'Honduras 4800',
        city: 'Palermo Soho, CABA',
        price: 'ARS 24.500.000',
        operationType: 'sale',
        currency: 'ARS',
        beds: 2,
        baths: 1,
        sqm: 68,
      };
      expect(buildScriptFor(ar, 'es')).toBe(
        'Bienvenido a Honduras cuatro mil ochocientos. ' +
          'dos dormitorios, un baño. ' +
          'sesenta y ocho metros cuadrados. ' +
          'En venta por veinticuatro millones quinientos mil pesos. ' +
          'Coordinemos una visita hoy.',
      );
    });

    it('spells the street number, counts, area and price', () => {
      const s = buildScriptFor(meta, 'es');
      expect(s).toContain('Bienvenido a ciento veintitrés Ocean Drive.');
      expect(s).toContain('tres dormitorios, dos baños.');
      expect(s).toContain('ciento ochenta metros cuadrados.');
      expect(s).toContain('En venta por un millón doscientos mil dólares.');
    });

    it('apocopates a single bedroom/bathroom ("un", not "uno")', () => {
      const s = buildScriptFor(
        { address: 'X', price: 'ARS 100', currency: 'ARS', beds: 1, baths: 1 },
        'es',
      );
      expect(s).toContain('un dormitorio, un baño.');
      expect(s).not.toContain('uno');
    });
  });

  describe('number normalization for TTS', () => {
    it('strips grouping in English (read whole, not as a decimal)', () => {
      const s = buildScriptFor({ address: 'X', price: 'USD 1 200 000' }, 'en');
      expect(s).toContain('Offered at USD 1200000.');
    });

    it('preserves a genuine 2-digit decimal (Spanish falls back to digits)', () => {
      // "12,5" is one-point-five, not a thousands group — must stay intact and
      // is read as digits rather than spelled.
      const s = buildScriptFor({ address: 'X', price: 'USD 12,5', operationType: 'sale' }, 'es');
      expect(s).toContain('En venta por USD 12,5.');
    });

    it('emits spelled area for Spanish, never grouped digits', () => {
      const s = buildScriptFor({ address: 'X', price: 'P', sqm: 1200 }, 'es');
      expect(s).toContain('mil doscientos metros cuadrados.');
      expect(s).not.toContain('1.200');
      expect(s).not.toContain('1,200');
    });
  });
});

describe('spellPriceEs', () => {
  it('spells a non-round ARS price without "de"', () => {
    expect(spellPriceEs('ARS 24.500.000')).toBe(
      'veinticuatro millones quinientos mil pesos',
    );
  });

  it('uses "…de pesos" for a round million', () => {
    expect(spellPriceEs('ARS 1.000.000')).toBe('un millón de pesos');
    expect(spellPriceEs('ARS 2.000.000')).toBe('dos millones de pesos');
  });

  it('maps currency codes to Spanish nouns', () => {
    expect(spellPriceEs('USD 250000')).toBe('doscientos cincuenta mil dólares');
    expect(spellPriceEs('EUR 320000')).toBe('trescientos veinte mil euros');
  });

  it('falls back to grouping-stripped digits for an unknown currency', () => {
    // No 3-letter code to map → read the digits the old way.
    expect(spellPriceEs('$ 1.234.567')).toBe('$ 1234567');
  });

  it('falls back when there is no integer to read', () => {
    expect(spellPriceEs('Price on request')).toBe('Price on request');
  });
});

describe('Portuguese spells numbers out', () => {
  it('builds the full AR demo script with spelled numbers', () => {
    const ar: ListingMeta = {
      address: 'Honduras 4800',
      city: 'Palermo Soho, CABA',
      price: 'ARS 24.500.000',
      operationType: 'sale',
      currency: 'ARS',
      beds: 2,
      baths: 1,
      sqm: 68,
    };
    expect(buildScriptFor(ar, 'pt')).toBe(
      'Bem-vindo a Honduras quatro mil e oitocentos. ' +
        'dois quartos, um banheiro. ' +
        'sessenta e oito metros quadrados. ' +
        'À venda por vinte e quatro milhões e quinhentos mil pesos. ' +
        'Agende uma visita hoje.',
    );
  });

  it('singularizes one quarto/banheiro', () => {
    const s = buildScriptFor(
      { address: 'X', price: 'ARS 100', currency: 'ARS', beds: 1, baths: 1 },
      'pt',
    );
    expect(s).toContain('um quarto, um banheiro.');
  });
});

describe('spellPricePt', () => {
  it('spells a non-round ARS price with the "e" rule', () => {
    expect(spellPricePt('ARS 24.500.000')).toBe(
      'vinte e quatro milhões e quinhentos mil pesos',
    );
  });

  it('uses "…de reais" for a round million', () => {
    expect(spellPricePt('BRL 1.000.000')).toBe('um milhão de reais');
  });

  it('maps currency codes to Portuguese nouns', () => {
    expect(spellPricePt('USD 320000')).toBe('trezentos e vinte mil dólares');
  });

  it('falls back to digits for an unknown currency', () => {
    expect(spellPricePt('$ 1.234.567')).toBe('$ 1234567');
  });
});

describe('stripDigitGrouping', () => {
  it('strips comma grouping', () => {
    expect(stripDigitGrouping('USD 1,200')).toBe('USD 1200');
  });
  it('strips period grouping (es-AR formatting)', () => {
    expect(stripDigitGrouping('$ 1.234.567')).toBe('$ 1234567');
  });
  it('preserves a genuine 2-digit decimal', () => {
    expect(stripDigitGrouping('USD 12,5')).toBe('USD 12,5');
  });
});

describe('price sentence follows the operation', () => {
  it.each([
    ['en', 'rent', 'For rent at USD 1200 per month.'],
    ['en', 'temporary', 'Short-term rental at USD 1200.'],
    ['es', 'rent', 'En alquiler por mil doscientos dólares por mes.'],
    ['es', 'temporary', 'En alquiler temporal por mil doscientos dólares.'],
    ['es', undefined, 'Precio: mil doscientos dólares.'],
    ['pt', 'rent', 'Para alugar por mil e duzentos dólares por mês.'],
    ['pt', 'temporary', 'Aluguel por temporada por mil e duzentos dólares.'],
    ['pt', undefined, 'Preço: mil e duzentos dólares.'],
  ] as const)('%s / %s', async (lang, operationType, expected) => {
    const { listingMeta } = await ingestFromUpload(
      ['k'],
      { address: 'X', price: 'USD 1,200', operationType },
      lang,
    );
    const script = buildScriptFor(listingMeta, lang);
    expect(script).toContain(expected);
    expect(script).not.toMatch(/en venta|à venda|for sale/i);
  });
});

it('narrates a size stored with decimals as a whole number', () => {
  const s = buildScriptFor({ address: 'X', price: 'P', sqm: 102.19 }, 'es');
  expect(s).toContain('ciento dos metros cuadrados.');
});

describe('listings without a price', () => {
  it.each([
    ['en', 'Price on request', /Offered at/],
    ['es', 'Precio a consultar', /En venta por/],
    ['pt', 'Preço sob consulta', /À venda por/],
  ] as const)('shows and narrates a localized fallback in %s', async (lang, price, offered) => {
    const { listingMeta } = await ingestFromUpload(['k'], { address: 'X', price: '' }, lang);
    expect(listingMeta.price).toBe(price);
    const script = buildScriptFor(listingMeta, lang);
    expect(script).toContain(`${price}.`);
    expect(script).not.toMatch(offered);
  });
});
