import { describe, it, expect } from 'vitest';
import { DubizzleScraper } from '../../src/scrapers/dubizzle-scraper';
import fs from 'node:fs';
import path from 'node:path';

const scraper = new DubizzleScraper();

const fixturePath = path.resolve(__dirname, 'fixtures/dubizzle.html');
const realFixture = fs.readFileSync(fixturePath, 'utf-8');

// Mirrors the real Redux-hydrated __NEXT_DATA__ structure from dubizzle.com.
// Price: 73,000 AED/year, size 802 sqft, 1 bed, 2 baths.
const REDUX_PAYLOAD = {
  price: 73000,
  bedrooms: 1,
  bathrooms: 2,
  size: 802,
  name: {
    en: 'High Floor Unit | Fully Furnished | Fully Upgraded',
    ar: 'شقة في طابق مرتفع | مفروشة بالكامل',
  },
  description: {
    en: 'Harbor Real Estate welcomes you to The Square Tower, a luxurious apartment nestled in JVC. This stunning 1-bedroom, 2-bathroom unit offers panoramic views.',
    ar: 'وصف بالعربية',
  },
  location_path: [
    { name: { en: 'JVC District 13', ar: 'منطقة JVC 13' } },
    { name: { en: 'Dubai', ar: 'دبي' } },
    { name: { en: 'UAE', ar: 'الإمارات' } },
  ],
  coordinates: { lat: 25.05, lng: 55.21 },
  photos: [
    { main: 'https://dbz-images.dubizzle.com/images/2026/06/11/abc/main1.jpg', micro: 'https://dbz-images.dubizzle.com/images/2026/06/11/abc/micro1.jpg' },
    { main: 'https://dbz-images.dubizzle.com/images/2026/06/11/abc/main2.jpg', micro: 'https://dbz-images.dubizzle.com/images/2026/06/11/abc/micro2.jpg' },
    { main: 'https://dbz-images.dubizzle.com/images/2026/06/11/abc/main3.jpg', micro: 'https://dbz-images.dubizzle.com/images/2026/06/11/abc/micro3.jpg' },
  ],
};

const NEXT_DATA = JSON.stringify({
  props: {
    pageProps: {
      reduxWrapperActionsGIPP: [
        { type: 'some/other/action', payload: null },
        {
          type: 'listings/detailPropertyRequest/fulfilled',
          payload: REDUX_PAYLOAD,
        },
      ],
    },
  },
});

const FIXTURE_WITH_NEXT = `<!DOCTYPE html>
<html>
<head><title>Dubizzle</title></head>
<body>
  <script id="__NEXT_DATA__" type="application/json">${NEXT_DATA}</script>
  <div id="__next"><!-- app content --></div>
</body>
</html>`;

describe('DubizzleScraper', () => {
  it('canHandle matches dubizzle.com URLs', () => {
    expect(scraper.canHandle('https://www.dubizzle.com/property/123')).toBe(true);
    expect(scraper.canHandle('https://dubizzle.com/en/property/456')).toBe(true);
    expect(scraper.canHandle('https://abudhabi.dubizzle.com/property/789')).toBe(true);
    expect(scraper.canHandle('https://bayut.com/property/123')).toBe(false);
    expect(scraper.canHandle('https://propertyfinder.ae/property/123')).toBe(false);
  });

  it('canHandle returns false for invalid URLs', () => {
    expect(scraper.canHandle('not-a-url')).toBe(false);
  });

  it('parses listing from Redux-hydrated __NEXT_DATA__', () => {
    const result = DubizzleScraper.parseHtml(FIXTURE_WITH_NEXT);
    expect(result.source).toBe('dubizzle');
    expect(result.priceCents).toBe(7300000);
    expect(result.currency).toBe('AED');
    expect(result.beds).toBe(1);
    expect(result.baths).toBe(2);
    // 802 sqft / 10.7639104 ≈ 74.5 → Math.round = 75 m²
    expect(result.m2).toBe(75);
    expect(result.title).toBe('High Floor Unit | Fully Furnished | Fully Upgraded');
    expect(result.title).toContain('High Floor');
    expect(result.descriptionLong).toContain('Harbor Real Estate');
  });

  it('reads the payload currency before the AED fallback', () => {
    const data = {
      props: {
        pageProps: {
          reduxWrapperActionsGIPP: [
            {
              type: 'listings/detailPropertyRequest/fulfilled',
              payload: { price: 500000, currency: 'usd' },
            },
          ],
        },
      },
    };
    const html = `<!DOCTYPE html><html><body>
      <script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>
    </body></html>`;
    const result = DubizzleScraper.parseHtml(html);
    expect(result.currency).toBe('USD');
  });

  it('falls back to AED when the payload omits a currency', () => {
    // The real fixture has no currency field.
    expect(DubizzleScraper.parseHtml(FIXTURE_WITH_NEXT).currency).toBe('AED');
  });

  it('extracts photos from photos[].main', () => {
    const result = DubizzleScraper.parseHtml(FIXTURE_WITH_NEXT);
    expect(result.photos.length).toBe(3);
    for (const u of result.photos) {
      expect(/dubizzle\.com/i.test(u)).toBe(true);
      expect(u).toContain('main');
    }
  });

  it('builds address from location_path names', () => {
    const result = DubizzleScraper.parseHtml(FIXTURE_WITH_NEXT);
    expect(result.address).toBe('JVC District 13, Dubai, UAE');
  });

  it('extracts coordinates', () => {
    const result = DubizzleScraper.parseHtml(FIXTURE_WITH_NEXT);
    expect(result.lat).toBe(25.05);
    expect(result.lng).toBe(55.21);
  });

  it('filters out non-dubizzle photos', () => {
    const data = {
      props: {
        pageProps: {
          reduxWrapperActionsGIPP: [{
            type: 'listings/detailPropertyRequest/fulfilled',
            payload: {
              photos: [
                { main: 'https://dbz-images.dubizzle.com/good.jpg' },
                { main: 'https://evil.com/bad.jpg' },
              ],
            },
          }],
        },
      },
    };
    const html = `<!DOCTYPE html><html><body>
      <script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>
    </body></html>`;
    const result = DubizzleScraper.parseHtml(html);
    expect(result.photos).toEqual(['https://dbz-images.dubizzle.com/good.jpg']);
  });

  it('falls back to DOM parse when __NEXT_DATA__ has no Redux action', () => {
    const data = {
      props: {
        pageProps: {
          reduxWrapperActionsGIPP: [
            { type: 'some/other/action' },
          ],
        },
      },
    };
    const html = `<!DOCTYPE html><html><body>
      <script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>
    </body></html>`;
    const result = DubizzleScraper.parseHtml(html);
    expect(result.source).toBe('dubizzle');
    expect(result.address).toBe('Unknown address');
    expect(result.photos).toEqual([]);
  });

  it('parses the synthetic fixture', () => {
    const result = DubizzleScraper.parseHtml(realFixture);
    expect(result.source).toBe('dubizzle');
    expect(result.priceCents).toBe(7300000);
    expect(result.currency).toBe('AED');
    // category "property-for-rent" → rent (AED 73,000 is the annual rent)
    expect(result.operationType).toBe('rent');
    expect(result.beds).toBe(1);
    expect(result.baths).toBe(2);
    expect(result.title).toContain('Demo Realty');
    expect(result.photos.length).toBeGreaterThan(0);
    for (const u of result.photos) {
      expect(/dubizzle\.com/i.test(u)).toBe(true);
    }
  });

  it('handles malformed JSON gracefully', () => {
    const html = '<html><body><script id="__NEXT_DATA__" type="application/json">not json</script></body></html>';
    const result = DubizzleScraper.parseHtml(html);
    expect(result.source).toBe('dubizzle');
    expect(result.address).toBe('Unknown address');
  });
});
