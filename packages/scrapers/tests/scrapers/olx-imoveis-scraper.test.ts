import { describe, it, expect } from 'vitest';
import { OlxImoveisScraper } from '../../src/scrapers/olx-imoveis-scraper';
import { ScraperRegistry } from '../../src/scrapers/registry';

const AD = {
  subject: 'Apartamento 2 quartos Copacabana',
  body: 'Duas quadras da praia, portaria 24h.',
  price: 'R$ 690.000',
  location: { neighbourhood: 'Copacabana', municipality: 'Rio de Janeiro', uf: 'RJ' },
  properties: [
    { name: 're_type', value: 'Apartamentos' },
    { name: 'rooms', value: '2' },
    { name: 'bathrooms', value: '1' },
    { name: 'garage_spaces', value: '1' },
    { name: 'size', value: '68' },
    { name: 'condominio', value: 'R$ 950' },
    { name: 'iptu', value: 'R$ 1.800' },
  ],
  images: [
    { original: 'https://img.olx.com.br/images/11/111111.jpg' },
    { original: 'https://img.olx.com.br/images/22/222222.jpg' },
    { original: 'https://ads.example.net/banner.jpg' },
  ],
};

const page = (ad: unknown) =>
  `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: { pageProps: { wrapper: { ad } } },
  })}</script></body></html>`;

describe('OlxImoveisScraper', () => {
  const scraper = new OlxImoveisScraper();

  it('canHandle accepts olx.com.br and rejects spoofed suffixes', () => {
    expect(scraper.canHandle('https://rj.olx.com.br/.../apartamento-123')).toBe(true);
    expect(scraper.canHandle('https://olx.com.br.evil.com/x')).toBe(false);
    expect(scraper.canHandle('https://olx.pt/x')).toBe(false);
  });

  it('reads the flat properties array into typed fields', () => {
    const r = OlxImoveisScraper.parseHtml(page(AD), 'https://rj.olx.com.br/venda/apartamento-123');
    expect(r.source).toBe('olximoveis');
    expect(r.title).toBe('Apartamento 2 quartos Copacabana');
    expect(r.priceCents).toBe(69000000);
    expect(r.currency).toBe('BRL');
    expect(r.operationType).toBe('sale');
    expect(r.propertyType).toBe('apartment');
    expect(r.beds).toBe(2);
    expect(r.baths).toBe(1);
    expect(r.parkingSpots).toBe(1);
    expect(r.m2).toBe(68);
    expect(r.address).toBe('Copacabana, Rio de Janeiro, RJ');
    expect(r.fees).toEqual([
      { key: 'condominio', amountCents: 95000, currency: 'BRL', cadence: 'monthly' },
      { key: 'iptu', amountCents: 180000, currency: 'BRL', cadence: 'annual' },
    ]);
  });

  it('pins photos to the OLX CDN', () => {
    const r = OlxImoveisScraper.parseHtml(page(AD), 'https://rj.olx.com.br/venda/x');
    expect(r.photos).toEqual([
      'https://img.olx.com.br/images/11/111111.jpg',
      'https://img.olx.com.br/images/22/222222.jpg',
    ]);
  });

  it('derives rent from the URL slug and survives a missing location', () => {
    const r = OlxImoveisScraper.parseHtml(
      page({ ...AD, location: undefined }),
      'https://sp.olx.com.br/aluguel/apartamento-9',
    );
    expect(r.operationType).toBe('rent');
    expect(r.address).toBe('Unknown address');
  });

  it('returns an empty listing when the ad node is missing', () => {
    const r = OlxImoveisScraper.parseHtml('<html></html>', 'https://olx.com.br/x');
    expect(r.address).toBe('Unknown address');
    expect(r.photos).toEqual([]);
  });

  it('is resolvable through the registry', () => {
    expect(ScraperRegistry.resolve('https://rj.olx.com.br/x-1')?.source).toBe('olximoveis');
  });
});
