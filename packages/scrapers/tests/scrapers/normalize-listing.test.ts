import { describe, expect, it } from 'vitest';
import { normalizeListing } from '../../src/scrapers/normalize-listing';
import { parseListingTextRegex } from '../../src/scrapers/parse-listing-text';
import { scrapedToImportMeta } from '../../src/scrapers/to-import-payload';
import type { ScrapedListing } from '../../src/scrapers/types';

const normalize = (raw: Partial<ScrapedListing>) =>
  normalizeListing({ source: 's', address: 'Calle 1', photos: [], ...raw });

describe('normalizeListing', () => {
  it('never leaves half an emoji where a text is cut, which the database refuses', () => {
    const upTo = (n: number) => `${'a'.repeat(n - 1)}🏠 more`;
    const l = normalize({
      title: upTo(500),
      address: upTo(500),
      neighborhood: upTo(500),
      descriptionLong: upTo(20_000),
    });
    const pasted = [`${upTo(120)} for sale $250,000`, `Flat\n${upTo(3995)}`].map((text) =>
      parseListingTextRegex(text, 'US'),
    );
    for (const listing of [l, ...pasted]) {
      expect(JSON.stringify(listing)).not.toMatch(/\\ud[89a-f]/i);
    }
    expect(l.title).toBe('a'.repeat(499));
    expect(normalize({ title: 'Casa 🏠 linda' }).title).toBe('Casa 🏠 linda');
  });

  it.each([
    ['month', 'rent', 95_000],
    ['week', 'rent', undefined],
    ['year', 'rent', undefined],
    ['day', 'temporary', 95_000],
    ['month', 'sale', undefined],
  ] as const)('a price per %s of a %s is %s', (pricePeriod, operationType, priceCents) => {
    const l = normalize({ priceCents: 95_000, currency: 'USD', pricePeriod, operationType });
    expect(l).toMatchObject({ operationType });
    expect(l.priceCents).toBe(priceCents);
    expect(l.currency).toBe(priceCents && 'USD');
    expect(l).not.toHaveProperty('pricePeriod');
  });

  it('takes the period from the text when the source names none', () => {
    const l = normalize({ operationType: 'rent', priceCents: 9_500_000, currency: 'AED', descriptionLong: 'Rent AED 95,000 per year.' });
    expect(l.priceCents).toBeUndefined();
  });

  it('reads the operation from the source, then the period, then the title', () => {
    expect(normalize({ operationType: 'sale', title: 'Flat for rent' }).operationType).toBe('sale');
    expect(normalize({ pricePeriod: 'week', priceCents: 45_000 }).operationType).toBe('rent');
    expect(normalize({ title: 'High Rental Yield | 2BR for Sale' }).operationType).toBe('sale');
    expect(normalize({ title: 'Lake house' }).operationType).toBeUndefined();
  });

  it.each([
    ['sale', 45_000],
    ['sale', 111_111_100],
    ['sale', 12_345_600],
    ['sale', 9_999_999_900],
    ['rent', 100],
  ] as const)('a %s at %i cents is no price', (operationType, priceCents) => {
    expect(normalize({ operationType, priceCents, currency: 'USD' })).toMatchObject({ priceCents: undefined, currency: undefined });
  });

  it('drops counts and areas no home has, and keeps half baths', () => {
    expect(normalize({ beds: 0, baths: 2.5, parkingSpots: 150, m2: 2, m2Covered: 85.456 })).toMatchObject({
      beds: undefined, baths: 2.5, parkingSpots: undefined, m2: undefined, m2Covered: 85.46,
    });
  });

  it('writes currencies as codes and leaves a bare "$" empty', () => {
    expect(normalize({ operationType: 'sale', priceCents: 9_000_000, currency: 'U$D' }).currency).toBe('USD');
    expect(normalize({ operationType: 'sale', priceCents: 9_000_000, currency: '$' }).currency).toBeUndefined();
  });

  it('drops a fee that is the price itself', () => {
    const fee = (amountCents: number) => ({ key: 'condominio', amountCents, currency: 'BRL', cadence: 'monthly' as const });
    const l = normalize({ operationType: 'sale', priceCents: 85_000_000, currency: 'BRL', fees: [fee(85_000_000), fee(65_000)] });
    expect(l.fees).toEqual([fee(65_000)]);
  });

  it('drops the fee that is the price from the older field too', () => {
    const rent = { operationType: 'rent', priceCents: 2_500_000, currency: 'MXN' } as const;
    const fee = { key: 'mantenimiento', amountCents: 2_500_000, currency: 'MXN', cadence: 'monthly' } as const;
    expect(scrapedToImportMeta(normalize({ ...rent, fees: [fee], expensasCents: 2_500_000 })).listingMeta.fees).toEqual([]);
    expect(normalize({ ...rent, currency: 'ARS', expensasCents: 2_500_000 }).expensasCents).toBeUndefined();
    // Charges in pesos can be a higher number than a price in dollars.
    expect(normalize({ ...rent, priceCents: 90_000, currency: 'USD', expensasCents: 15_000_000 }).expensasCents).toBe(15_000_000);
  });

  it.each([
    ['Turnkey vacation rental in Destin. Buy now!', 420_000, undefined],
    ['Vacation rental in Destin', 2_400, 'temporary'],
    ['Vacation rental in the Hamptons, USD 90,000 per month', 90_000, 'temporary'],
  ])('%s at %i dollars is %s', (title, price, operationType) => {
    expect(normalize({ title, priceCents: price * 100, currency: 'USD' })).toMatchObject({ operationType, priceCents: price * 100 });
  });

  it.each(['Short term rentals allowed. HOA $400/mo.', 'Short-term rental permitted', 'Seller offers temporary rate buydown', 'Great vacation rental income'])(
    'a home with "%s" is not offered as a temporary rental',
    (title) => expect(normalize({ title }).operationType).toBeUndefined(),
  );

  it('cuts texts no listing has', () => {
    const l = normalize({ title: 'a'.repeat(1e6), descriptionLong: 'b'.repeat(1e6) });
    expect(l.title).toHaveLength(500);
    expect(l.descriptionLong).toHaveLength(20_000);
  });
});
