import { describe, expect, it } from 'vitest';
import { parseListingTextRegex } from '../src/scrapers/parse-listing-text';

describe('facts in columns and in one line', () => {
  it.each([
    ['$475,000\n3\nbeds\n2\nbaths\n1,500\nsqft\n123 Main St, Austin, TX 78701', { beds: 3, baths: 2, sqft: 1500 }],
    ['House\n1,500\nsqft\n3\nbeds\n2\nbaths', { beds: 3, baths: 2, sqft: 1500 }],
    ['House for sale\n$450,000\n3\nbed\n2.5\nbath\n1,500\nsqft\n5,227\nsqft lot\n12 Oak St, Austin, TX', { beds: 3, baths: 2.5, sqft: 1500 }],
    ['House for sale\n$450,000\n3\nbed\n2\nbath\n1,500\nsqft\n1985\nYear built', { beds: 3, baths: 2, sqft: 1500 }],
    ['House for sale\n1,500\nsqft\n0.25\nacre lot', { sqft: 1500 }],
    ['House\nBeds\n3\nBaths\n2\nSqft\n1500\nYear built\n1985', { beds: 3, baths: 2, sqft: 1500 }],
    ['Apartamento à venda\nR$ 850.000\n3\nquartos\n2\nbanheiros\n82\nm²', { beds: 3, baths: 2, m2: 82 }],
    ['Apartamento à venda\nR$ 850.000\n3\nquartos\n2\nbanheiros\n1\nvaga\n82\nm²', { beds: 3, baths: 2, parkingSpots: 1, m2: 82 }],
    ['Depto en venta\n2\nrecámaras\n2\nbaños\n90\nm²', { beds: 2, baths: 2, m2: 90 }],
    ['Depto\nUSD 98.000\n2\ndormitorios\n1\nbaño\n70\nm2', { beds: 2, baths: 1, m2: 70 }],
    ['House\n4\nBeds\n2\nFull Baths\n1\nHalf Bath\n1,500\nSq Ft', { beds: 4, sqft: 1500 }],
    ['House\n4\nBeds\n3\nBaths\n2\nCar Garage', { beds: 4, baths: 3, parkingSpots: 2 }],
    ['Depto\nSuperficie\n120\nm2', { m2: 120 }],
    ['Depto\n120\nm²', { m2: 120 }],
    ['House\nBeds\n3\nBaths\n2\nSqft\n1500', { beds: 3, baths: 2, sqft: 1500 }],
    ['Beds 3 Baths 2 Sq Ft 1500 Price $500,000', { beds: 3, baths: 2, sqft: 1500 }],
    ['Beds 3 Baths 2 Size 1500 sq ft Garage 1', { beds: 3, baths: 2, sqft: 1500, parkingSpots: 1 }],
    ['Dormitorios 3 Baños 2 Cochera', { beds: 3, baths: 2 }],
    ['Bedrooms 3 Bathrooms 2 Garage', { beds: 3, baths: 2 }],
    ['3 beds 2 baths 1 garage', { beds: 3, baths: 2, parkingSpots: 1 }],
  ])('%s', (text, want) => {
    const got = parseListingTextRegex(text);
    const { sqft, ...rest } = want as Record<string, number>;
    expect(got).toMatchObject(rest);
    if (sqft) expect(Math.round(got.m2! / 0.09290304)).toBeCloseTo(sqft, -1);
    if (!('parkingSpots' in rest)) expect(got.parkingSpots ?? 1).toBe(1);
  });
});

it.each([
  ['Apartamento à venda 80m² Pinheiros R$ 680.000 aceita permuta', 68000000],
  ['Venta depto 3 amb Palermo USD 98.000 acepta permuta', 9800000],
  ['Casa en venta 180 m2 $4,500,000 acepto permuta', 450000000],
  ['Venta depto Palermo USD 98.000, acepta permuta hasta USD 50.000', 9800000],
])('keeps the price in front of a swap: %s', (text, priceCents) =>
  expect(parseListingTextRegex(text).priceCents).toBe(priceCents));

it.each(['Sala comercial 40m² para alugar Av. Paulista R$ 3.200', 'Sala comercial de 40m² para alugar'])(
  'reads the size of an office: %s',
  (text) => expect(parseListingTextRegex(text).m2).toBe(40),
);

it.each([
  ['Vendo depto 45 m2 dormitorio, baño, cocina USD 60.000', { priceCents: 6000000, m2: 45, beds: undefined, baths: undefined }],
  ['Vendo casa 120 m2 cochera pileta parrilla USD 160.000', { m2: 120, parkingSpots: undefined }],
  ['Local 60 m2 baño. Alquiler $ 500.000', { m2: 60, baths: undefined }],
  ['Condo for sale\n1 bed 1 bath 700 sq ft patio\n$300,000', { m2: 65.03, beds: 1, baths: 1 }],
  ['House for sale 3 bed 2 bath 2 car garage $450,000', { priceCents: 45000000, parkingSpots: 2 }],
  ['Superficie cubierta\n100 m²\nSuperficie total\n150 m²\nDormitorios\n3', { m2: 100, beds: 3 }],
  ['Área útil\n82 m²\nÁrea total\n120 m²\nQuartos\n3', { m2: 82, beds: 3 }],
  ['Sup. total\n150 m²\nSup. cubierta\n100 m²', { m2: 100 }],
  ['Depto en venta USD 98.000. Cochera: USD 15.000', { priceCents: 9800000 }],
  ['Depto en venta. Cochera: USD 15.000', { priceCents: undefined }],
  ['Depto en venta. Balcón de 40 m2', { m2: undefined }],
])('%j', (text, want) => {
  const got = parseListingTextRegex(text);
  for (const [key, value] of Object.entries(want)) {
    if (key === 'm2' && value) expect(got.m2).toBeCloseTo(value, 1);
    else expect(got[key as 'beds'], key).toBe(value);
  }
});

it.each([
  ['Casa en venta 3 dorm 180 m2 patio 60 m2 cochera USD 250.000', { m2: 180, priceCents: 25000000 }],
  ['House for sale 3 bed 2 bath 1,800 sq ft deck 400 sq ft garage $450,000', { m2: 167.23, priceCents: 45000000 }],
  ['Cobertura à venda 3 quartos 150 m² terraço 60 m² R$ 1.500.000', { m2: 150 }],
  ['Casa en venta 3 dormitorios 2 baños jardín 500 m2 quincho parrilla USD 180.000', { m2: undefined, beds: 3 }],
  ['3 bed 2 bath home for sale with a fenced yard 6,500 sq ft, new roof, $389,900', { m2: undefined, priceCents: 38990000 }],
  ['Casa à venda 3 quartos 2 banheiros quintal 200 m² garagem R$ 650.000', { m2: undefined, priceCents: 65000000 }],
  ['Condo for sale 2 bed 2 bath 1,150 sqft $385,000 HOA $250 garage', { priceCents: 38500000 }],
  ['Condo for sale 2 bed 2 bath $385,000 HOA $95 garage', { priceCents: 38500000, parkingSpots: undefined }],
  ['For rent 2 bed 1 bath $1,500 deposit $500 parking included', { priceCents: 150000 }],
  ['Apto à venda 2 quartos 65 m² R$ 520.000 condomínio R$ 650 vaga', { priceCents: 52000000 }],
  ['Vendo depto 3 ambientes Palermo, 70 m2, precio a consultar. Cochera USD 15.000', { priceCents: undefined }],
  ['Condo for sale. Garage $25,000. 2 bed 2 bath 900 sqft. Call for price', { priceCents: undefined }],
  ['Vendo depto 2 dormitorios 1 baño. Consultar precio. Acepta permuta USD 30.000', { priceCents: undefined }],
])('%j', (text, want) => {
  const got = parseListingTextRegex(text);
  for (const [key, value] of Object.entries(want)) {
    if (key === 'm2' && value) expect(got.m2).toBeCloseTo(value, 1);
    else expect(got[key as 'beds'], key).toBe(value);
  }
});

it.each([
  ['Apartamento 2 quartos à venda em Moema\nR$ 890.000,00\nCondomínio R$ 980,00 / IPTU R$ 210,00\n68 m²', 89000000],
  ['Apartamento para alugar 2 quartos\nCondomínio R$ 980 / IPTU R$ 210\nChame para saber o valor', undefined],
  ['Alquiler depto Palermo\n2 ambientes\n45 m2\nluminoso\n$ 480.000\nExpensas $ 95.000 / ABL $ 12.000', 48000000],
  ['PH reciclado en venta Villa Urquiza 3 amb 1 baño 62 m2 cub 25 m2 patio s/expensas USD 142.000 retasado', 14200000],
  ['Depto 2 amb Palermo. Expensas ($60.000). U$S 89.000', 8900000],
  ['House for sale HOA $250/month USD 450,000', 45000000],
])('%j', (text, priceCents) => expect(parseListingTextRegex(text).priceCents).toBe(priceCents));
