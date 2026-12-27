import { parseAreaM2 } from '../../src/scrapers/area';
import { describe, expect, it, vi } from 'vitest';
import { FakeLlmClient } from '@reeltor/conversation/llm-client';
import {
  fetchUnlockedHtml,
  fetchViaDirectHttp,
} from '../../src/scrapers/web-unlocker';
import { GenericJsonLdScraper } from '../../src/scrapers/generic-jsonld';
import { ScraperRegistry } from '../../src/scrapers/registry';
import {
  parseListingText,
  parseListingTextRegex,
} from '../../src/scrapers/parse-listing-text';

const publicResolve = async () => ['203.0.113.10'];

describe('Rung 0 direct SSRF-safe HTTP fetch', () => {
  it('returns HTML directly at $0 without invoking Firecrawl/ScrapingBee/browser', async () => {
    const html = `<!DOCTYPE html><html><head><title>123 Maple St</title></head><body><main>${'Listing detail content for Demo Realty. '.repeat(20)}</main></body></html>`;
    const fetchImpl = vi.fn(async () => new Response(html, { status: 200 }));
    const browserImpl = vi.fn(async () => '<html>browser</html>');

    const out = await fetchUnlockedHtml('https://example-realty.test/listing/1', {
      country: 'US',
      languages: ['en-US'],
      fetchImpl: fetchImpl as unknown as typeof fetch,
      browserImpl,
      resolveHost: publicResolve,
    });

    expect(out).toContain('123 Maple St');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(browserImpl).not.toHaveBeenCalled();
  });

  it('rejects a challenge page on Rung 0 and falls back to browser', async () => {
    const challengeHtml = `<html><head><script>window._cf_chl_opt={};</script></head><body><div id="challenge-running">${'x'.repeat(600)}</div></body></html>`;
    const fetchImpl = vi.fn(async () => new Response(challengeHtml, { status: 200 }));
    const browserImpl = vi.fn(async () => '<html><body>Unlocked via browser</body></html>');

    const out = await fetchUnlockedHtml('https://example-realty.test/listing/1', {
      country: 'US',
      languages: ['en-US'],
      fetchImpl: fetchImpl as unknown as typeof fetch,
      browserImpl,
      resolveHost: publicResolve,
    });

    expect(out).toContain('Unlocked via browser');
    expect(browserImpl).toHaveBeenCalledTimes(1);
  });

  it('blocks an SSRF redirect hop during Rung 0 direct HTTP fetch', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
      }),
    );

    await expect(
      fetchViaDirectHttp(
        'https://example-realty.test/redirect',
        { country: 'US', languages: ['en-US'], resolveHost: publicResolve },
        fetchImpl as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ name: 'ScrapeSsrfError' });
  });
});

describe('GenericJsonLdScraper & ScraperRegistry fallback', () => {
  const GENERIC_HTML = `<!DOCTYPE html>
  <html>
    <head>
      <title>Sunny 3BR House for Sale | Demo Realty</title>
      <meta property="og:title" content="Sunny 3BR House for Sale in Maplewood" />
      <meta property="og:image" content="https://cdn.example-realty.test/og-hero.jpg" />
      <meta property="og:image" content="https://cdn.example-realty.test/favicon.png" />
      <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@type": "SingleFamilyResidence",
          "name": "Sunny 3BR House for Sale in Maplewood",
          "description": "Bright family home listed by Demo Realty with private garden.",
          "numberOfBedrooms": 3,
          "numberOfBathroomsTotal": 2,
          "floorSize": { "@type": "QuantitativeValue", "value": 1615, "unitCode": "FTK" },
          "address": {
            "@type": "PostalAddress",
            "streetAddress": "123 Maple St",
            "addressLocality": "Maplewood",
            "addressRegion": "Demo State"
          },
          "geo": { "@type": "GeoCoordinates", "latitude": 40.731, "longitude": -74.273 },
          "image": [
            "https://cdn.example-realty.test/photo-1.jpg",
            { "@type": "ImageObject", "url": "https://cdn.example-realty.test/photo-2.jpg" }
          ],
          "offers": {
            "@type": "Offer",
            "price": 540000,
            "priceCurrency": "USD"
          }
        }
      </script>
    </head>
    <body></body>
  </html>`;

  it('parses Schema.org JSON-LD + OpenGraph with sqft->m2 conversion and geo', () => {
    const parsed = GenericJsonLdScraper.parseHtml(GENERIC_HTML);
    expect(parsed.source).toBe('generic');
    expect(parsed.title).toContain('Sunny 3BR House');
    expect(parsed.address).toContain('123 Maple St');
    expect(parsed.neighborhood).toBe('Maplewood');
    expect(parsed.propertyType).toBe('house');
    expect(parsed.operationType).toBe('sale');
    expect(parsed.priceCents).toBe(54_000_000);
    expect(parsed.currency).toBe('USD');
    expect(parsed.beds).toBe(3);
    expect(parsed.baths).toBe(2);
    // 1615 sqft / 10.7639104 ≈ 150 m2
    expect(parsed.m2).toBe(150);
    expect(parsed.lat).toBeCloseTo(40.731, 2);
    expect(parsed.lng).toBeCloseTo(-74.273, 2);
    expect(parsed.photos).toContain('https://cdn.example-realty.test/photo-1.jpg');
    expect(parsed.photos).toContain('https://cdn.example-realty.test/photo-2.jpg');
    expect(parsed.photos).toContain('https://cdn.example-realty.test/og-hero.jpg');
    expect(parsed.photos.some((p) => p.includes('favicon'))).toBe(false);
  });

  it('registers GenericJsonLdScraper as universal fallback in ScraperRegistry.resolveWithFallback', () => {
    expect(ScraperRegistry.resolve('https://demo-brokerage.example/homes/123')).toBeNull();
    const fallback = ScraperRegistry.resolveWithFallback('https://demo-brokerage.example/homes/123');
    expect(fallback?.source).toBe('generic');
    expect(ScraperRegistry.resolveWithFallback('https://www.zonaprop.com.ar/propiedades/1.html')?.source).toBe('zonaprop');
    expect(ScraperRegistry.resolveWithFallback('not-a-url')).toBeNull();
  });
});

describe('parseListingText (Paste Listing Text $0 regex + structured LLM)', () => {
  it('extracts EN, ES, and PT listings deterministically at $0 without an LLM', async () => {
    const es = await parseListingText({
      text: 'Hermoso departamento en venta en Palermo\nUSD 250.000\n2 dormitorios, 1 baño, 72 m², 1 cochera, pileta y balcón.',
      llm: null,
    });
    expect(es.extractionMethod).toBe('regex');
    expect(es.listing.operationType).toBe('sale');
    expect(es.listing.propertyType).toBe('apartment');
    expect(es.listing.priceCents).toBe(25_000_000);
    expect(es.listing.currency).toBe('USD');
    expect(es.listing.beds).toBe(2);
    expect(es.listing.baths).toBe(1);
    expect(es.listing.m2).toBe(72);
    expect(es.listing.parkingSpots).toBe(1);
    expect(es.listing.neighborhood).toBe('Palermo');
    expect(es.listing.amenities).toContain('Pool');
    expect(es.listing.amenities).toContain('Balcony');

    const pt = parseListingTextRegex(
      'Apartamento para alugar em Pinheiros\nR$ 4.500\n3 quartos, 2 banheiros, 95 m2, 2 vagas.',
    );
    expect(pt.operationType).toBe('rent');
    expect(pt.currency).toBe('BRL');
    expect(pt.priceCents).toBe(450_000);
    expect(pt.beds).toBe(3);
    expect(pt.baths).toBe(2);
    expect(pt.m2).toBe(95);
    expect(pt.parkingSpots).toBe(2);

    const en = parseListingTextRegex(
      'Townhouse for sale in Brookline\n$850k · 4 beds · 3 baths · 2,153 sqft',
    );
    expect(en.operationType).toBe('sale');
    expect(en.propertyType).toBe('house');
    expect(en.priceCents).toBe(85_000_000);
    expect(en.beds).toBe(4);
    expect(en.baths).toBe(3);
    expect(en.m2).toBe(200);
  });

  it('uses structured LLM extraction when provided and fills gaps with regex', async () => {
    const fakeLlm = new FakeLlmClient([
      JSON.stringify({
        title: 'Modern Loft at 123 Maple St',
        address: '123 Maple St',
        neighborhood: 'Demo District',
        priceCents: 32000000,
        currency: 'USD',
        beds: 2,
        baths: 2,
        m2: 88,
        operationType: 'sale',
        propertyType: 'apartment',
      }),
    ]);

    const res = await parseListingText({
      text: 'Modern loft at 123 Maple St, USD 320,000, 2 beds, 2 baths, 88 sqm, pool',
      llm: fakeLlm,
    });
    expect(res.extractionMethod).toBe('llm');
    expect(res.listing.title).toBe('Modern Loft at 123 Maple St');
    expect(res.listing.priceCents).toBe(32_000_000);
    expect(res.listing.neighborhood).toBe('Demo District');
    expect(res.listing.m2).toBe(88);
  });
});

describe('localized amounts and markup', () => {
  it.each([
    ['Casa em Moema R$ 1,2 milhão', 120_000_000, 'BRL'],
    ['Apartamento R$ 2 milhões à venda', 200_000_000, 'BRL'],
    ['Depto USD 1,2 millones', 120_000_000, 'USD'],
    ['Depto en venta USD 180 mil', 18_000_000, 'USD'],
    ['Flat £1.5 million', 150_000_000, 'GBP'],
    ['House €450k', 45_000_000, 'EUR'],
    ['Depto USD 250.000, 3 ambientes', 25_000_000, 'USD'],
    ['Lote $ 250.000 ARS', 25_000_000, 'ARS'],
  ])('reads the price in "%s"', (text, priceCents, currency) => {
    expect(parseListingTextRegex(text)).toMatchObject({ priceCents, currency });
  });

  it('keeps apostrophes and decodes numeric entities in meta content', () => {
    const listing = GenericJsonLdScraper.parseHtml(
      '<meta property="og:title" content="King\'s Road flat &#8211; 2 beds &#x2014; caf&#233;">',
    );
    expect(listing.title).toBe("King's Road flat \u2013 2 beds \u2014 café");
  });

  it.each([
    ['40,5', 41],
    ['40.5', 41],
    ['1.200', 1200],
    ['1,200', 1200],
    ['85', 85],
  ])('parses the area %s as %i m²', (raw, m2) => {
    expect(parseAreaM2(raw)).toBe(m2);
  });
});
