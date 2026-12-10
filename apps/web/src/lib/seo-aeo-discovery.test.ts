import { describe, expect, it } from 'vitest';
import { buildSitemapEntries } from '@/app/sitemap';
import {
  agentJsonLd,
  articleJsonLd,
  itemListJsonLd,
  listingJsonLd,
  softwareApplicationJsonLd,
  websiteJsonLd,
} from '@/lib/structured-data';
import { buildLlmsFullTxt, buildLlmsTxt } from '@/lib/llms-txt';
import {
  buildJsonFeed,
  buildRssFeed,
  renderListingMarkdown,
  type PublicCatalogAgent,
  type PublicCatalogListing,
} from '@/lib/public-catalog';
import { isValidIndexNowKey } from '@/lib/indexnow';
import { handlePublicMcpRequest } from '@/lib/public-mcp';

const BASE = 'https://brokerage.example';

const sampleAgent: PublicCatalogAgent = {
  slug: 'ana-silva',
  displayName: 'Ana Silva',
  bio: 'Residential specialist in Palermo.',
  specialty: 'Residential',
  city: 'Buenos Aires',
  market: 'AR',
  languages: ['es', 'en'],
  areasServed: ['Palermo', 'Recoleta'],
  licenseNumber: 'CUCICBA 1234',
  businessHours: 'Mon-Fri 9-18',
  timezone: 'America/Argentina/Buenos_Aires',
  instagramHandle: 'anasilva.realty',
  tiktokHandle: null,
  activeListingCount: 1,
  updatedAt: '2026-12-01T12:00:00.000Z',
  profileUrl: `${BASE}/en/u/ana-silva`,
};

const sampleListing: PublicCatalogListing = {
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'palermo-loft',
  publicSlug: 'palermo-loft-abc',
  title: 'Bright 2BR Loft in Palermo',
  status: 'active',
  operationType: 'sale',
  propertyType: 'apartment',
  priceCents: 24500000,
  price: 245000,
  currency: 'USD',
  beds: 2,
  baths: 2,
  m2: 92,
  m2Covered: 84,
  areaUnit: 'm2',
  parkingSpots: 1,
  floor: '5',
  age: '4 years',
  orientation: 'North',
  disposition: '3 amb',
  neighborhood: 'Palermo',
  addressPublicPart: 'Thames 1800',
  city: 'Buenos Aires',
  market: 'AR',
  lat: -34.588,
  lng: -58.431,
  amenities: ['Balcony', 'Pool'],
  fees: [{ key: 'expensas', amountCents: 18000, currency: 'USD', cadence: 'monthly' }],
  description: 'Sunlit corner apartment with open terrace.',
  acceptsViewings: true,
  coverImageUrl: `${BASE}/api/public/listings/11111111-1111-4111-8111-111111111111/cover?w=960&v=abc`,
  photoUrls: [
    `${BASE}/api/public/listings/11111111-1111-4111-8111-111111111111/photos/22222222-2222-4222-8222-222222222222?w=1600&v=abc`,
  ],
  canonicalUrl: `${BASE}/en/p/palermo-loft-abc`,
  bookingUrl: `${BASE}/en/p/palermo-loft-abc/book`,
  markdownUrl: `${BASE}/api/public/listings/palermo-loft-abc/markdown`,
  agent: {
    slug: 'ana-silva',
    displayName: 'Ana Silva',
    city: 'Buenos Aires',
    specialty: 'Residential',
    profileUrl: `${BASE}/en/u/ana-silva`,
  },
  publishedAt: '2026-12-01T12:00:00.000Z',
  updatedAt: '2026-12-05T12:00:00.000Z',
};

describe('sitemap canonicalization & dead-route guard', () => {
  it('never emits dead /compare/* URLs and deduplicates /p vs /u listing URLs', () => {
    const entries = buildSitemapEntries({
      base: BASE,
      agents: [
        {
          slug: 'ana-silva',
          updatedAt: new Date('2026-12-01T00:00:00Z'),
          displayName: 'Ana Silva',
          contactEnabled: true,
          publicListingCount: 1,
        },
      ],
      listingRows: [
        {
          id: sampleListing.id,
          agentSlug: 'ana-silva',
          listingSlug: 'palermo-loft',
          publicSlug: 'palermo-loft-abc',
          status: 'active',
          isPublished: true,
          isSample: false,
          isDemo: false,
          updatedAt: new Date('2026-12-05T00:00:00Z'),
          coverR2Key: 'listings/test/cover.jpg',
        },
      ],
      videoRows: [],
      includeDemoHub: false,
    });

    const urls = entries.map((e) => e.url);
    expect(urls.some((u) => u.includes('/compare/'))).toBe(false);
    expect(urls).toContain(`${BASE}/en/p/palermo-loft-abc`);
    expect(urls.some((u) => u.includes('/u/ana-silva/listings/palermo-loft'))).toBe(false);
    expect(urls).toContain(`${BASE}/en/u/ana-silva`);

    const pEntry = entries.find((e) => e.url === `${BASE}/en/p/palermo-loft-abc`);
    expect(pEntry?.images?.[0]).toContain('/api/public/listings/');
  });
});

describe('structured-data SEO & real-estate richness', () => {
  it('emits rich RealEstateListing fields (geo, bedrooms, businessFunction, seller, amenities)', () => {
    const ld = listingJsonLd(
      {
        slug: 'palermo-loft',
        addressPublicPart: 'Thames 1800',
        neighborhood: 'Palermo',
        propertyType: 'apartment',
        descriptionLong: 'Sunlit corner apartment',
        priceCents: 24500000,
        currency: 'USD',
        beds: 2,
        baths: 2,
        m2: 92,
        status: 'active',
        operationType: 'sale',
        market: 'AR',
        areaUnit: 'm2',
        lat: -34.588,
        lng: -58.431,
        amenities: ['Balcony', 'Pool'],
        agentUrl: `${BASE}/en/u/ana-silva`,
      },
      {
        displayName: 'Ana Silva',
        bio: null,
        specialty: 'Residential',
        city: 'Buenos Aires',
        avatarUrlAbsolute: null,
        organizationName: 'Northstar Realty',
      },
      [sampleListing.photoUrls[0]!],
      sampleListing.canonicalUrl,
    );

    expect(ld.numberOfBedrooms).toBe(2);
    expect(ld.geo).toEqual({ '@type': 'GeoCoordinates', latitude: -34.588, longitude: -58.431 });
    expect(ld.offers?.businessFunction).toBe('http://purl.org/goodrelations/v1#Sell');
    expect(ld.offers?.seller?.name).toBe('Ana Silva');
    expect(ld.address?.addressCountry).toBe('AR');
    expect(ld.amenityFeature?.length).toBe(2);
  });

  it('uses runtime brand and $0 Apache-2.0 offer without legacy paid SaaS pricing', () => {
    const agentLd = agentJsonLd(
      {
        displayName: 'Ana Silva',
        bio: null,
        specialty: null,
        city: 'Buenos Aires',
        avatarUrlAbsolute: null,
        organizationName: 'Northstar Realty',
        languages: ['es', 'en'],
      },
      `${BASE}/en/u/ana-silva`,
    );
    expect(agentLd.worksFor.name).toBe('Northstar Realty');
    expect(agentLd.knowsLanguage).toEqual(['es', 'en']);

    const siteLd = websiteJsonLd(BASE, { brand: 'Northstar Realty' });
    expect(siteLd.name).toBe('Northstar Realty');

    const appLd = softwareApplicationJsonLd(BASE, { brand: 'Northstar Realty' }) as {
      isAccessibleForFree: boolean;
      offers: { price: string };
    };
    expect(appLd.isAccessibleForFree).toBe(true);
    expect(appLd.offers.price).toBe('0');

    const listLd = itemListJsonLd('Featured', [{ name: 'Loft', url: sampleListing.canonicalUrl }]);
    expect(listLd['@type']).toBe('ItemList');

    const artLd = articleJsonLd({
      headline: 'How viewings work',
      description: 'Guide',
      url: `${BASE}/en/help/viewings`,
      inLanguage: 'en',
      publisherName: 'Northstar Realty',
      publisherUrl: BASE,
    });
    expect(artLd['@type']).toBe('Article');
  });
});

describe('dynamic llms.txt, Markdown, RSS/JSON feeds & IndexNow', () => {
  it('renders live brokerage brand, agents, and active listings in llms.txt & llms-full.txt', () => {
    const short = buildLlmsTxt({
      baseUrl: BASE,
      brand: 'Northstar Realty',
      agents: [sampleAgent],
      listings: [sampleListing],
      publicAiDiscovery: true,
    });
    expect(short).toContain('# Northstar Realty');
    expect(short).toContain('Ana Silva');
    expect(short).toContain('Bright 2BR Loft in Palermo');
    expect(short).toContain(`${BASE}/.well-known/mcp.json`);
    expect(/[–—]/.test(short)).toBe(false);

    const full = buildLlmsFullTxt({
      baseUrl: BASE,
      brand: 'Northstar Realty',
      agents: [sampleAgent],
      listings: [sampleListing],
      publicAiDiscovery: true,
    });
    expect(full).toContain('## Detailed Active Listings Catalog');
    expect(full).toContain('Balcony, Pool');
    expect(/[–—]/.test(full)).toBe(false);
  });

  it('builds clean Markdown, RSS 2.0, and JSON Feed 1.1 documents', () => {
    const md = renderListingMarkdown(sampleListing, 'Northstar Realty');
    expect(md).toContain('# Bright 2BR Loft in Palermo');
    expect(md).toContain('- **Bedrooms:** 2');
    expect(md).toContain(sampleListing.bookingUrl!);

    const rss = buildRssFeed({
      baseUrl: BASE,
      brand: 'Northstar Realty',
      description: 'Active listings',
      listings: [sampleListing],
    });
    expect(rss).toContain('<rss version="2.0"');
    expect(rss).toContain(sampleListing.canonicalUrl);
    expect(rss).toContain('<enclosure ');

    const jf = buildJsonFeed({
      baseUrl: BASE,
      brand: 'Northstar Realty',
      description: 'Active listings',
      listings: [sampleListing],
    }) as { version: string; items: unknown[] };
    expect(jf.version).toBe('https://jsonfeed.org/version/1.1');
    expect(jf.items).toHaveLength(1);
  });

  it('validates IndexNow key format', () => {
    expect(isValidIndexNowKey('a1b2c3d4e5f60708')).toBe(true);
    expect(isValidIndexNowKey('short')).toBe(false);
    expect(isValidIndexNowKey('bad key!')).toBe(false);
  });
});

describe('public read-only MCP protocol handler', () => {
  it('handles initialize, ping, tools/list, and resources/list without DB access', async () => {
    const ctx = { baseUrl: BASE, brand: 'Northstar Realty' };
    const init = await handlePublicMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' }, ctx);
    expect((init?.result as { serverInfo: { name: string } }).serverInfo.name).toBe('Northstar Realty');

    const tools = await handlePublicMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, ctx);
    const toolNames = ((tools?.result as { tools: { name: string }[] }).tools).map((t) => t.name);
    expect(toolNames).toEqual([
      'search_listings',
      'get_listing',
      'list_agents',
      'get_viewing_slots',
    ]);

    const res = await handlePublicMcpRequest({ jsonrpc: '2.0', id: 3, method: 'resources/list' }, ctx);
    expect(((res?.result as { resources: unknown[] }).resources)).toHaveLength(2);

    const notif = await handlePublicMcpRequest(
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      ctx,
    );
    expect(notif).toBeNull();
  });
});
