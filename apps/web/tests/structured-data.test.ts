import { describe, expect, it } from 'vitest';
import {
  agentJsonLd,
  breadcrumbJsonLd,
  faqPageJsonLd,
  listingJsonLd,
  organizationJsonLd,
  propertyTypeToSchema,
  serializeJsonLd,
  softwareApplicationJsonLd,
  videoObjectJsonLd,
  websiteJsonLd,
  type AgentProfileForJsonLd,
  type ListingForJsonLd,
} from '../src/lib/structured-data';

const fixtureAgent: AgentProfileForJsonLd = {
  displayName: 'Sofía Álvarez',
  bio: 'Polanco-focused broker, eight years in luxury resales.',
  specialty: 'Luxury resales',
  city: 'Ciudad de México',
  avatarUrlAbsolute: 'https://example.com/assets/avatars/sofia.jpg',
};

const fixtureListing: ListingForJsonLd = {
  slug: 'masaryk-100',
  addressPublicPart: 'Av. Presidente Masaryk',
  neighborhood: 'Polanco',
  propertyType: 'apartment',
  descriptionLong: 'A three-bedroom apartment with park views.',
  priceCents: 145_000_000, // 1,450,000 in major units
  currency: 'usd',
  beds: 3,
  baths: 2,
  m2: 142,
  status: 'active',
};

describe('agentJsonLd', () => {
  it('matches the documented Person + RealEstateAgent shape', () => {
    const result = agentJsonLd(fixtureAgent, 'https://example.com/u/sofia');
    expect(result).toEqual({
      '@context': 'https://schema.org',
      '@type': ['Person', 'RealEstateAgent'],
      name: 'Sofía Álvarez',
      url: 'https://example.com/u/sofia',
      image: 'https://example.com/assets/avatars/sofia.jpg',
      description: 'Polanco-focused broker, eight years in luxury resales.',
      areaServed: 'Ciudad de México',
      jobTitle: 'Luxury resales',
      worksFor: { '@type': 'Organization', name: 'Realtor' },
    });
  });

  it('omits optional fields when the profile lacks them', () => {
    const minimal: AgentProfileForJsonLd = {
      displayName: 'Jane Roe',
      bio: null,
      specialty: null,
      city: null,
      avatarUrlAbsolute: null,
    };
    const result = agentJsonLd(minimal, 'https://example.com/u/jane');
    expect(result).toEqual({
      '@context': 'https://schema.org',
      '@type': ['Person', 'RealEstateAgent'],
      name: 'Jane Roe',
      url: 'https://example.com/u/jane',
      worksFor: { '@type': 'Organization', name: 'Realtor' },
    });
    expect(result).not.toHaveProperty('image');
    expect(result).not.toHaveProperty('description');
    expect(result).not.toHaveProperty('areaServed');
    expect(result).not.toHaveProperty('jobTitle');
  });
});

describe('listingJsonLd', () => {
  it('matches the documented Product + RealEstateListing shape', () => {
    const result = listingJsonLd(
      fixtureListing,
      fixtureAgent,
      [
        'https://example.com/p/1.jpg',
        'https://example.com/p/2.jpg',
      ],
      'https://example.com/u/sofia/listings/masaryk',
    );
    expect(result['@context']).toBe('https://schema.org');
    // L2 (UX-REVIEW-2026-05-23) — multi-typed so RealEstateListing-aware
    // parsers (real-estate verticals) and Product-aware parsers
    // (e-commerce, generic crawlers) both pick the block up.
    // Builder 8 (C-32): fixture uses propertyType='apartment' → adds 'Apartment' subtype.
    expect(result['@type']).toEqual(['Product', 'RealEstateListing', 'Apartment']);
    expect(result.additionalType).toBe('https://schema.org/RealEstateListing');
    expect(result.name).toBe('Av. Presidente Masaryk');
    expect(result.url).toBe('https://example.com/u/sofia/listings/masaryk');
    expect(result.description).toBe('A three-bedroom apartment with park views.');
    expect(result.image).toEqual([
      'https://example.com/p/1.jpg',
      'https://example.com/p/2.jpg',
    ]);
    expect(result.offers).toEqual({
      '@type': 'Offer',
      price: '1450000',
      priceCurrency: 'USD',
      availability: 'https://schema.org/InStock',
      url: 'https://example.com/u/sofia/listings/masaryk',
      seller: {
        '@type': 'RealEstateAgent',
        name: fixtureAgent.displayName,
        image: fixtureAgent.avatarUrlAbsolute,
      },
    });
    expect(result.floorSize).toEqual({
      '@type': 'QuantitativeValue',
      value: 142,
      unitCode: 'MTK',
    });
    expect(result.numberOfRooms).toBe(3);
    expect(result.numberOfBathroomsTotal).toBe(2);
    expect(result.address).toEqual({
      '@type': 'PostalAddress',
      streetAddress: 'Av. Presidente Masaryk',
      addressLocality: 'Polanco',
      addressRegion: 'Ciudad de México',
    });
    expect(result.brand).toEqual({ '@type': 'Person', name: 'Sofía Álvarez' });
  });

  it('maps listing status to schema.org availability vocab', () => {
    const sold = listingJsonLd(
      { ...fixtureListing, status: 'sold' },
      fixtureAgent,
      [],
      'https://example.com/u/sofia/listings/masaryk',
    );
    expect(sold.offers?.availability).toBe('https://schema.org/SoldOut');

    const pending = listingJsonLd(
      { ...fixtureListing, status: 'pending' },
      fixtureAgent,
      [],
      'https://example.com/u/sofia/listings/masaryk',
    );
    expect(pending.offers?.availability).toBe(
      'https://schema.org/LimitedAvailability',
    );
  });

  it('omits price, image, and per-field blocks when data missing', () => {
    const bare: ListingForJsonLd = {
      slug: 'some-listing',
      addressPublicPart: null,
      neighborhood: null,
      propertyType: null,
      descriptionLong: null,
      priceCents: null,
      currency: null,
      beds: null,
      baths: null,
      m2: null,
      status: 'draft',
    };
    const bareAgent: AgentProfileForJsonLd = {
      ...fixtureAgent,
      city: null,
    };
    const result = listingJsonLd(
      bare,
      bareAgent,
      [],
      'https://example.com/u/sofia/listings/masaryk',
    );
    expect(result.offers).toBeUndefined();
    expect(result.image).toBeUndefined();
    expect(result.floorSize).toBeUndefined();
    expect(result.numberOfRooms).toBeUndefined();
    expect(result.numberOfBathroomsTotal).toBeUndefined();
    expect(result.address).toBeUndefined();
    expect(result.description).toBeUndefined();
    // Falls back to a generic label — never the private addressFull or the slug.
    expect(result.name).toBe('Property');
  });
});

// ── Builder 1: VideoObject ────────────────────────────────────────────────────
describe('videoObjectJsonLd', () => {
  it('builds a VideoObject with required name/thumbnailUrl/uploadDate', () => {
    const r = videoObjectJsonLd({
      name: '3 amb en Palermo',
      description: 'Tour of a 3-room apartment in Palermo.',
      thumbnailUrl: 'https://example.com/cdn/p1.jpg',
      uploadDate: '2026-06-01T00:00:00.000Z',
      contentUrl: 'https://example.com/cdn/master.mp4',
      embedUrl: 'https://example.com/en/v/vid9',
    });
    expect(r).toEqual({
      '@context': 'https://schema.org',
      '@type': 'VideoObject',
      name: '3 amb en Palermo',
      description: 'Tour of a 3-room apartment in Palermo.',
      thumbnailUrl: ['https://example.com/cdn/p1.jpg'],
      uploadDate: '2026-06-01T00:00:00.000Z',
      contentUrl: 'https://example.com/cdn/master.mp4',
      embedUrl: 'https://example.com/en/v/vid9',
    });
  });

  it('omits contentUrl/embedUrl when absent', () => {
    const r = videoObjectJsonLd({
      name: 'x',
      description: 'y',
      thumbnailUrl: 'https://example.com/p.jpg',
      uploadDate: '2026-06-01T00:00:00.000Z',
    });
    expect(r).not.toHaveProperty('contentUrl');
    expect(r).not.toHaveProperty('embedUrl');
  });
});

// ── Builder 2 & 3: Organization + WebSite ────────────────────────────────────
describe('organizationJsonLd', () => {
  it('builds Organization with optional contactPoint and no hardcoded areaServed', () => {
    expect(
      organizationJsonLd('https://example.com', {
        supportEmail: 'support@example.com',
      }),
    ).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: 'Realtor',
      url: 'https://example.com',
      logo: 'https://example.com/icon-512.png',
      contactPoint: {
        '@type': 'ContactPoint',
        email: 'support@example.com',
        contactType: 'customer support',
      },
    });
    expect(organizationJsonLd('https://example.com')).not.toHaveProperty('contactPoint');
  });
});

describe('websiteJsonLd', () => {
  it('builds WebSite with inLanguage and no SearchAction', () => {
    const r = websiteJsonLd('https://example.com');
    expect(r).toEqual({
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: 'Realtor',
      url: 'https://example.com',
      inLanguage: ['es-AR', 'en', 'pt-BR'],
    });
    expect(r).not.toHaveProperty('potentialAction');
  });
});

// ── Builder 4: SoftwareApplication ───────────────────────────────────────────
describe('softwareApplicationJsonLd', () => {
  it('builds BusinessApplication with offers, no aggregateRating', () => {
    const r = softwareApplicationJsonLd('https://example.com');
    expect(r).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: 'Realtor',
      applicationCategory: 'BusinessApplication',
      operatingSystem: 'Web',
      url: 'https://example.com',
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
      },
    });
    expect(r).not.toHaveProperty('aggregateRating');
  });
});

// ── Builder 5: FAQPage ────────────────────────────────────────────────────────
describe('faqPageJsonLd', () => {
  it('builds Question/Answer mainEntity', () => {
    expect(faqPageJsonLd([{ q: 'Q1?', a: 'A1.' }])).toEqual({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: [
        {
          '@type': 'Question',
          name: 'Q1?',
          acceptedAnswer: { '@type': 'Answer', text: 'A1.' },
        },
      ],
    });
  });
});

// ── Builder 6: BreadcrumbList ─────────────────────────────────────────────────
describe('breadcrumbJsonLd', () => {
  it('builds positioned ListItems', () => {
    expect(
      breadcrumbJsonLd([
        { name: 'Jane', url: 'https://example.com/u/jane' },
        { name: '3 amb en Palermo', url: 'https://example.com/u/jane/listings/x' },
      ]),
    ).toEqual({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Jane', item: 'https://example.com/u/jane' },
        { '@type': 'ListItem', position: 2, name: '3 amb en Palermo', item: 'https://example.com/u/jane/listings/x' },
      ],
    });
  });
});

// ── Builder 7: agent telephone + sameAs ──────────────────────────────────────
describe('agentJsonLd — telephone + sameAs extension', () => {
  it('adds telephone + sameAs when present', () => {
    const r = agentJsonLd(
      {
        displayName: 'Jane',
        bio: null,
        specialty: null,
        city: null,
        avatarUrlAbsolute: null,
        telephone: '+541122223333',
        instagramHandle: 'jane.re',
        tiktokHandle: '@janehomes',
      },
      'https://example.com/u/jane',
    );
    expect(r.telephone).toBe('+541122223333');
    expect(r.sameAs).toEqual([
      'https://instagram.com/jane.re',
      'https://www.tiktok.com/@janehomes',
    ]);
  });

  it('omits sameAs when no social handles provided', () => {
    const r = agentJsonLd(
      { displayName: 'Jane', bio: null, specialty: null, city: null, avatarUrlAbsolute: null },
      'https://example.com/u/jane',
    );
    expect(r).not.toHaveProperty('sameAs');
    expect(r).not.toHaveProperty('telephone');
  });

  it('strips leading @ from instagramHandle', () => {
    const r = agentJsonLd(
      {
        displayName: 'Jane',
        bio: null,
        specialty: null,
        city: null,
        avatarUrlAbsolute: null,
        instagramHandle: '@jane.re',
      },
      'https://example.com/u/jane',
    );
    expect(r.sameAs).toEqual(['https://instagram.com/jane.re']);
  });
});

// ── Builder 8: propertyTypeToSchema + residence subtype in listingJsonLd ──────
describe('propertyTypeToSchema', () => {
  it('maps residential types to schema.org subtypes', () => {
    expect(propertyTypeToSchema('apartment')).toBe('Apartment');
    expect(propertyTypeToSchema('house')).toBe('House');
    expect(propertyTypeToSchema('ph')).toBe('Apartment');
  });

  it('maps non-residential types to Place', () => {
    expect(propertyTypeToSchema('office')).toBe('Place');
    expect(propertyTypeToSchema('commercial')).toBe('Place');
    expect(propertyTypeToSchema('warehouse')).toBe('Place');
    expect(propertyTypeToSchema('land')).toBe('Place');
  });

  it('returns null for unknown types', () => {
    expect(propertyTypeToSchema('unknown')).toBeNull();
    expect(propertyTypeToSchema('')).toBeNull();
  });
});

describe('listingJsonLd — residence subtype in @type', () => {
  it('includes Apartment subtype for apartment propertyType', () => {
    const r = listingJsonLd(
      { ...fixtureListing, propertyType: 'apartment' },
      fixtureAgent,
      [],
      'https://example.com/u/sofia/listings/masaryk',
    );
    expect(r['@type']).toEqual(['Product', 'RealEstateListing', 'Apartment']);
  });

  it('includes House subtype for house propertyType', () => {
    const r = listingJsonLd(
      { ...fixtureListing, propertyType: 'house' },
      fixtureAgent,
      [],
      'https://example.com/u/sofia/listings/masaryk',
    );
    expect(r['@type']).toEqual(['Product', 'RealEstateListing', 'House']);
  });

  it('includes Place for non-residential types', () => {
    const r = listingJsonLd(
      { ...fixtureListing, propertyType: 'office' },
      fixtureAgent,
      [],
      'https://example.com/u/sofia/listings/masaryk',
    );
    expect(r['@type']).toEqual(['Product', 'RealEstateListing', 'Place']);
  });

  it('uses 2-element @type when propertyType is null', () => {
    const r = listingJsonLd(
      { ...fixtureListing, propertyType: null },
      fixtureAgent,
      [],
      'https://example.com/u/sofia/listings/masaryk',
    );
    expect(r['@type']).toEqual(['Product', 'RealEstateListing']);
  });
});

// ── Step 3 (3.3): serializeJsonLd round-trip for every builder ───────────────
// For each builder, build a representative object, serialize it, parse it back,
// and assert deep equality. This guards against any builder emitting
// non-serializable values (undefined, circular refs, etc.).
describe('serializeJsonLd — round-trip for every builder (Step 3 — 3.3)', () => {
  it('videoObjectJsonLd round-trips through serializeJsonLd', () => {
    const obj = videoObjectJsonLd({
      name: '3 amb en Palermo',
      description: 'Tour of a 3-room apartment in Palermo.',
      thumbnailUrl: 'https://example.com/cdn/p1.jpg',
      uploadDate: '2026-06-01T00:00:00.000Z',
      contentUrl: 'https://example.com/cdn/master.mp4',
      embedUrl: 'https://example.com/en/v/vid9',
    });
    const serialized = serializeJsonLd(obj);
    expect(JSON.parse(serialized)).toEqual(JSON.parse(JSON.stringify(obj)));
  });

  it('organizationJsonLd round-trips through serializeJsonLd', () => {
    const obj = organizationJsonLd('https://example.com');
    const serialized = serializeJsonLd(obj);
    expect(JSON.parse(serialized)).toEqual(JSON.parse(JSON.stringify(obj)));
  });

  it('websiteJsonLd round-trips through serializeJsonLd', () => {
    const obj = websiteJsonLd('https://example.com');
    const serialized = serializeJsonLd(obj);
    expect(JSON.parse(serialized)).toEqual(JSON.parse(JSON.stringify(obj)));
  });

  it('softwareApplicationJsonLd round-trips through serializeJsonLd', () => {
    const obj = softwareApplicationJsonLd('https://example.com');
    const serialized = serializeJsonLd(obj);
    expect(JSON.parse(serialized)).toEqual(JSON.parse(JSON.stringify(obj)));
  });

  it('faqPageJsonLd round-trips through serializeJsonLd', () => {
    const obj = faqPageJsonLd([
      { q: 'How much does Realtor cost?', a: 'Plans start at $39/month.' },
      { q: 'What markets are supported?', a: 'AR, BR, UAE, and US.' },
    ]);
    const serialized = serializeJsonLd(obj);
    expect(JSON.parse(serialized)).toEqual(JSON.parse(JSON.stringify(obj)));
  });

  it('breadcrumbJsonLd round-trips through serializeJsonLd', () => {
    const obj = breadcrumbJsonLd([
      { name: 'Jane', url: 'https://example.com/u/jane' },
      { name: '3 amb en Palermo', url: 'https://example.com/u/jane/listings/x' },
    ]);
    const serialized = serializeJsonLd(obj);
    expect(JSON.parse(serialized)).toEqual(JSON.parse(JSON.stringify(obj)));
  });

  it('agentJsonLd round-trips through serializeJsonLd', () => {
    const obj = agentJsonLd(fixtureAgent, 'https://example.com/u/sofia');
    const serialized = serializeJsonLd(obj);
    expect(JSON.parse(serialized)).toEqual(JSON.parse(JSON.stringify(obj)));
  });

  it('listingJsonLd round-trips through serializeJsonLd', () => {
    const obj = listingJsonLd(
      fixtureListing,
      fixtureAgent,
      ['https://example.com/p/1.jpg'],
      'https://example.com/u/sofia/listings/masaryk',
    );
    const serialized = serializeJsonLd(obj);
    expect(JSON.parse(serialized)).toEqual(JSON.parse(JSON.stringify(obj)));
  });

  // XSS: "</script>" in a text field must NOT appear verbatim after serialization.
  it('faqPageJsonLd with </script> in text — serializeJsonLd neutralizes script-breakout', () => {
    const malicious = faqPageJsonLd([
      {
        q: 'Is this safe?</script><script>alert(1)</script>',
        a: 'Yes, using </script> injection is blocked.',
      },
    ]);
    const serialized = serializeJsonLd(malicious);
    // The raw "</script>" MUST NOT appear in the serialized output.
    expect(serialized).not.toContain('</script>');
    // "</" in any form must not appear.
    expect(serialized).not.toContain('</');
    // The round-tripped value must still equal the original strings.
    const round = JSON.parse(serialized);
    expect(round.mainEntity[0].name).toBe(
      'Is this safe?</script><script>alert(1)</script>',
    );
    expect(round.mainEntity[0].acceptedAnswer.text).toBe(
      'Yes, using </script> injection is blocked.',
    );
  });
});

describe('serializeJsonLd', () => {
  it('produces parseable JSON', () => {
    const obj = agentJsonLd(fixtureAgent, 'https://example.com/u/sofia');
    const serialised = serializeJsonLd(obj);
    expect(() => JSON.parse(serialised)).not.toThrow();
    const round = JSON.parse(serialised);
    expect(round.name).toBe('Sofía Álvarez');
  });

  it('escapes "</script>" to prevent breakout from a script element', () => {
    const hostile: AgentProfileForJsonLd = {
      displayName: 'Mallory </script><script>alert(1)</script>',
      bio: 'literal </script> closer in bio',
      specialty: null,
      city: null,
      avatarUrlAbsolute: null,
    };
    const serialised = serializeJsonLd(
      agentJsonLd(hostile, 'https://example.com/u/mallory'),
    );
    expect(serialised).not.toContain('</script>');
    expect(serialised).not.toContain('</');
    // Round-trips back to the original string when parsed as JSON.
    const round = JSON.parse(serialised);
    expect(round.name).toBe('Mallory </script><script>alert(1)</script>');
    expect(round.description).toBe('literal </script> closer in bio');
  });

  it('escapes embedded double-quotes correctly', () => {
    const tricky: AgentProfileForJsonLd = {
      displayName: 'Anne "The Closer" Quinn',
      bio: null,
      specialty: null,
      city: null,
      avatarUrlAbsolute: null,
    };
    const serialised = serializeJsonLd(
      agentJsonLd(tricky, 'https://example.com/u/anne'),
    );
    const round = JSON.parse(serialised);
    expect(round.name).toBe('Anne "The Closer" Quinn');
  });
});
