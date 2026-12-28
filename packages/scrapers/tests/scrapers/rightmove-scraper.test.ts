import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { RightmoveScraper } from '../../src/scrapers/rightmove-scraper';

const scraper = new RightmoveScraper();

const FIXTURE = readFileSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    'fixtures',
    'rightmove.html',
  ),
  'utf8',
);

describe('RightmoveScraper', () => {
  describe('canHandle', () => {
    it('matches rightmove.co.uk URLs', () => {
      expect(
        scraper.canHandle('https://www.rightmove.co.uk/properties/123456789'),
      ).toBe(true);
      expect(
        scraper.canHandle(
          'https://rightmove.co.uk/property-for-sale/123.html',
        ),
      ).toBe(true);
      expect(scraper.canHandle('https://www.zonaprop.com.ar/123')).toBe(false);
      expect(scraper.canHandle('https://bayut.com/property/123')).toBe(false);
    });

    it('returns false for invalid URLs', () => {
      expect(scraper.canHandle('not-a-url')).toBe(false);
    });
  });

  describe('parseHtml with synthetic fixture', () => {
    const result = RightmoveScraper.parseHtml(FIXTURE);

    it('parses source', () => {
      expect(result.source).toBe('rightmove');
    });

    it('parses address containing 123 Maple St', () => {
      expect(result.address).toMatch(/123 Maple St/i);
    });

    it('parses price: £1,250,000 → 125000000 cents', () => {
      expect(result.priceCents).toBe(125000000);
      expect(result.currency).toBe('GBP');
    });

    it('parses beds = 4, baths = 3', () => {
      expect(result.beds).toBe(4);
      expect(result.baths).toBe(3);
    });

    it('parses m2 = 240 from sqm sizing', () => {
      expect(result.m2).toBe(240);
    });

    it('parses photos from rightmove.co.uk', () => {
      expect(result.photos.length).toBeGreaterThan(0);
      for (const u of result.photos) {
        expect(
          /rightmove\.co\.uk/i.test(u) || /media\.rightmove/i.test(u),
        ).toBe(true);
      }
    });

    it('parses lat ≈ 51.501 and lng ≈ -0.142', () => {
      expect(result.lat).toBeCloseTo(51.501, 1);
      expect(result.lng).toBeCloseTo(-0.142, 1);
    });

    it('parses description', () => {
      expect(result.descriptionLong).toBeTruthy();
      expect(result.descriptionLong!.length).toBeGreaterThan(100);
    });

    it('parses propertyType as house', () => {
      expect(result.propertyType).toBe('house');
    });

    it('parses title', () => {
      expect(result.title).toMatch(/town house/i);
    });
  });

  it('handles missing PAGE_MODEL gracefully', () => {
    const html = '<html><body>no script tag</body></html>';
    const result = RightmoveScraper.parseHtml(html);
    expect(result.source).toBe('rightmove');
    expect(result.address).toBe('Unknown address');
    expect(result.photos).toEqual([]);
  });

  it('handles malformed PAGE_MODEL gracefully', () => {
    const html = `<html><body>
      <script>window.PAGE_MODEL = {broken!</script>
    </body></html>`;
    const result = RightmoveScraper.parseHtml(html);
    expect(result.source).toBe('rightmove');
    expect(result.address).toBe('Unknown address');
  });

  it('filters out non-rightmove photos via host pinning', () => {
    // Construct a PAGE_MODEL in the real array-based format.
    // We pre-fill low indices with null/true/false sentinels so small
    // data values like 1 (bedrooms) won't accidentally resolve as indices.
    const arr: unknown[] = [];
    arr[0] = { propertyData: 1 };
    // Fill sentinel slots to avoid cycles: arr[4]=null, arr[6]=true, arr[7]=false
    arr[4] = null;
    arr[6] = true;
    arr[7] = false;
    // propertyData at index 1
    arr[1] = {
      id: 0,
      bedrooms: 10, // > 7, won't hit a sentinel
      prices: { primaryPrice: '100000' },
      address: { displayAddress: 'Test St' },
      images: [
        { url: 'https://media.rightmove.co.uk/good.jpg' },
        { url: 'https://evil.com/bad.jpg' },
      ],
    };
    const html = `<!DOCTYPE html><html><body>
      <script>window.PAGE_MODEL = ${JSON.stringify({ data: JSON.stringify(arr) })}</script>
    </body></html>`;
    const result = RightmoveScraper.parseHtml(html);
    expect(result.photos).toEqual([
      'https://media.rightmove.co.uk/good.jpg',
    ]);
  });

  function pageModel(arr: unknown[]): string {
    return `<script>window.PAGE_MODEL = ${JSON.stringify({ data: JSON.stringify(arr) })}</script>`;
  }

  it('marks lettings as rentals and keeps the pence of a charge', () => {
    const result = RightmoveScraper.parseHtml(
      pageModel([
        { propertyData: 1 },
        {
          propertySubType: 'Flat',
          transactionType: 'LET',
          prices: { primaryPrice: '£2,500 pcm' },
          annualServiceCharge: '£1,234.56',
          address: { displayAddress: 'Test St' },
        },
      ]),
    );
    expect(result.operationType).toBe('rent');
    expect(result.title).toBe('Flat to rent');
    expect(result.priceCents).toBe(250_000);
    expect(result.fees?.[0]?.amountCents).toBe(123_456);
  });

  it('survives a self-referencing PAGE_MODEL', () => {
    const result = RightmoveScraper.parseHtml(
      pageModel([{ propertyData: 1 }, { address: 2, images: [] }, { displayAddress: 3, self: 2 }, 'Loop St']),
    );
    expect(result.address).toBe('Loop St');
  });

  it.each([1, 2, 3, 5])('keeps %i bedrooms even though that is also a position', (beds) => {
    const arr: unknown[] = Array.from({ length: 200 }, (_, i) => `text ${i}`);
    arr[0] = { propertyData: 1 };
    arr[1] = { bedrooms: 20, bathrooms: 21, sizings: 22, address: 30 };
    arr[4] = null;
    arr[20] = beds;
    arr[21] = 1;
    arr[22] = [23];
    arr[23] = { unit: 24, minimumSize: 25, maximumSize: 25 };
    arr[24] = 'sqm';
    arr[25] = 75;
    arr[30] = { displayAddress: 31 };
    const result = RightmoveScraper.parseHtml(pageModel(arr));
    expect(result).toMatchObject({ beds, baths: 1, m2: 75, address: 'text 31' });
  });
});
