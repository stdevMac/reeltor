import { describe, expect, it } from 'vitest';
import { bayutMapper } from '../../src/feeds/bayut';
import type { FeedAgent, FeedListing } from '../../src/feeds/types';

const AGENT: FeedAgent = {
  slug: 'omar-h',
  displayName: 'Omar H',
  email: 'omar@example.com',
  phoneE164: '+971500000000',
  market: 'UAE',
};

function listing(over: Partial<FeedListing> = {}): FeedListing {
  return {
    id: 'b0000000-0000-4000-8000-000000000001',
    publicSlug: 'marina-2br',
    publicUrl: 'https://example.com/en/p/marina-2br',
    title: '2BR in Dubai Marina',
    status: 'active',
    operationType: 'rent',
    propertyType: 'apartment',
    priceCents: 12000000,
    currency: 'AED',
    beds: 2,
    baths: 2,
    m2: 110,
    market: 'UAE',
    neighborhood: 'Dubai Marina',
    addressPublicPart: 'Marina Promenade',
    descriptionLong: 'Sea view, chiller free, two parking spaces included.',
    amenities: ['pool'],
    lat: 25.08,
    lng: 55.14,
    photoUrls: ['https://cdn.example/1.jpg', 'https://cdn.example/2.jpg'],
    updatedAt: '2026-07-24T10:00:00.000Z',
    ...over,
  };
}

describe('bayutMapper', () => {
  it('only serves the UAE market', () => {
    expect(bayutMapper.markets).toEqual(['UAE']);
    expect(bayutMapper.format).toBe('xml');
  });

  it('maps offering type from the operation type', () => {
    const rent = bayutMapper.map(listing({ operationType: 'rent' }), AGENT);
    const sale = bayutMapper.map(listing({ operationType: 'sale' }), AGENT);
    expect(rent.ok && rent.record.Offering_Type).toBe('RR');
    expect(sale.ok && sale.record.Offering_Type).toBe('RS');
  });

  it('publishes size in square feet because Bayut is a sqft market', () => {
    const result = bayutMapper.map(listing({ m2: 110 }), AGENT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // 110 m2 * 10.7639104 = 1184.03, rounded to 1184
    expect(result.record.Size).toBe(1184);
  });

  it('rejects a listing from another market with market_not_supported', () => {
    const result = bayutMapper.map(listing({ market: 'AR' }), AGENT);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.rejections.map((r) => r.code)).toContain('market_not_supported');
  });

  it('rejects on every missing portal requirement at once', () => {
    const result = bayutMapper.map(
      listing({
        priceCents: null,
        propertyType: null,
        operationType: null,
        m2: null,
        beds: null,
        descriptionLong: null,
        photoUrls: [],
      }),
      AGENT,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.rejections.map((r) => r.code).sort()).toEqual(
      [
        'missing_area',
        'missing_bedrooms',
        'missing_description',
        'missing_operation_type',
        'missing_property_type',
        'no_photos',
        'no_price',
      ].sort(),
    );
  });

  it('renders escaped XML with one Property per record and repeated Image tags', () => {
    const mapped = bayutMapper.map(
      listing({
        title: 'Loft & light',
        descriptionLong: 'A <great> place with a sea view and two parking spots',
      }),
      AGENT,
    );
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    const xml = bayutMapper.render([mapped.record], AGENT);
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<Title_EN>Loft &amp; light</Title_EN>');
    expect(xml).toContain('&lt;great&gt;');
    expect(xml).toContain(
      '<Images><Image>https://cdn.example/1.jpg</Image><Image>https://cdn.example/2.jpg</Image></Images>',
    );
    expect(xml.match(/<Property>/g)).toHaveLength(1);
  });
});
