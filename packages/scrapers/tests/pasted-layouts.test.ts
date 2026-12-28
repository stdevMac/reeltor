import { describe, expect, it } from 'vitest';
import { parseListingTextRegex } from '../src/scrapers/parse-listing-text';

/** Every layout a portal page is pasted in, with every mix of facts, against what it says. */
type Fact = 'beds' | 'baths' | 'parkingSpots' | 'm2' | 'lot' | 'year';
const LANGUAGES = [
  {
    head: 'House for sale', price: '$450,000', priceLabel: 'Price', cents: 45000000, area: [1500, 139.35] as const,
    names: { beds: 'Beds', baths: 'Baths', parkingSpots: 'Garage', m2: 'Sqft', lot: 'sqft lot', year: 'Year built' },
  },
  {
    head: 'Departamento en venta', price: 'USD 98.000', priceLabel: 'Precio', cents: 9800000, area: [70, 70] as const,
    names: { beds: 'Dormitorios', baths: 'Baños', parkingSpots: 'Cochera', m2: 'm²', lot: 'm² terreno', year: 'Año' },
  },
  {
    head: 'Apartamento à venda', price: 'R$ 850.000', priceLabel: 'Preço', cents: 85000000, area: [82, 82] as const,
    names: { beds: 'Quartos', baths: 'Banheiros', parkingSpots: 'Vagas', m2: 'm²', lot: 'm² terreno', year: 'Ano' },
  },
];
const MIXES: Fact[][] = [
  ['beds', 'baths'],
  ['beds', 'baths', 'm2'],
  ['m2', 'beds', 'baths'],
  ['beds', 'baths', 'parkingSpots'],
  ['beds', 'baths', 'parkingSpots', 'm2'],
  ['beds', 'baths', 'm2', 'parkingSpots'],
  ['beds', 'baths', 'm2', 'year'],
  ['beds', 'baths', 'm2', 'lot'],
];

describe.each(LANGUAGES)('$head', ({ head, price, priceLabel, cents, area, names }) => {
  const value: Record<Fact, string> = {
    beds: '3',
    baths: '2',
    parkingSpots: '1',
    m2: area[0].toLocaleString('en-US'),
    lot: '5,227',
    year: '1985',
  };
  const LAYOUTS: Record<string, (facts: Fact[]) => string> = {
    'number over name': (f) => [head, price, ...f.flatMap((x) => [value[x], names[x]])].join('\n'),
    'number over name, small letters': (f) =>
      [head, price, ...f.flatMap((x) => [value[x], names[x].toLowerCase()])].join('\n'),
    'number beside name, a line each': (f) => [head, price, ...f.map((x) => `${value[x]} ${names[x]}`)].join('\n'),
    'number beside name, one line': (f) => `${head}\n${price}\n${f.map((x) => `${value[x]} ${names[x]}`).join(' ')}`,
    'with dots': (f) => `${head}\n${f.map((x) => `${value[x]} ${names[x]}`).join(' · ')}\n${price}`,
  };
  // An area is not named by its unit alone when the name comes first.
  const nameFirst = (x: Fact) => (names[x] === 'm²' ? 'Superficie' : names[x]);
  const FIRST: Record<string, (facts: Fact[]) => string> = {
    'name over number': (f) => [head, priceLabel, price, ...f.flatMap((x) => [nameFirst(x), shown(x)])].join('\n'),
    'name: number': (f) => [head, `${priceLabel}: ${price}`, ...f.map((x) => `${nameFirst(x)}: ${shown(x)}`)].join('\n'),
    'name number, one line': (f) => `${head}\n${price}\n${f.map((x) => `${nameFirst(x)} ${shown(x)}`).join(' ')}`,
  };
  const shown = (x: Fact) => (x === 'm2' && names.m2 === 'm²' ? `${value.m2} m²` : value[x]);

  const cases = [
    ...Object.entries(LAYOUTS).flatMap(([name, lay]) => MIXES.map((mix) => [name, mix, lay(mix)] as const)),
    ...Object.entries(FIRST).flatMap(([name, lay]) =>
      MIXES.filter((mix) => !mix.includes('lot')).map((mix) => [name, mix, lay(mix)] as const),
    ),
  ];
  it.each(cases)('%s: %j', (_name, mix, text) => {
    const got = parseListingTextRegex(text);
    const want = { beds: 3, baths: 2, parkingSpots: 1, m2: area[1] } as Record<string, number>;
    for (const fact of ['beds', 'baths', 'parkingSpots', 'm2'] as const) {
      expect(got[fact], `${fact} of\n${text}`).toBe(mix.includes(fact) ? want[fact] : undefined);
    }
    expect(got.priceCents, text).toBe(cents);
  });
});
