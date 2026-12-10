import { describe, it, expect } from 'vitest';
import { GrupoOlxScraper } from '../../src/scrapers/grupo-olx-scraper';
import { ScraperRegistry } from '../../src/scrapers/registry';

const LISTING = {
  title: 'Apartamento com 3 quartos a venda em Pinheiros',
  description: 'Apartamento reformado, andar alto, vista livre.',
  unitTypes: ['APARTMENT'],
  bedrooms: [3],
  bathrooms: [2],
  parkingSpaces: [1],
  usableAreas: [92],
  totalAreas: [110],
  amenities: ['ELEVATOR', 'POOL'],
  pricingInfos: [
    {
      businessType: 'SALE',
      price: '1.250.000',
      monthlyCondoFee: '850',
      yearlyIptu: '3.600',
    },
  ],
  address: {
    street: 'Rua dos Pinheiros',
    streetNumber: '500',
    neighborhood: 'Pinheiros',
    city: 'Sao Paulo',
    state: 'SP',
    point: { lat: -23.5665, lon: -46.6899 },
  },
  images: [
    'https://resizedimgs.vivareal.com/crop/342x256/vr.images.sp/aaa.jpg',
    'https://resizedimgs.vivareal.com/crop/342x256/vr.images.sp/bbb.jpg',
    'https://evil.example.com/tracker.jpg',
  ],
};

const page = (listing: unknown) =>
  `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: { pageProps: { initialProps: { data: { deeper: listing } } } },
  })}</script></body></html>`;

describe('GrupoOlxScraper', () => {
  const viva = new GrupoOlxScraper('vivareal');
  const zap = new GrupoOlxScraper('zapimoveis');

  it('canHandle is end-anchored per brand and does not cross over', () => {
    expect(viva.canHandle('https://www.vivareal.com.br/imovel/apto-123/')).toBe(true);
    expect(viva.canHandle('https://www.zapimoveis.com.br/imovel/123/')).toBe(false);
    expect(viva.canHandle('https://vivareal.com.br.evil.com/x')).toBe(false);
    expect(zap.canHandle('https://www.zapimoveis.com.br/imovel/123/')).toBe(true);
    expect(zap.canHandle('not-a-url')).toBe(false);
  });

  it('parses the listing node however deeply it is nested', () => {
    const r = GrupoOlxScraper.parseHtml(page(LISTING), 'vivareal');
    expect(r.source).toBe('vivareal');
    expect(r.priceCents).toBe(125000000);
    expect(r.currency).toBe('BRL');
    expect(r.operationType).toBe('sale');
    expect(r.propertyType).toBe('apartment');
    expect(r.beds).toBe(3);
    expect(r.baths).toBe(2);
    expect(r.parkingSpots).toBe(1);
    expect(r.m2).toBe(110);
    expect(r.m2Covered).toBe(92);
    expect(r.address).toBe('Rua dos Pinheiros 500, Pinheiros, Sao Paulo, SP');
    expect(r.neighborhood).toBe('Pinheiros');
    expect(r.lat).toBeCloseTo(-23.5665, 4);
    expect(r.lng).toBeCloseTo(-46.6899, 4);
  });

  it('emits the BR fee keys the BR market profile already knows', () => {
    const r = GrupoOlxScraper.parseHtml(page(LISTING), 'vivareal');
    expect(r.fees).toEqual([
      { key: 'condominio', amountCents: 85000, currency: 'BRL', cadence: 'monthly' },
      { key: 'iptu', amountCents: 360000, currency: 'BRL', cadence: 'annual' },
    ]);
  });

  it('upsizes gallery URLs and drops photos off the brand CDN', () => {
    const r = GrupoOlxScraper.parseHtml(page(LISTING), 'vivareal');
    expect(r.photos).toHaveLength(2);
    expect(r.photos[0]).toBe(
      'https://resizedimgs.vivareal.com/fit-in/1200x900/vr.images.sp/aaa.jpg',
    );
    expect(r.photos.some((p) => p.includes('evil.example.com'))).toBe(false);
  });

  it('reads RENTAL as rent and tolerates a missing address block', () => {
    const rental = {
      ...LISTING,
      address: undefined,
      pricingInfos: [{ businessType: 'RENTAL', price: 4500 }],
    };
    const r = GrupoOlxScraper.parseHtml(page(rental), 'zapimoveis');
    expect(r.operationType).toBe('rent');
    expect(r.priceCents).toBe(450000);
    expect(r.address).toBe('Unknown address');
    expect(r.photos.length).toBe(0); // vivareal CDN pinned out under the zap id
  });

  it('returns an empty listing (not a throw) when __NEXT_DATA__ is absent', () => {
    const r = GrupoOlxScraper.parseHtml('<html><body>nope</body></html>', 'vivareal');
    expect(r.address).toBe('Unknown address');
    expect(r.photos).toEqual([]);
  });

  it('is resolvable through the registry under both brands', () => {
    expect(ScraperRegistry.resolve('https://www.vivareal.com.br/imovel/1/')?.source).toBe(
      'vivareal',
    );
    expect(ScraperRegistry.resolve('https://www.zapimoveis.com.br/imovel/1/')?.source).toBe(
      'zapimoveis',
    );
  });
});
