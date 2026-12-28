import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { scrapedToImportMeta } from '../../src/scrapers/to-import-payload';
import { ProperatiScraper } from '../../src/scrapers/properati-scraper';

const html = readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'properati.html'),
  'utf8',
);

describe('ProperatiScraper.parseHtml (synthetic fixture)', () => {
  const l = ProperatiScraper.parseHtml(html);

  it('source', () => {
    expect(l.source).toBe('properati');
  });

  it('address from og:title', () => {
    expect(l.address).toMatch(/Barrio Demo/i);
  });

  it('beds=2 baths=1 m2=45 from data-test attributes', () => {
    expect(l.beds).toBe(2);
    expect(l.baths).toBe(1);
    expect(l.m2).toBe(45);
  });

  it('price 80000 ARS / 8000000 cents', () => {
    expect(l.priceCents).toBe(8000000);
    expect(l.currency).toBe('ARS');
  });

  it('has a description', () => {
    expect(l.descriptionLong?.length).toBeGreaterThan(0);
  });
});

describe('ProperatiScraper', () => {
  it('canHandle matches properati URLs', () => {
    const scraper = new ProperatiScraper();
    expect(scraper.canHandle('https://www.properati.com.ar/detalle/abc')).toBe(true);
    expect(scraper.canHandle('https://www.argenprop.com/123')).toBe(false);
  });
});

describe('ProperatiScraper currency', () => {
  it('detects USD when the price block has a USD prefix', () => {
    const l = ProperatiScraper.parseHtml(`<span data-test="listing-price">USD 250.000</span>`);
    expect(l.currency).toBe('USD');
    expect(l.priceCents).toBe(25_000_000); // 250000 * 100
  });
  it('detects USD from U$S prefix', () => {
    const l = ProperatiScraper.parseHtml(`<span data-test="listing-price">U$S 180.000</span>`);
    expect(l.currency).toBe('USD');
    expect(l.priceCents).toBe(18_000_000); // 180000 * 100
  });
  it('still reads ARS when no USD marker present', () => {
    const l = ProperatiScraper.parseHtml(`<span data-test="listing-price">$ 95.000.000</span>`);
    expect(l.currency).toBe('ARS');
    expect(l.priceCents).toBe(9_500_000_000); // 95000000 * 100
  });

  it.each([
    ['https://www.properati.com.co/detalle/1', '$ 450.000.000', 'COP', undefined],
    ['https://www.properati.com.pe/detalle/1', 'S/ 450.000', 'PEN', undefined],
    ['https://www.properati.com.ec/detalle/1', '$ 90.000', 'USD', undefined],
    ['https://www.properati.com.ar/detalle/1', '$ 90.000.000', 'ARS', 'AR'],
  ])('%s: %s is %s', (url, price, currency, market) => {
    const l = ProperatiScraper.parseHtml(`<span data-test="listing-price">${price}</span>`, url);
    const { listingMeta } = scrapedToImportMeta(l, url);
    expect(listingMeta.currency).toBe(currency);
    expect(listingMeta.market).toBe(market);
  });
});
