import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { NormalizedListing } from '../../src/scrapers/types';
import { extractProfileListingUrls } from '../../src/scrapers/profile-crawler';
import { labelledFee } from '../../src/scrapers/labelled-fee';
import { parseListingTextRegex } from '../../src/scrapers/parse-listing-text';

/**
 * Parsing is synchronous, so a page that takes minutes stops the whole worker.
 * Pages are untrusted and may be as large as the download limit.
 */
const PAGE_BYTES = 10_000_000;
const LIMIT_MS = 2_000;
const URL_OF_PAGE = 'https://example.com/x-1234567.html';

type Parser = { parseHtml(html: string, url?: string): NormalizedListing };
const dir = new URL('../../src/scrapers/', import.meta.url);
const parsers: Array<[string, Parser]> = [];
for (const file of readdirSync(dir).filter((f) => /-scraper\.ts$|^generic-jsonld\.ts$/.test(f))) {
  const module = (await import(new URL(file, dir).href)) as Record<string, unknown>;
  for (const [name, value] of Object.entries(module)) {
    if (typeof value === 'function' && 'parseHtml' in value) parsers.push([name, value as unknown as Parser]);
  }
}

/** Starts with a "€": in a page of only Latin-1 letters the engine skips every expression that needs one. */
const fill = (unit: string, bytes = PAGE_BYTES) => `€ ${unit.repeat(Math.ceil(bytes / unit.length))}`;

function elapsed(run: () => unknown): number {
  const start = performance.now();
  run();
  return performance.now() - start;
}

/** What each field reader looks for, left unfinished and repeated. */
const FILLERS = [
  '<', '<h1', '<h1 ', '<h1>', '<span', '<span>', '<span>a', '<script', '<script>', '<script id="__NEXT_DATA__" ', '<meta ',
  '<script type="application/ld+json"', '<script type="application/ld+json">{}</script>', '<meta property="og:image" ',
  '<link rel="preload" as="image" ', '<a ', '<a href="', '<h3>', '<h3>a:', '<strong', '1', '1 ', '1,', '1.', '9 m', ' ', '\n', '\n1',
  '$1 ', '€1 ', '£ 1', 'R$ ', 'class="', 'class="price-value ', 'class="price-value">', 'class="price-value"> <a>', 'class="titlebar__price">',
  'class="section-amenities">', 'aria-label="Price" ', 'data-qa="POSTING_CARD_PRICE" ', 'http://idealista.a/', 'https://idealista.com/WEB_LISTING/',
  'https://media.rightmove.co.uk/', 'url(//www.argenprop.com/static-content/', 'https://imgar.zonapropcdn.com/avisos/', 'https://img10.naventcdn.com/avisos/1/2/',
  'https://imovelwebcdn.com/avisos/1/', 'var utag_data = {', 'comunidad: 1', 'ibi ', 'expensas ', 'mantenimiento ', 'IPTU ', 'condomínio ', 'service charge ',
  'bedrooms ', 'baños ', 'superficie ', 'Piso ', 'A estrenar ', '"isoCode":"MXN" ', 'window.PAGE_MODEL = {', '{"', '[', '"price":', '\\"', '&#1;', '&nbsp;',
];

describe('a page of the largest accepted size', () => {
  it('finds the parsers', () => expect(parsers.length).toBeGreaterThanOrEqual(13));

  it.each(parsers)('%s parses it in time, whatever fills it', { timeout: 120_000 }, (_, parser) => {
    // Small pages first, so that a quadratic reader fails in seconds.
    const slow = FILLERS.map((unit) => [unit, elapsed(() => parser.parseHtml(fill(unit, 50_000), URL_OF_PAGE))] as const).filter(([, ms]) => ms > 250);
    expect(slow).toEqual([]);
    const page = FILLERS.map((unit) => fill(unit, PAGE_BYTES / FILLERS.length)).join('\n');
    expect(elapsed(() => parser.parseHtml(page, URL_OF_PAGE))).toBeLessThan(LIMIT_MS);
  });

  const TEXTS = ['$1 ', '<', '. ', '.', 'av. ', '1 ', '1-2 USD ', 'USD ', ' ', 'expensas ', '1 m2 ', '(', 'casa ', 'jardim A ', 'not ', '1 250 ', "2'"];
  const fields = (text: string) => ({
    '@type': 'Apartment', name: text, description: text, url: text, telephone: text,
    address: { streetAddress: text, addressLocality: text, addressRegion: text },
    offers: { price: text, priceCurrency: text, businessFunction: text, priceSpecification: { price: text, unitText: text, unitCode: text } },
    floorSize: { value: text, unitText: text }, numberOfBedrooms: text, numberOfBathroomsTotal: text, image: text,
    geo: { latitude: text, longitude: text },
  });
  it.each(parsers)('%s reads hostile text in every field in time', { timeout: 300_000 }, (_, parser) => {
    const page = (text: string, bytes: number) => {
      const each = fill(text, bytes / 21);
      return (
        `<title>${each}</title><meta property="og:title" content="${each}"><meta property="og:description" content="${each}">` +
        `<meta name="description" content="${each}"><script type="application/ld+json">${JSON.stringify(fields(each))}</script>`
      );
    };
    const slow = TEXTS.map((text) => [text, elapsed(() => parser.parseHtml(page(text, 1_000_000)))] as const).filter(([, ms]) => ms > LIMIT_MS);
    expect(slow).toEqual([]);
    expect(elapsed(() => parser.parseHtml(page('$1 ', PAGE_BYTES)))).toBeLessThan(LIMIT_MS);
  });

  it('reads the links and the fees of it in time', { timeout: 120_000 }, () => {
    const crawler = { source: 'x', maxUrls: 10, isListingUrl: () => true } as never;
    const units = ['<a ', '<a href="', '<a href="/', '<a href="/////">', 'IPTU ', 'IPTU', '<', ' '];
    // The small size first, so that a quadratic reader fails in seconds.
    for (const [bytes, limit] of [[100_000, 400], [PAGE_BYTES, LIMIT_MS]] as const) {
      for (const unit of units) {
        const html = fill(unit, bytes);
        expect(elapsed(() => extractProfileListingUrls({ crawler, html, profileUrl: 'https://a.com', resolveSource: () => 'x' })), unit).toBeLessThan(limit);
        expect(elapsed(() => labelledFee(html, 'IPTU', 'BRL')), unit).toBeLessThan(limit);
      }
    }
  });

  it.each(TEXTS)('a pasted text of only "%s" is read in time', (unit) => {
    expect(elapsed(() => parseListingTextRegex(fill(unit, 20_000)))).toBeLessThan(LIMIT_MS);
  });
});

describe('amenities a listing says it lacks', () => {
  it.each([
    ['Monoambiente en Almagro. Sin ascensor', []],
    ['Apartamento, sem elevador, com piscina', ['Pool']],
    ['House with no pool or gym, large garden', ['Garden']],
    ['No tiene pileta ni gimnasio. Balcón al frente', ['Balcony']],
    ['Sin ascensor, pileta climatizada', ['Pool']],
    ["It doesn't have a pool", []],
    ['No smoking. Pool and gym', ['Pool', 'Gym']],
  ])('%s', (text, amenities) => {
    expect(parseListingTextRegex(text).amenities ?? []).toEqual(amenities);
  });
});
