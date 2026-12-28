import { formatAreaUnit } from '@/lib/format-area';
import { and, asc, desc, eq, gt, inArray, or, sql } from 'drizzle-orm';
import {
  agentProfile,
  db,
  listingPhotos,
  listings,
  users,
} from '@reeltor/db';
import {
  getMarketProfile,
  isPublicListingVisible,
  projectPublic,
  publicListingTitle,
  resolveMarket,
  type MarketCode,
} from '@reeltor/listings';
import { amenityLabels, defaultLocale, locales } from '@reeltor/i18n';
import { amenityKey } from '@reeltor/i18n/amenities';
import { publicCoverUrl, publicPhotoUrl } from '@/lib/public-cover';

export interface PublicCatalogAgent {
  slug: string;
  displayName: string;
  bio: string | null;
  specialty: string | null;
  city: string | null;
  market: MarketCode | null;
  languages: string[];
  areasServed: string[];
  licenseNumber: string | null;
  businessHours: string | null;
  timezone: string | null;
  instagramHandle: string | null;
  tiktokHandle: string | null;
  activeListingCount: number;
  updatedAt: string;
  profileUrl: string;
}

export interface PublicCatalogListing {
  id: string;
  slug: string;
  publicSlug: string | null;
  title: string;
  status: string;
  operationType: string | null;
  propertyType: string | null;
  priceCents: number | null;
  price: number | null;
  currency: string;
  beds: number | null;
  baths: number | null;
  m2: number | null;
  m2Covered: number | null;
  areaUnit: 'm2' | 'sqft';
  parkingSpots: number | null;
  floor: string | null;
  age: string | null;
  orientation: string | null;
  disposition: string | null;
  neighborhood: string | null;
  addressPublicPart: string | null;
  city: string | null;
  market: MarketCode;
  lat: number | null;
  lng: number | null;
  amenities: string[];
  fees: { key: string; amountCents: number; currency: string; cadence: string }[];
  description: string | null;
  acceptsViewings: boolean;
  coverImageUrl: string | null;
  photoUrls: string[];
  canonicalUrl: string;
  bookingUrl: string | null;
  markdownUrl: string | null;
  agent: {
    slug: string;
    displayName: string;
    city: string | null;
    specialty: string | null;
    profileUrl: string;
  };
  publishedAt: string | null;
  updatedAt: string;
}

export interface PublicCatalogSearchFilters {
  query?: string;
  city?: string;
  neighborhood?: string;
  operationType?: string;
  propertyType?: string;
  agentSlug?: string;
  currency?: string;
  minPrice?: number;
  maxPrice?: number;
  minBeds?: number;
  minBaths?: number;
  minM2?: number;
  acceptsViewings?: boolean;
  limit?: number;
  offset?: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeOrigin(baseUrl: string): string {
  return baseUrl.replace(/\/$/, '');
}

export function canonicalListingPath(
  locale: string,
  agentSlug: string,
  listingSlug: string,
  publicSlug: string | null,
): string {
  return publicSlug
    ? `/${locale}/p/${publicSlug}`
    : `/${locale}/u/${agentSlug}/listings/${listingSlug}`;
}

export async function loadPublicAgents({
  baseUrl,
  locale = defaultLocale,
  limit = 100,
}: {
  baseUrl: string;
  locale?: string;
  limit?: number;
}): Promise<PublicCatalogAgent[]> {
  const origin = normalizeOrigin(baseUrl);
  const capped = Math.min(Math.max(1, limit), 200);

  const activeListingCount = sql<number>`(
    SELECT count(*)::int FROM ${listings}
    WHERE ${listings.userId} = ${agentProfile.userId}
      AND ${listings.isPublished} = true
      AND ${listings.status} = 'active'
      AND ${listings.isSample} = false
      AND ${listings.isDemo} = false
  )`;
  const rows = await db
    .select({
      slug: agentProfile.slug,
      displayName: agentProfile.displayName,
      bio: agentProfile.bio,
      specialty: agentProfile.specialty,
      city: agentProfile.city,
      market: agentProfile.market,
      languages: agentProfile.languages,
      areasServed: agentProfile.areasServed,
      licenseNumber: agentProfile.licenseNumber,
      businessHours: agentProfile.businessHours,
      timezone: agentProfile.timezone,
      instagramHandle: agentProfile.instagramHandle,
      tiktokHandle: agentProfile.tiktokHandle,
      updatedAt: agentProfile.updatedAt,
      activeListingCount,
    })
    .from(agentProfile)
    .innerJoin(users, eq(users.id, agentProfile.userId))
    .where(
      and(eq(users.isDemo, false), sql`trim(${agentProfile.displayName}) <> ''`),
    )
    .orderBy(desc(activeListingCount), asc(agentProfile.displayName))
    .limit(capped);

  return rows
    .sort(
      (a, b) =>
        b.activeListingCount - a.activeListingCount ||
        a.displayName.localeCompare(b.displayName),
    )
    .map((r) => ({
      slug: r.slug,
      displayName: r.displayName,
      bio: r.bio ?? null,
      specialty: r.specialty ?? null,
      city: r.city ?? null,
      market: r.market ?? null,
      languages: r.languages ?? [],
      areasServed: r.areasServed ?? [],
      licenseNumber: r.licenseNumber ?? null,
      businessHours: r.businessHours ?? null,
      timezone: r.timezone ?? null,
      instagramHandle: r.instagramHandle ?? null,
      tiktokHandle: r.tiktokHandle ?? null,
      activeListingCount: r.activeListingCount,
      updatedAt: r.updatedAt.toISOString(),
      profileUrl: `${origin}/${locale}/u/${r.slug}`,
    }));
}

/** Searching happens on the projected rows, so all are read, this many at a time. */
const CATALOG_BATCH = 1_000;

export async function loadPublicListings({
  baseUrl,
  locale: requestedLocale,
  filters = {},
  includePhotos = false,
  idOrSlug,
}: {
  baseUrl: string;
  /** Titles are English unless one is asked for; links need one either way. */
  locale?: string;
  filters?: PublicCatalogSearchFilters;
  includePhotos?: boolean;
  /** Only rows whose id, public slug or workspace slug is exactly this. */
  idOrSlug?: string;
}): Promise<{ items: PublicCatalogListing[]; total: number }> {
  const locale = requestedLocale ?? defaultLocale;
  const origin = normalizeOrigin(baseUrl);
  const limit = Math.min(Math.max(1, filters.limit ?? 50), 100);
  const offset = Math.max(0, filters.offset ?? 0);

  const loadBatch = (afterId: string | undefined) =>
    db
      .select({
        listing: listings,
        agentSlug: agentProfile.slug,
        agentDisplayName: agentProfile.displayName,
        agentCity: agentProfile.city,
        agentSpecialty: agentProfile.specialty,
        agentMarket: agentProfile.market,
        coverR2Key: sql<string | null>`(
          select coalesce(lp.touched_up_r2_key, lp.r2_key)
          from ${listingPhotos} as lp
          where lp.listing_id = ${sql.raw('"listings"."id"')}
            and lp.is_public = true
          order by lp.order_index asc
          limit 1
        )`,
      })
      .from(listings)
      .innerJoin(agentProfile, eq(agentProfile.userId, listings.userId))
      .innerJoin(users, eq(users.id, listings.userId))
      .where(
        and(
          eq(listings.isPublished, true),
          eq(listings.status, 'active'),
          eq(listings.isSample, false),
          eq(listings.isDemo, false),
          eq(users.isDemo, false),
          afterId ? gt(listings.id, afterId) : undefined,
          idOrSlug
            ? or(
                eq(listings.publicSlug, idOrSlug),
                eq(listings.slug, idOrSlug),
                UUID_RE.test(idOrSlug) ? eq(listings.id, idOrSlug) : undefined,
              )
            : undefined,
        ),
      )
      .orderBy(asc(listings.id))
      .limit(CATALOG_BATCH);

  const q = filters.query?.trim().toLowerCase() ?? '';
  const cityFilter = filters.city?.trim().toLowerCase() ?? '';
  const neighborhoodFilter = filters.neighborhood?.trim().toLowerCase() ?? '';
  const opFilter = filters.operationType?.trim().toLowerCase() ?? '';
  const typeFilter = filters.propertyType?.trim().toLowerCase() ?? '';
  const agentFilter = filters.agentSlug?.trim().toLowerCase() ?? '';
  const currencyFilter = filters.currency?.trim().toUpperCase() ?? '';

  const toMatches = (rows: Awaited<ReturnType<typeof loadBatch>>) =>
    rows
      .filter(({ listing }) => isPublicListingVisible(listing))
      .map((row) => {
        const pub = projectPublic(row.listing);
        const market = resolveMarket(pub.market, row.agentMarket);
        const areaUnit = getMarketProfile(market).areaUnit;
        const title = publicListingTitle(pub, requestedLocale);
        const price =
          pub.priceCents !== null ? Math.round(pub.priceCents) / 100 : null;
        const canonicalUrl = `${origin}${canonicalListingPath(
          locale,
          row.agentSlug,
          pub.slug,
          pub.publicSlug,
        )}`;
        const coverImageUrl = row.coverR2Key
          ? `${origin}${publicCoverUrl(pub.id, row.coverR2Key, 960)}`
          : null;

        const item = {
          id: pub.id,
          slug: pub.slug,
          publicSlug: pub.publicSlug,
          title,
          status: pub.status,
          operationType: pub.operationType ?? null,
          propertyType: pub.propertyType ?? null,
          priceCents: pub.priceCents,
          price,
          currency: pub.currency ?? getMarketProfile(market).defaultCurrency,
          beds: pub.beds,
          baths: pub.baths,
          // Unrounded: rounding before converting to ft² gives a size nobody typed.
          m2: pub.m2,
          m2Covered: pub.m2Covered,
          areaUnit,
          parkingSpots: pub.parkingSpots,
          floor: pub.floor,
          age: pub.age,
          orientation: pub.orientation,
          disposition: pub.disposition,
          neighborhood: pub.neighborhood,
          addressPublicPart: pub.addressPublicPart,
          city: row.agentCity ?? null,
          market,
          lat: pub.lat,
          lng: pub.lng,
          amenities: amenityLabels(pub.amenities, requestedLocale ?? 'en'),
          fees: pub.fees ?? [],
          description: pub.descriptionLong,
          acceptsViewings: pub.acceptsViewings,
          coverImageUrl,
          photoUrls: coverImageUrl ? [coverImageUrl] : [],
          canonicalUrl,
          bookingUrl:
            pub.acceptsViewings && pub.publicSlug
              ? `${origin}/${locale}/p/${pub.publicSlug}/book`
              : null,
          markdownUrl: pub.publicSlug
            ? `${origin}/api/public/listings/${encodeURIComponent(pub.publicSlug)}/markdown`
            : null,
          agent: {
            slug: row.agentSlug,
            displayName: row.agentDisplayName,
            city: row.agentCity ?? null,
            specialty: row.agentSpecialty ?? null,
            profileUrl: `${origin}/${locale}/u/${row.agentSlug}`,
          },
          publishedAt: row.listing.publishedAt?.toISOString() ?? null,
          updatedAt: row.listing.updatedAt.toISOString(),
        } satisfies PublicCatalogListing;
        return { item, storedAmenities: pub.amenities ?? [] };
      })
      .filter(({ item, storedAmenities }) => {
        if (agentFilter && item.agent.slug.toLowerCase() !== agentFilter) return false;
        if (opFilter && (item.operationType ?? '').toLowerCase() !== opFilter) return false;
        if (typeFilter && (item.propertyType ?? '').toLowerCase() !== typeFilter) return false;
        if (currencyFilter && item.currency.toUpperCase() !== currencyFilter) return false;
        if (cityFilter && !(item.city ?? '').toLowerCase().includes(cityFilter)) return false;
        if (
          neighborhoodFilter &&
          !(item.neighborhood ?? '').toLowerCase().includes(neighborhoodFilter)
        ) {
          return false;
        }
        if (
          typeof filters.minPrice === 'number' &&
          Number.isFinite(filters.minPrice) &&
          (item.price === null || item.price < filters.minPrice)
        ) {
          return false;
        }
        if (
          typeof filters.maxPrice === 'number' &&
          Number.isFinite(filters.maxPrice) &&
          (item.price === null || item.price > filters.maxPrice)
        ) {
          return false;
        }
        if (
          typeof filters.minBeds === 'number' &&
          Number.isFinite(filters.minBeds) &&
          (item.beds === null || item.beds < filters.minBeds)
        ) {
          return false;
        }
        if (
          typeof filters.minBaths === 'number' &&
          Number.isFinite(filters.minBaths) &&
          (item.baths === null || item.baths < filters.minBaths)
        ) {
          return false;
        }
        if (
          typeof filters.minM2 === 'number' &&
          Number.isFinite(filters.minM2) &&
          (item.m2 === null || item.m2 < filters.minM2)
        ) {
          return false;
        }
        if (filters.acceptsViewings === true && !item.acceptsViewings) return false;
        if (q) {
          const haystack = [
            item.title,
            item.neighborhood,
            item.city,
            item.addressPublicPart,
            item.propertyType,
            item.operationType,
            item.disposition,
            item.description,
            item.agent.displayName,
            // The stored words too: a listing says "Alberca", a buyer "pool".
            ...storedAmenities,
            ...locales.flatMap((l) => amenityLabels(storedAmenities, l)),
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          const askedAmenity = amenityKey(q);
          const hasAmenity =
            askedAmenity !== null &&
            storedAmenities.some((a) => amenityKey(a) === askedAmenity);
          if (!hasAmenity && !haystack.includes(q)) return false;
        }
        return true;
      })
      .map(({ item }) => item);

  const filtered: PublicCatalogListing[] = [];
  let afterId: string | undefined;
  for (;;) {
    const rows = await loadBatch(afterId);
    filtered.push(...toMatches(rows));
    if (rows.length < CATALOG_BATCH) break;
    afterId = rows.at(-1)!.listing.id;
  }
  filtered.sort(
    (a, b) =>
      b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
  );

  const page = filtered.slice(offset, offset + limit);

  if (includePhotos && page.length > 0) {
    const ids = page.map((item) => item.id);
    const photoRows = await db
      .select({
        id: listingPhotos.id,
        listingId: listingPhotos.listingId,
        r2Key: sql<string>`coalesce(${listingPhotos.touchedUpR2Key}, ${listingPhotos.r2Key})`,
        orderIndex: listingPhotos.orderIndex,
      })
      .from(listingPhotos)
      .where(
        and(
          inArray(listingPhotos.listingId, ids),
          eq(listingPhotos.isPublic, true),
        ),
      );
    photoRows.sort((a, b) => a.orderIndex - b.orderIndex);
    const byListing = new Map<string, string[]>();
    for (const p of photoRows) {
      const arr = byListing.get(p.listingId) ?? [];
      arr.push(`${origin}${publicPhotoUrl(p.listingId, p.id, p.r2Key, 1600)}`);
      byListing.set(p.listingId, arr);
    }
    for (const item of page) {
      const urls = byListing.get(item.id);
      if (urls && urls.length > 0) item.photoUrls = urls;
    }
  }

  return { items: page, total: filtered.length };
}

export async function loadPublicListingBySlug({
  slug,
  baseUrl,
  locale,
}: {
  slug: string;
  baseUrl: string;
  locale?: string;
}): Promise<PublicCatalogListing | null> {
  const { items } = await loadPublicListings({
    baseUrl,
    locale,
    filters: { limit: 100 },
    includePhotos: true,
    idOrSlug: slug,
  });
  // Workspace slugs repeat across agents; the unique identifiers win.
  return (
    items.find((l) => l.id === slug || l.publicSlug === slug) ?? items[0] ?? null
  );
}

/** Format a single public listing as clean, token-efficient Markdown for LLMs and AI agents. */
export function renderListingMarkdown(
  listing: PublicCatalogListing,
  brand: string,
): string {
  const priceLine =
    listing.price !== null
      ? `${listing.currency} ${listing.price.toLocaleString('en-US')}${listing.operationType === 'rent' ? '/month' : ''}`
      : 'Price on request';
  const areaLine =
    listing.m2 !== null
      ? listing.areaUnit === 'sqft'
        ? `${formatAreaUnit(listing.m2, 'sqft', 'en')} (${formatAreaUnit(listing.m2, 'm2', 'en')})`
        : formatAreaUnit(listing.m2, 'm2', 'en')
      : null;

  const facts: string[] = [
    `- **Status:** ${listing.status}`,
    ...(listing.operationType ? [`- **Operation:** ${listing.operationType}`] : []),
    ...(listing.propertyType ? [`- **Property Type:** ${listing.propertyType}`] : []),
    `- **Price:** ${priceLine}`,
    ...(listing.beds !== null ? [`- **Bedrooms:** ${listing.beds}`] : []),
    ...(listing.baths !== null ? [`- **Bathrooms:** ${listing.baths}`] : []),
    ...(areaLine ? [`- **Total Area:** ${areaLine}`] : []),
    ...(listing.parkingSpots ? [`- **Parking Spaces:** ${listing.parkingSpots}`] : []),
    ...(listing.neighborhood ? [`- **Neighborhood:** ${listing.neighborhood}`] : []),
    ...(listing.city ? [`- **City:** ${listing.city}`] : []),
    ...(listing.addressPublicPart ? [`- **Public Location:** ${listing.addressPublicPart}`] : []),
    ...(listing.lat !== null && listing.lng !== null
      ? [`- **Coordinates:** ${listing.lat}, ${listing.lng}`]
      : []),
    ...(listing.floor ? [`- **Floor:** ${listing.floor}`] : []),
    ...(listing.age ? [`- **Age:** ${listing.age}`] : []),
    ...(listing.orientation ? [`- **Orientation:** ${listing.orientation}`] : []),
    `- **Agent:** ${listing.agent.displayName} (${listing.agent.profileUrl})`,
    `- **Canonical URL:** ${listing.canonicalUrl}`,
    ...(listing.bookingUrl ? [`- **Book a Viewing:** ${listing.bookingUrl}`] : []),
  ];

  const sections: string[] = [
    '---',
    `title: ${JSON.stringify(listing.title)}`,
    `brand: ${JSON.stringify(brand)}`,
    `canonical_url: ${JSON.stringify(listing.canonicalUrl)}`,
    `status: ${JSON.stringify(listing.status)}`,
    ...(listing.operationType ? [`operation: ${JSON.stringify(listing.operationType)}`] : []),
    ...(listing.price !== null ? [`price: ${listing.price}`, `currency: ${JSON.stringify(listing.currency)}`] : []),
    `updated_at: ${JSON.stringify(listing.updatedAt)}`,
    '---',
    '',
    `# ${listing.title}`,
    '',
    '## Key Facts',
    ...facts,
  ];

  if (listing.fees.length > 0) {
    sections.push(
      '',
      '## Recurring Fees',
      ...listing.fees.map(
        (f) =>
          `- ${f.key}: ${f.currency} ${(f.amountCents / 100).toLocaleString('en-US')} (${f.cadence})`,
      ),
    );
  }

  if (listing.description) {
    sections.push('', '## Description', listing.description);
  }

  if (listing.amenities.length > 0) {
    sections.push(
      '',
      '## Amenities',
      ...listing.amenities.map((a) => `- ${a}`),
    );
  }

  if (listing.photoUrls.length > 0) {
    sections.push(
      '',
      '## Photos',
      ...listing.photoUrls.map((url, idx) => `- Photo ${idx + 1}: ${url}`),
    );
  }

  return `${sections.join('\n')}\n`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Build an RSS 2.0 XML feed of active published listings. */
export function buildRssFeed({
  baseUrl,
  brand,
  description,
  listings: items,
}: {
  baseUrl: string;
  brand: string;
  description: string;
  listings: PublicCatalogListing[];
}): string {
  const origin = normalizeOrigin(baseUrl);
  const feedUrl = `${origin}/feed.xml`;
  const lastBuild = items[0]?.updatedAt
    ? new Date(items[0].updatedAt).toUTCString()
    : new Date().toUTCString();

  const itemsXml = items
    .map((item) => {
      const priceTag =
        item.price !== null
          ? `${item.currency} ${item.price.toLocaleString('en-US')}`
          : null;
      const title = priceTag ? `${item.title} - ${priceTag}` : item.title;
      const summaryParts = [
        item.operationType ? item.operationType.toUpperCase() : null,
        item.beds !== null ? `${item.beds} bed` : null,
        item.baths !== null ? `${item.baths} bath` : null,
        item.m2 !== null ? formatAreaUnit(item.m2, item.areaUnit, 'en') : null,
        item.neighborhood,
        item.city,
        item.description,
      ].filter(Boolean);
      const summary = summaryParts.join(' · ');
      const pubDate = new Date(item.publishedAt ?? item.updatedAt).toUTCString();
      const enclosure = item.coverImageUrl
        ? `\n      <enclosure url="${escapeXml(item.coverImageUrl)}" type="image/webp" length="0" />`
        : '';
      return `    <item>
      <title>${escapeXml(title)}</title>
      <link>${escapeXml(item.canonicalUrl)}</link>
      <guid isPermaLink="true">${escapeXml(item.canonicalUrl)}</guid>
      <pubDate>${escapeXml(pubDate)}</pubDate>
      <description>${escapeXml(summary)}</description>${enclosure}
    </item>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(brand)}</title>
    <link>${escapeXml(origin)}</link>
    <description>${escapeXml(description)}</description>
    <atom:link href="${escapeXml(feedUrl)}" rel="self" type="application/rss+xml" />
    <lastBuildDate>${escapeXml(lastBuild)}</lastBuildDate>
${itemsXml}
  </channel>
</rss>
`;
}

/** Build a JSON Feed 1.1 document of active published listings. */
export function buildJsonFeed({
  baseUrl,
  brand,
  description,
  listings: items,
}: {
  baseUrl: string;
  brand: string;
  description: string;
  listings: PublicCatalogListing[];
}): Record<string, unknown> {
  const origin = normalizeOrigin(baseUrl);
  return {
    version: 'https://jsonfeed.org/version/1.1',
    title: brand,
    home_page_url: origin,
    feed_url: `${origin}/feed.json`,
    description,
    items: items.map((item) => {
      const priceTag =
        item.price !== null
          ? `${item.currency} ${item.price.toLocaleString('en-US')}`
          : null;
      return {
        id: item.canonicalUrl,
        url: item.canonicalUrl,
        title: priceTag ? `${item.title} · ${priceTag}` : item.title,
        content_text:
          item.description ??
          [
            item.propertyType,
            item.neighborhood,
            item.city,
            priceTag,
          ]
            .filter(Boolean)
            .join(' · '),
        ...(item.coverImageUrl ? { image: item.coverImageUrl } : {}),
        date_published: item.publishedAt ?? item.updatedAt,
        date_modified: item.updatedAt,
        authors: [
          {
            name: item.agent.displayName,
            url: item.agent.profileUrl,
          },
        ],
        tags: [
          item.operationType,
          item.propertyType,
          item.neighborhood,
          item.city,
        ].filter((t): t is string => Boolean(t)),
      };
    }),
  };
}
