import { describe, expect, it } from 'vitest';
import { reeltorJsonMapper } from '../../src/feeds/reeltor-json';
import type { FeedAgent, FeedListing } from '../../src/feeds/types';

const AGENT: FeedAgent = {
  slug: 'ana-lopez',
  displayName: 'Ana Lopez',
  email: 'ana@example.com',
  phoneE164: '+5491145558821',
  market: 'AR',
};

function listing(over: Partial<FeedListing> = {}): FeedListing {
  return {
    id: '5b0f6f1e-0000-4000-8000-000000000001',
    publicSlug: 'loft-caballito',
    publicUrl: 'https://example.com/es-AR/p/loft-caballito',
    title: 'Loft en Caballito',
    status: 'active',
    operationType: 'sale',
    propertyType: 'apartment',
    priceCents: 12000000,
    currency: 'USD',
    beds: 2,
    baths: 1,
    m2: 62,
    market: 'AR',
    neighborhood: 'Caballito',
    addressPublicPart: 'Av. Rivadavia al 5000',
    descriptionLong: 'Luminoso, dos ambientes, patio.',
    amenities: ['balcony'],
    lat: -34.6187,
    lng: -58.4416,
    photoUrls: ['https://cdn.example/1.jpg'],
    updatedAt: '2026-07-24T10:00:00.000Z',
    ...over,
  };
}

describe('reeltorJsonMapper', () => {
  it('is offered in every market', () => {
    expect(reeltorJsonMapper.markets).toEqual([]);
    expect(reeltorJsonMapper.format).toBe('json');
    expect(reeltorJsonMapper.contentType).toContain('application/json');
  });

  it('maps a complete listing and reports price in major units plus cents', () => {
    const result = reeltorJsonMapper.map(listing(), AGENT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.record).toMatchObject({
      id: '5b0f6f1e-0000-4000-8000-000000000001',
      url: 'https://example.com/es-AR/p/loft-caballito',
      operation: 'sale',
      propertyType: 'apartment',
      priceCents: 12000000,
      price: 120000,
      currency: 'USD',
      areaM2: 62,
      market: 'AR',
      photos: ['https://cdn.example/1.jpg'],
    });
  });

  it('rejects a listing with no public URL', () => {
    const result = reeltorJsonMapper.map(
      listing({ publicUrl: '', publicSlug: null }),
      AGENT,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.rejections.map((r) => r.code)).toContain('no_public_url');
  });

  it('rejects a listing with no photos', () => {
    const result = reeltorJsonMapper.map(listing({ photoUrls: [] }), AGENT);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.rejections).toEqual([
      { code: 'no_photos', field: 'photoUrls' },
    ]);
  });

  it('reports every missing requirement at once, not just the first', () => {
    const result = reeltorJsonMapper.map(
      listing({ photoUrls: [], publicUrl: '' }),
      AGENT,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.rejections.map((r) => r.code).sort()).toEqual([
      'no_photos',
      'no_public_url',
    ]);
  });

  it('renders a stable JSON envelope carrying the agent and generation time', () => {
    const record = reeltorJsonMapper.map(listing(), AGENT);
    expect(record.ok).toBe(true);
    if (!record.ok) return;
    const parsed = JSON.parse(reeltorJsonMapper.render([record.record], AGENT));
    expect(parsed.version).toBe(1);
    expect(parsed.agent).toMatchObject({ slug: 'ana-lopez', name: 'Ana Lopez' });
    expect(parsed.listings).toHaveLength(1);
    expect(typeof parsed.generatedAt).toBe('string');
  });
});
