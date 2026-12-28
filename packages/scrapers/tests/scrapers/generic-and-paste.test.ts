import { M2_TO_SQFT } from '@reeltor/listings/markets';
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
    // 1615 sqft / 10.7639104 ≈ 150.04 m2
    expect(parsed.m2).toBe(150.04);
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
    expect(en.m2).toBe(200.02);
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

describe('pasted price with the currency after the amount', () => {
  it.each([
    ['Piso en venta\n250.000 €\n3 habitaciones', 250_000, 'EUR'],
    ['Piso en venta\n250.000 €\n120 m²', 250_000, 'EUR'],
    ['250.000 € 3 habitaciones', 250_000, 'EUR'],
    ['Calle Mayor 45 € 250.000', 250_000, 'EUR'],
    ['Piso, 250.000 euros', 250_000, 'EUR'],
    ['Chalet 1,2 millones de euros', 1_200_000, 'EUR'],
    ['Apartment for sale\n250,000 AED\n2 beds', 250_000, 'AED'],
    ['Local 3.500 €/m². Precio 420.000 €', 420_000, 'EUR'],
    ['Apt 1500 $900', 900, undefined],
  ])('reads "%s"', (text, price, currency) => {
    expect(parseListingTextRegex(text)).toMatchObject({ priceCents: price * 100, currency });
  });
});

describe('a bare "$" in pasted text', () => {
  it.each([
    ['Depto en venta en Buenos Aires $ 90.000.000', 'US', 'USD'],
    ['Casa en venta en CDMX $ 4.500.000', null, undefined],
    ['Depto en venta $ 90.000.000', 'AR', 'ARS'],
    ['Casa en venta $ 4.500.000', 'MX', 'MXN'],
    ['Piso en venta $ 100.000', null, undefined],
    ['House for sale $450,000', 'AR', undefined],
    ['Depto en venta U$S 90.000', 'AR', 'USD'],
  ])('"%s" with market %s is %s', (text, market, currency) => {
    expect(parseListingTextRegex(text, market).currency).toBe(currency);
  });

  it('does not take the model\'s guess of US dollars', async () => {
    const llm = new FakeLlmClient([
      JSON.stringify({ title: 'Depto', address: 'Palermo', priceCents: 9_000_000_000, currency: 'USD', m2: 40.5 }),
    ]);
    const { listing } = await parseListingText({
      text: 'Depto en venta en Palermo $ 90.000.000',
      market: 'AR',
      llm,
    });
    expect(listing).toMatchObject({ currency: 'ARS', m2: 40.5 });
  });
});

it.each([
  ['Departamento en venta en Cancún. Precio: USD $250,000', 'MX'],
  ['House for sale in Santa Fe, New Mexico. $250,000', 'US'],
])('keeps the US dollars the model read in "%s"', async (text, market) => {
  const llm = new FakeLlmClient([
    JSON.stringify({ title: 'Home', address: 'Home', priceCents: 25_000_000, currency: 'USD' }),
  ]);
  const { listing } = await parseListingText({ text, market, llm });
  expect(listing).toMatchObject({ priceCents: 25_000_000, currency: 'USD' });
});

it.each([
  ['bare "$" in English in Argentina', 'House for sale $450,000', 'AR', 'USD', 'USD'],
  ['bare "$" without a market', 'Casa en venta $ 450.000', null, 'ARS', 'ARS'],
  ['bare "$" in Brazil', 'Casa $ 450.000', 'BR', 'USD', 'USD'],
  ['bare "$" the market reads', 'Alquilo PH Boedo $ 450.000', 'AR', 'USD', 'ARS'],
  ['a US listing in Spanish', 'Renta en Houston $1,450, 2 recámaras', 'US', 'MXN', 'USD'],
  ['an explicit mark', 'Piso en venta 250.000 €', 'ES', 'USD', 'EUR'],
  ['pesos of an unknown country', 'Casa en venta 4 millones de pesos', 'US', 'MXN', 'MXN'],
  ['pesos it takes for dollars', 'Casa en venta 4 millones de pesos', 'US', 'USD', undefined],
  ['a foreign dollar', 'House in Toronto C$450,000', 'US', 'USD', undefined],
  ['the price the text states', 'Vendo casa USD 90.000. Expensas $ 450.000', 'AR', 'ARS', 'USD'],
  ['the amount it picked where the parser does not choose', 'Casa en venta. Contado $ 450.000, financiado USD 480.000', 'AR', 'USD', 'ARS'],
  ['no price the parser finds', 'Casa en venta, 450 mil', 'AR', 'USD', 'USD'],
])('settles the model\'s currency against %s', async (_case, text, market, guess, expected) => {
  const llm = new FakeLlmClient([
    JSON.stringify({ title: 'Home', address: 'Home', priceCents: 45_000_000, currency: guess }),
  ]);
  const { listing } = await parseListingText({ text, market, llm });
  expect(listing.currency).toBe(expected);
});

describe('sale or rent', () => {
  it.each([
    ['House for sale, great rental yield', 'sale'],
    ['Great rental yield, house for sale', 'sale'],
    ['Venta. Renta garantizada', 'sale'],
    ['Apartamento à venda, aluguel garantido', 'sale'],
    ['Depto en alquiler, ideal para quien vende', 'rent'],
    ['Alquiler temporal en la costa', 'temporary'],
    ['Departamento en alquiler temporario', 'temporary'],
    ['Not for sale: flat for rent', 'rent'],
    ['Casa en venta, apta alquiler temporal', 'sale'],
  ] as const)('"%s" is %s', (text, operationType) => {
    expect(parseListingTextRegex(text).operationType).toBe(operationType);
    expect(
      GenericJsonLdScraper.parseHtml(`<title>${text}</title>`).operationType,
    ).toBe(operationType);
  });
});

it('gives back the ft² of a pasted listing', () => {
  const { m2 } = parseListingTextRegex('Flat for sale, 1,650 sq ft');
  expect(Math.round(m2! * M2_TO_SQFT)).toBe(1650);
});

it('does not take the agency for the property', () => {
  const agency = {
    '@type': 'RealEstateAgent',
    name: 'Demo Realty',
    image: 'https://demo.example/office.jpg',
    address: { streetAddress: '1 Office Plaza' },
    geo: { latitude: 30.1, longitude: -97.1 },
  };
  const page = (...nodes: unknown[]) =>
    `<meta property="og:title" content="9 Elm St">${nodes
      .map((n) => `<script type="application/ld+json">${JSON.stringify(n)}</script>`)
      .join('')}`;
  const alone = GenericJsonLdScraper.parseHtml(page(agency));
  expect(alone).toMatchObject({ title: '9 Elm St', address: '9 Elm St', photos: [] });
  expect(alone.lat).toBeUndefined();
  const both = GenericJsonLdScraper.parseHtml(
    page(agency, { '@type': 'House', name: 'Elm', geo: { latitude: 30.5, longitude: -97.5 } }),
  );
  expect(both).toMatchObject({ title: 'Elm', lat: 30.5, lng: -97.5 });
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
    ['40,5', 40.5],
    ['40.5', 40.5],
    ['1.234,56', 1234.56],
    ['1,234.56', 1234.56],
    ['1.200', 1200],
    ['1,200', 1200],
    ['85', 85],
  ])('parses the area %s as %d m²', (raw, m2) => {
    expect(parseAreaM2(raw)).toBe(m2);
  });
});

describe('places in a pasted text', () => {
  it.each([
    ['Casa en Barrio Cerrado - Nordelta\nPrecio: USD 310.000', undefined],
    ['Casa en venta en Barrio Privado, Pilar', undefined],
    ['Casa en venta en Fraccionamiento Privado, Querétaro', undefined],
    ['Casa en Venta en Condominio, Jiutepec', undefined],
    ['Apartamento à venda em Condomínio Fechado, Cotia', undefined],
    ['Casa en venta en Country Club Los Cardales, Campana', 'Country Club Los Cardales'],
    ['Casa en venta en Barrio Privado Los Alisos, Pilar', 'Barrio Privado Los Alisos'],
    ['Casa en venta en Barrio Norte, Pilar', 'Barrio Norte'],
  ])('%s', (text, neighborhood) => {
    expect(parseListingTextRegex(text).neighborhood).toBe(neighborhood);
  });

  it.each([
    ['Apartamento à venda no Jardim Paulista', false],
    ['Casa à venda, Jardim Europa, Sorocaba', false],
    ['Piso en Avenida Jardín Botánico, Gijón', false],
    ['Casa con jardín y pileta', true],
    ['Casa no Jardim Europa com jardim', true],
  ])('garden in "%s": %s', (text, garden) => {
    expect((parseListingTextRegex(text).amenities ?? []).includes('Garden')).toBe(garden);
  });
});
