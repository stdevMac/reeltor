import { describe, expect, it } from 'vitest';
import { propertyfinderMapper } from '../../src/feeds/propertyfinder';
import { PortalFeedRegistry } from '../../src/feeds/registry';
import type { FeedAgent, FeedListing } from '../../src/feeds/types';

const AGENT: FeedAgent = {
  slug: 'omar-h',
  displayName: 'Omar H',
  email: 'omar@example.com',
  phoneE164: '+971500000000',
  market: 'UAE',
};

const LISTING: FeedListing = {
  id: 'c0000000-0000-4000-8000-000000000001',
  publicSlug: 'jbr-1br',
  publicUrl: 'https://example.com/en/p/jbr-1br',
  title: '1BR in JBR',
  status: 'active',
  operationType: 'sale',
  propertyType: 'apartment',
  priceCents: 180000000,
  currency: 'AED',
  beds: 1,
  baths: 1,
  m2: 78,
  market: 'UAE',
  neighborhood: 'Jumeirah Beach Residence',
  addressPublicPart: 'Sadaf 5',
  descriptionLong: 'Full sea view, upgraded kitchen, walk to the beach.',
  amenities: [],
  lat: 25.07,
  lng: 55.13,
  photoUrls: ['https://cdn.example/1.jpg'],
  updatedAt: '2026-07-24T10:00:00.000Z',
};

describe('propertyfinderMapper', () => {
  it('is registered and resolvable by id', () => {
    expect(PortalFeedRegistry.resolve('propertyfinder')?.label).toBe(
      'Property Finder',
    );
  });

  it('is offered for the UAE market alongside Bayut', () => {
    expect(PortalFeedRegistry.forMarket('UAE').map((m) => m.id)).toEqual(
      expect.arrayContaining(['bayut', 'propertyfinder']),
    );
  });

  it('emits its own element vocabulary, not Bayut element names', () => {
    const mapped = propertyfinderMapper.map(LISTING, AGENT);
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    const xml = propertyfinderMapper.render([mapped.record], AGENT);
    expect(xml).toContain('<reference_number>');
    expect(xml).toContain('<offering_type>sale</offering_type>');
    expect(xml).toContain('<size>78</size>');
    expect(xml).not.toContain('<Reference_Number>');
  });

  it('rejects a listing missing a price with no_price', () => {
    const mapped = propertyfinderMapper.map(
      { ...LISTING, priceCents: null },
      AGENT,
    );
    expect(mapped.ok).toBe(false);
    if (mapped.ok) return;
    expect(mapped.rejections.map((r) => r.code)).toContain('no_price');
  });
});
