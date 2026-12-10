import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { PropertyfinderScraper } from '../../src/scrapers/propertyfinder-scraper';

const scraper = new PropertyfinderScraper();

const FIXTURE = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'propertyfinder.html'),
  'utf8',
);

describe('PropertyfinderScraper', () => {
  it('canHandle matches propertyfinder.ae URLs', () => {
    expect(scraper.canHandle('https://www.propertyfinder.ae/property/123')).toBe(true);
    expect(scraper.canHandle('https://propertyfinder.ae/en/property/456')).toBe(true);
    expect(scraper.canHandle('https://bayut.com/property/123')).toBe(false);
    expect(scraper.canHandle('https://dubizzle.com/en/property/123')).toBe(false);
  });

  it('canHandle returns false for invalid URLs', () => {
    expect(scraper.canHandle('not-a-url')).toBe(false);
  });

  it('parses listing fields from synthetic fixture', () => {
    const result = PropertyfinderScraper.parseHtml(FIXTURE);
    expect(result.source).toBe('propertyfinder');
    expect(result.priceCents).toBe(185000000);
    expect(result.currency).toBe('AED');
    expect(result.beds).toBe(1);
    expect(result.baths).toBe(1);
    expect(result.title).toContain('Demo Realty');
    expect(result.address).toContain('123 Maple St');
    expect(result.neighborhood).toContain('Demo District');
    expect(result.descriptionLong).toContain('one-bedroom apartment');
  });

  it('converts sqft to m2', () => {
    const result = PropertyfinderScraper.parseHtml(FIXTURE);
    // 898 sqft / 10.7639104 ≈ 83.43 → 83 m²
    expect(result.m2).toBe(83);
  });

  it('derives operationType=sale from price.period "sell" (synthetic fixture)', () => {
    const result = PropertyfinderScraper.parseHtml(FIXTURE);
    expect(result.operationType).toBe('sale');
  });

  it('derives operationType=rent from a recurring price.period', () => {
    const rentFixture = FIXTURE.replace('"period":"sell"', '"period":"month"');
    const result = PropertyfinderScraper.parseHtml(rentFixture);
    expect(result.operationType).toBe('rent');
  });

  it('extracts photos from images.property[].full', () => {
    const result = PropertyfinderScraper.parseHtml(FIXTURE);
    expect(result.photos.length).toBe(3);
    for (const u of result.photos) {
      expect(/propertyfinder\.ae/i.test(u)).toBe(true);
    }
  });

  it('handles missing __NEXT_DATA__ gracefully', () => {
    const html = '<html><body>no script tag</body></html>';
    const result = PropertyfinderScraper.parseHtml(html);
    expect(result.source).toBe('propertyfinder');
    expect(result.address).toBe('Unknown address');
    expect(result.photos).toEqual([]);
  });

  it('handles malformed JSON gracefully', () => {
    const html = '<html><body><script id="__NEXT_DATA__" type="application/json">not json</script></body></html>';
    const result = PropertyfinderScraper.parseHtml(html);
    expect(result.address).toBe('Unknown address');
  });

  it('handles missing propertyResult gracefully', () => {
    const data = { props: { pageProps: {} } };
    const html = `<!DOCTYPE html><html><body>
      <script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>
    </body></html>`;
    const result = PropertyfinderScraper.parseHtml(html);
    expect(result.address).toBe('Unknown address');
  });
});
