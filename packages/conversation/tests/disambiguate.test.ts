import { describe, expect, it } from 'vitest';
import {
  buildDisambiguation,
  DISAMBIGUATION_PAGE_SIZE,
  isNoneOfTheseReply,
  pickedListingIndex,
  pickedTimeIndex,
} from '../src/disambiguate';

const roster = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ label: `Barrio ${i + 1}` }));

describe('buildDisambiguation', () => {
  it('numbers every listing when the roster fits on one page', () => {
    const text = buildDisambiguation({ listings: roster(3), locale: 'es' });
    expect(text).toContain('1. Barrio 1');
    expect(text).toContain('3. Barrio 3');
  });

  it('renders at most DISAMBIGUATION_PAGE_SIZE entries and adds a narrowing hint', () => {
    const text = buildDisambiguation({ listings: roster(20), locale: 'es' });
    expect(text).toContain(`${DISAMBIGUATION_PAGE_SIZE}. Barrio ${DISAMBIGUATION_PAGE_SIZE}`);
    expect(text).not.toContain(`${DISAMBIGUATION_PAGE_SIZE + 1}. Barrio`);
    // The narrowing hint tells the buyer they can name a neighborhood instead.
    expect(text.split('\n').length).toBeLessThanOrEqual(DISAMBIGUATION_PAGE_SIZE + 4);
  });

  it('always offers a none-of-these escape hatch', () => {
    for (const locale of ['es', 'pt', 'en'] as const) {
      const text = buildDisambiguation({ listings: roster(3), locale });
      expect(text.trim().length).toBeGreaterThan(0);
      // The last option must be selectable by the detector below.
      const lastLine = text.trim().split('\n').slice(-2)[0]!;
      expect(isNoneOfTheseReply(lastLine.replace(/^\d+\.\s*/, ''), 3)).toBe(true);
    }
  });
});

describe('isNoneOfTheseReply', () => {
  it('matches explicit none-of-these phrasings in es/pt/en', () => {
    expect(isNoneOfTheseReply('ninguna de estas', 3)).toBe(true);
    expect(isNoneOfTheseReply('Ninguna', 3)).toBe(true);
    expect(isNoneOfTheseReply('nenhuma dessas', 3)).toBe(true);
    expect(isNoneOfTheseReply('none of these', 3)).toBe(true);
    expect(isNoneOfTheseReply('otra', 3)).toBe(true);
  });

  it('does not fire on a normal selection or a fact question', () => {
    expect(isNoneOfTheseReply('2', 3)).toBe(false);
    expect(isNoneOfTheseReply('Palermo', 3)).toBe(false);
    expect(isNoneOfTheseReply('cuanto sale?', 3)).toBe(false);
  });
});

describe('answering with a number', () => {
  it('means the line the buyer saw with that number', () => {
    for (const [count, none] of [[3, 4], [12, DISAMBIGUATION_PAGE_SIZE + 1]] as const) {
      const text = buildDisambiguation({ listings: roster(count), locale: 'en' });
      expect(text).toContain(`${none}. None of these`);
      expect(isNoneOfTheseReply(`${none}`, count)).toBe(true);
      expect(pickedListingIndex(`${none}`, count)).toBeNull();
      expect(pickedListingIndex(`#${none - 1}.`, count)).toBe(none - 2);
      expect(isNoneOfTheseReply(`${none - 1}`, count)).toBe(false);
    }
    expect(pickedListingIndex('0', 3)).toBeNull();
    expect(pickedListingIndex('Palermo', 3)).toBeUndefined();
  });
});

describe('a number said in words around it', () => {
  it.each([
    'la 2', '2 por favor', 'opción 2', 'Option 2', 'número 2', 'la 2!', '#2',
    'quiero visitar la 2', 'I want to visit number 2', 'quero visitar a 2',
    'quiero ver la 2 el sábado', 'can I see number 2 tomorrow?', '¿Puedo ver la opción 2?',
    'la 2 porfa', '2 porfa', '2 por favor, gracias', 'sí, la 2', 'ok la 2', 'me interesa la 2', 'me gusta la 2', 'la dos', 'dos',
    'option two', '2da', 'la 2da', 'La 2 el sábado', 'gostei da 2', 'I like number 2', 'the 2nd one',
    'la segunda', 'the second one', 'quero visitar a segunda', 'a segunda opção',
  ])('%s', (text) => {
    expect(pickedListingIndex(text, 3)).toBe(1);
  });

  it.each([
    '2 ambientes', 'visitar la 2 plantas', 'quiero ver la casa a 2 cuadras', 'quiero visitar el 2 de enero',
    'quero visitar na segunda', 'quero visitar a segunda-feira', 'es la primera vez que compro',
    'quiero ver 2', 'I want to visit', 'the one on Cabildo', 'I want the one in Belgrano', 'la 2 no me gusta', 'no quiero la 2',
    'las dos', 'a dos cuadras', 'tengo 2 hijos', 'na segunda', '2do piso', 'a 2 quadras do metrô',
  ])('no pick in: %s', (text) => {
    expect(pickedListingIndex(text, 3)).toBeUndefined();
  });

  it('takes the number of "none of these" the same way', () => {
    expect(isNoneOfTheseReply('la 4', 3)).toBe(true);
    expect(isNoneOfTheseReply('la 3', 3)).toBe(false);
  });
});

it.each(['la 2 ¿tiene cochera?', 'La 2\n¿Tiene cochera?', 'la 2 tiene cochera?', '2\n¿tiene cochera?', '2 ¿tiene cochera?', 'the 2 has parking?'])(
  'picks and asks: %s',
  (text) => expect(pickedListingIndex(text, 3)).toBe(1),
);

describe('pickedTimeIndex', () => {
  it.each([
    '2', '2.', '2)', '  2  ', '2!', '2 gracias', '2\nGracias', '2 por favor', 'el 2', 'o 2', 'nº 2', 'opción 2', 'opcao 2',
    'a opção 2', 'número 2', 'la opción 2', 'the number 2', 'Sí, la 2', 'ok 2', 'dos', 'la dos', 'two', 'El segundo',
    'la segunda', 'o segundo', 'a segunda opção', 'the second one', '2do', '2nd', 'the 2nd one', 'prefiero el 2',
    'quiero la segunda', "I'll take the second one", 'Hola\n2',
  ])('books the second: %s', (text) => {
    expect(pickedTimeIndex(text, 3)).toBe(1);
  });

  it.each(['1', 'uno', 'el primero', 'the first one', 'a primeira'])('books the first: %s', (text) => {
    expect(pickedTimeIndex(text, 3)).toBe(0);
  });

  it.each([
    '5', '0', '2 ambientes?', '1 baño', '3pm mejor', '3pm', '2 baths?', '1 parking space?', '2:30', 'a las 2', 'las 2',
    'la 2 el sábado', 'la 2 ¿tiene cochera?', '2 y 3', '2\n3', 'a segunda', 'na segunda', 'el 2 no', 'no, la 2', 'no puedo el 2',
    'el segundo piso', 'one bedroom', 'gracias', '',
  ])('books nothing: %s', (text) => {
    expect(pickedTimeIndex(text, 3)).toBeNull();
  });
});

describe('numbers as buyers write them', () => {
  it.each(['la 1 me sirve', 'la 1 me queda bien', '1 works for me', '1 perfecto', '1️⃣', '1 dale, gracias', 'a 1 está bom'])(
    'takes the first time: %s',
    (text) => expect(pickedTimeIndex(text, 3)).toBe(0),
  );
  it.each(['la 1 no me sirve', '1, somos dos', 'ninguna me sirve', 'la 1 el sábado'])(
    'books nothing: %s',
    (text) => expect(pickedTimeIndex(text, 3)).toBeNull(),
  );
  it.each(['¿La 2 tiene cochera?', '¿La segunda?', 'Sí, ¿la 2 tiene cochera?', '2️⃣'])(
    'means the second listing: %s',
    (text) => expect(pickedListingIndex(text, 3)).toBe(1),
  );
});

it.each([
  'Quiero el 2', 'Prefiero el 2', 'Me interesa el 2', 'La 2 me interesa', 'La 2 me gusta',
  'la 2 me sirve', 'el 2 me encantó', 'fico com o 2', 'the second looks good', 'me gustó más el 2',
])('takes the second listing: %s', (text) => {
  expect(pickedListingIndex(text, 3)).toBe(1);
});
it.each(['quiero visitar el 2 de enero', 'la 2 no me gusta', 'quiero el 2 de enero'])(
  'takes no listing: %s',
  (text) => expect(pickedListingIndex(text, 3)).toBeUndefined(),
);
