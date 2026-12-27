import { describe, it, expect } from 'vitest';
import {
  scrapedToImportMeta,
  sourceToMarket,
} from '../../src/scrapers/to-import-payload';
import type { ScrapedListing } from '../../src/scrapers/types';

describe('scrapedToImportMeta', () => {
  it('maps a ScrapedListing into the listing_imports meta + photos shape', () => {
    const scraped: ScrapedListing = {
      source: 'zonaprop',
      address: 'Villaflor Azucena 300',
      neighborhood: 'Puerto Madero',
      propertyType: 'apartment',
      priceCents: 120000,
      currency: 'USD',
      expensasCents: 54600000,
      beds: 1,
      baths: 1,
      m2: 62,
      m2Covered: 58,
      disposition: '2 ambientes',
      operationType: 'rent',
      descriptionLong: 'Lovely flat',
      photos: ['https://cdn/x.jpg', 'https://cdn/y.jpg'],
    };
    const { listingMeta, photos } = scrapedToImportMeta(scraped);
    // m2 is mapped onto the `sqm` payload key the form seed reads.
    expect(listingMeta.sqm).toBe(62);
    expect(listingMeta.sqmCovered).toBe(58);
    expect(listingMeta.priceCents).toBe(120000);
    expect(listingMeta.currency).toBe('USD');
    expect(listingMeta.neighborhood).toBe('Puerto Madero');
    expect(listingMeta.disposition).toBe('2 ambientes');
    expect(listingMeta.operationType).toBe('rent');
    expect(photos).toEqual(['https://cdn/x.jpg', 'https://cdn/y.jpg']);
  });

  it('sets market=AR for zonaprop/argenprop/mercadolibre', () => {
    for (const source of ['zonaprop', 'argenprop', 'mercadolibre']) {
      const scraped: ScrapedListing = {
        source,
        address: 'Av. Santa Fe 1234',
        photos: [],
      };
      const { listingMeta } = scrapedToImportMeta(scraped);
      expect(listingMeta.market).toBe('AR');
    }
  });

  it('sets market=AR for properati (Argentine portal)', () => {
    const scraped: ScrapedListing = {
      source: 'properati',
      address: 'Av. del Libertador 5000',
      photos: [],
    };
    const { listingMeta } = scrapedToImportMeta(scraped);
    expect(listingMeta.market).toBe('AR');
  });

  it('sets market=UAE for bayut', () => {
    const scraped: ScrapedListing = {
      source: 'bayut',
      address: 'Downtown Dubai',
      photos: [],
    };
    const { listingMeta } = scrapedToImportMeta(scraped);
    expect(listingMeta.market).toBe('UAE');
  });

  it('does not stamp UAE on bayut.com.eg or bayut.sa (no EG/SA enum yet)', () => {
    expect(
      scrapedToImportMeta(
        { source: 'bayut', address: 'New Cairo', photos: [] },
        'https://www.bayut.com.eg/property/1',
      ).listingMeta.market,
    ).toBeUndefined();
    expect(
      scrapedToImportMeta(
        { source: 'bayut', address: 'Riyadh', photos: [] },
        'https://www.bayut.sa/property/1',
      ).listingMeta.market,
    ).toBeUndefined();
    expect(
      scrapedToImportMeta(
        { source: 'bayut', address: 'Dubai Marina', photos: [] },
        'https://www.bayut.com/property/1',
      ).listingMeta.market,
    ).toBe('UAE');
  });

  it('sets market=UAE for propertyfinder', () => {
    const scraped: ScrapedListing = {
      source: 'propertyfinder',
      address: 'Dubai Marina',
      photos: [],
    };
    const { listingMeta } = scrapedToImportMeta(scraped);
    expect(listingMeta.market).toBe('UAE');
  });

  it('sets market=UAE for dubizzle', () => {
    const scraped: ScrapedListing = {
      source: 'dubizzle',
      address: 'Palm Jumeirah',
      photos: [],
    };
    const { listingMeta } = scrapedToImportMeta(scraped);
    expect(listingMeta.market).toBe('UAE');
  });

  it('sets market=US for unknown sources', () => {
    const scraped: ScrapedListing = {
      source: 'unknown',
      address: '123 Main St',
      photos: [],
    };
    const { listingMeta } = scrapedToImportMeta(scraped);
    expect(listingMeta.market).toBe('US');
  });

  it('leaves the market open for the generic scraper, which reads any country', () => {
    const { listingMeta } = scrapedToImportMeta({ source: 'generic', address: 'Calle 1', photos: [] });
    expect(listingMeta).not.toHaveProperty('market');
  });

  it('maps new sources to their markets', () => {
    expect(scrapedToImportMeta({ source: 'inmuebles24', photos: [] }).listingMeta.market).toBe('MX');
    expect(scrapedToImportMeta({ source: 'idealista', photos: [] }).listingMeta.market).toBe('ES');
    expect(scrapedToImportMeta({ source: 'rightmove', photos: [] }).listingMeta.market).toBe('UK');
  });

  it('passes generic fees through', () => {
    const meta = scrapedToImportMeta({
      source: 'idealista', photos: [],
      fees: [{ key: 'comunidad', amountCents: 9000, currency: 'EUR', cadence: 'monthly' }],
    }).listingMeta as Record<string, unknown>;
    expect(meta.fees).toEqual([{ key: 'comunidad', amountCents: 9000, currency: 'EUR', cadence: 'monthly' }]);
  });

  it('keeps legacy expensasCents → ARS fallback', () => {
    const meta = scrapedToImportMeta({ source: 'argenprop', photos: [], expensasCents: 12500000 }).listingMeta as Record<string, unknown>;
    expect(meta.fees).toEqual([{ key: 'expensas', amountCents: 12500000, currency: 'ARS', cadence: 'monthly' }]);
  });

  it('maps expensasCents to fees[] with ARS/monthly', () => {
    const scraped: ScrapedListing = {
      source: 'zonaprop',
      address: 'Av. Corrientes 1200',
      expensasCents: 54600000,
      photos: [],
    };
    const { listingMeta } = scrapedToImportMeta(scraped);
    expect(listingMeta.fees).toEqual([
      { key: 'expensas', amountCents: 54600000, currency: 'ARS', cadence: 'monthly' },
    ]);
    // expensasCents should NOT appear in the payload directly
    expect(listingMeta.expensasCents).toBeUndefined();
  });

  it('produces empty fees[] when no expensasCents', () => {
    const scraped: ScrapedListing = {
      source: 'zonaprop',
      address: 'Av. Corrientes 1200',
      photos: [],
    };
    const { listingMeta } = scrapedToImportMeta(scraped);
    expect(listingMeta.fees).toEqual([]);
  });

  it('passes through a directly-scraped lat/lng pin', () => {
    const scraped: ScrapedListing = {
      source: 'zonaprop',
      address: 'Av. Corrientes 1200',
      lat: -34.6037,
      lng: -58.3816,
      photos: [],
    };
    const { listingMeta } = scrapedToImportMeta(scraped);
    expect(listingMeta.lat).toBe(-34.6037);
    expect(listingMeta.lng).toBe(-58.3816);
  });

  it('leaves lat/lng undefined when the scrape has no pin', () => {
    const scraped: ScrapedListing = {
      source: 'zonaprop',
      address: 'Av. Corrientes 1200',
      photos: [],
    };
    const { listingMeta } = scrapedToImportMeta(scraped);
    expect(listingMeta.lat).toBeUndefined();
    expect(listingMeta.lng).toBeUndefined();
  });
});

describe('sourceToMarket: Brazil', () => {
  it('maps every Brazilian source to BR, not the US fallback', () => {
    for (const source of ['vivareal', 'zapimoveis', 'imovelweb', 'olximoveis']) {
      expect(sourceToMarket(source)).toBe('BR');
    }
  });

  it('never lets a REGISTERED source fall through to the US default', async () => {
    // US has no portal in the registry. Anything landing on 'US' is a source
    // that was registered without a market entry, which silently ships ft2/USD.
    const { ScraperRegistry } = await import('../../src/scrapers/registry');
    for (const source of ScraperRegistry.supportedSources()) {
      expect(sourceToMarket(source), source).not.toBe('US');
    }
  });

  it('carries BR condominio + iptu fees straight through to listingMeta', () => {
    const { listingMeta } = scrapedToImportMeta({
      source: 'vivareal',
      address: 'Rua Oscar Freire 100',
      photos: [],
      fees: [
        { key: 'condominio', amountCents: 60_000, currency: 'BRL', cadence: 'monthly' },
        { key: 'iptu', amountCents: 120_000, currency: 'BRL', cadence: 'annual' },
      ],
    });
    expect(listingMeta.market).toBe('BR');
    expect(listingMeta.fees).toHaveLength(2);
  });
});
