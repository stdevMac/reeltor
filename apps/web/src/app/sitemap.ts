import type { MetadataRoute } from 'next';
import { eq, sql } from 'drizzle-orm';
import {
  agentProfile,
  db,
  listingPhotos,
  listings,
  users,
  videos,
  type Listing,
} from '@reeltor/db';
import { defaultLocale, locales } from '@reeltor/i18n';
import { env } from '@/env';
import {
  DEMO_AGENT_SLUG,
  isPublicListingVisible,
  isPublishable,
} from '@reeltor/listings';
import { isIndexableAgentProfile } from '@/lib/profile-indexability';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import { publicCoverUrl } from '@/lib/public-cover';
import { HELP_SLUGS } from '@/content/help';

// MISS-7 — public sitemap.xml so Google, Bing and DuckDuckGo can index
// every agent profile + listing slug. Without it, the public surfaces
// (marketing pages, /u/<slug>, /u/<slug>/listings/<listingSlug>) all
// rely on us linking to them externally, which we don't.
//
// We emit one entry PER LOCALE for every public-facing page, and each entry
// carries the full localised-variant map via `alternates.languages` (Next's
// sitemap format, mirroring the reciprocal hreflang we set in each page's
// generateMetadata). Google's hreflang-in-sitemap contract requires every
// language version to appear as its own <url> listing all siblings including
// itself; emitting only the default-locale URL left en / pt-BR pages without
// a direct <loc> and let some crawlers treat them as orphans.
//
// Rendered at REQUEST time, never at build time. With ISR (`revalidate`) the
// route was prerendered inside the Docker build, where APP_URL falls back to
// http://localhost:3000 and the DB is unreachable — so prod served a
// localhost-only sitemap for 24h after every deploy. force-dynamic skips the
// build-time bake; the module-level cache below keeps the "regenerate at most
// once a day" property so crawler pings still don't hammer the DB.
export const dynamic = 'force-dynamic';

const CACHE_TTL_MS = 300_000; // 5 minutes so newly published/updated listings appear fast
let cache: { at: number; entries: MetadataRoute.Sitemap } | null = null;

/** Clear the in-process sitemap cache (e.g. after listing publish/archive). */
export function invalidateSitemapCache(): void {
  cache = null;
}

// `/demo` is the public buyer-facing showcase hub (indexable). The per-listing
// `/demo/<slug>` detail pages are intentionally NOT here — they are noindex and
// stay off the sitemap (only the hub is a crawlable entry point into the demo).
// `/help` and its articles are static content routes; they carry the same
// locale alternates as every other marketing page.
const STATIC_PATHS = [
  '',
  '/demo',
  '/help',
  '/terms',
  '/privacy',
] as const;
type ListingStatus = Listing['status'];

// `pathAfterLocale` follows the `/<locale>` segment (leading slash, no
// locale; '' for the home page). Returns the localised-variant map for one
// page so we emit a single entry per page with `alternates.languages`.
// Includes `x-default` pointing at the default-locale URL so crawlers can
// pick the canonical representative when no locale matches.
function languagesFor(base: string, pathAfterLocale: string): Record<string, string> {
  const langs: Record<string, string> = {};
  for (const locale of locales) langs[locale] = `${base}/${locale}${pathAfterLocale}`;
  langs['x-default'] = `${base}/${defaultLocale}${pathAfterLocale}`;
  return langs;
}

type PageEntryOptions = Pick<
  MetadataRoute.Sitemap[number],
  'changeFrequency' | 'priority' | 'lastModified' | 'images'
>;

// One page → one <url> per locale, default locale first, all sharing the same
// alternates map. Keeps the per-page sitemap shape in a single place.
function pageEntries(
  base: string,
  pathAfterLocale: string,
  opts: PageEntryOptions,
): MetadataRoute.Sitemap {
  const languages = languagesFor(base, pathAfterLocale);
  const ordered = [defaultLocale, ...locales.filter((l) => l !== defaultLocale)];
  return ordered.map((locale) => ({
    url: `${base}/${locale}${pathAfterLocale}`,
    ...opts,
    alternates: { languages },
  }));
}

// Pure, DB-free helper — receives pre-fetched rows and assembles the full
// sitemap. Exported so it can be unit-tested without a live DB.
export function buildSitemapEntries({
  base,
  agents,
  listingRows,
  videoRows,
  includeDemoHub = true,
}: {
  base: string;
  agents: {
    slug: string;
    updatedAt: Date;
    displayName: string | null;
    contactEnabled: boolean;
    publicListingCount: number;
  }[];
  listingRows: {
    id?: string;
    agentSlug: string;
    listingSlug: string;
    publicSlug: string | null;
    status: ListingStatus;
    isPublished: boolean;
    isSample: boolean;
    isDemo: boolean;
    updatedAt: Date;
    coverR2Key?: string | null;
  }[];
  videoRows: {
    slug: string | null;
    updatedAt: Date;
    // Linked listing's publish state. Null when the video has no linked
    // listing (listingId IS NULL) — nothing to gate on, so it ships.
    listingStatus: ListingStatus | null;
    listingIsPublished: boolean | null;
    listingIsSample: boolean | null;
    listingIsDemo: boolean | null;
  }[];
  includeDemoHub?: boolean;
}): MetadataRoute.Sitemap {
  const entries: MetadataRoute.Sitemap = [];

  // Static marketing pages — one entry per page per locale, each carrying
  // every localised variant in `alternates.languages`.
  // SEO-01a: static entries carry lastModified so crawlers see freshness.
  const staticLastMod = new Date();
  for (const path of STATIC_PATHS) {
    if (path === '/demo' && !includeDemoHub) continue;
    // Legal pages exist for trust/compliance; we don't want them
    // outranking real marketing pages in the sitemap signal.
    const isLegal = path === '/terms' || path === '/privacy';
    entries.push(
      ...pageEntries(base, path, {
        changeFrequency: isLegal ? 'yearly' : 'weekly',
        priority: path === '' ? 1 : isLegal ? 0.3 : 0.7,
        lastModified: staticLastMod,
      }),
    );
  }

  // Help articles. Content-owned, not DB-owned, so they need no query and
  // never disappear on a DB outage.
  for (const slug of HELP_SLUGS) {
    const helpPath = `/help/${slug}`;
    entries.push(
      ...pageEntries(base, helpPath, {
        changeFrequency: 'monthly',
        priority: 0.5,
        lastModified: staticLastMod,
      }),
    );
  }

  // Public agent profiles — only complete (contact + listings + display name)
  // profiles are indexable. Incomplete /u pages remain reachable but stay off
  // the sitemap via the shared isIndexableAgentProfile predicate.
  for (const a of agents) {
    if (
      !isIndexableAgentProfile({
        displayName: a.displayName,
        contactEnabled: a.contactEnabled,
        publicListingCount: a.publicListingCount,
      })
    ) {
      continue;
    }
    entries.push(
      ...pageEntries(base, `/u/${a.slug}`, {
        changeFrequency: 'weekly',
        priority: 0.8,
        lastModified: a.updatedAt,
      }),
    );
  }

  // Public listing detail pages — only listings with a publishable
  // status (active/pending/sold). Drafts and held listings stay off
  // the sitemap so we don't surface them externally.
  for (const row of listingRows) {
    // Mirror the public loader's filter exactly: getListingByPublicSlug
    // 404s on non-publishable AND on the onboarding sample (is_sample=true,
    // one seeded per agent). Without the sample guard here, every agent's
    // sample slug shipped in the sitemap as a crawlable 404 (soft-404 +
    // wasted crawl budget), since the detail page notFound()s it.
    if (!isPublicListingVisible(row)) continue;

    // Emit ONLY the single canonical URL per listing so Google doesn't split
    // crawl budget and ranking signals between /p/<publicSlug> and
    // /u/<agentSlug>/listings/<listingSlug>. /p/<publicSlug> is canonical when
    // present; /u/<agentSlug>/listings/<listingSlug> canonicalizes to it.
    const canonicalPath = row.publicSlug
      ? `/p/${row.publicSlug}`
      : `/u/${row.agentSlug}/listings/${row.listingSlug}`;
    const images =
      row.id && row.coverR2Key
        ? [`${base}${publicCoverUrl(row.id, row.coverR2Key, 960)}`]
        : undefined;
    entries.push(
      ...pageEntries(base, canonicalPath, {
        changeFrequency: 'weekly',
        priority: 0.7,
        lastModified: row.updatedAt,
        ...(images ? { images } : {}),
      }),
    );
  }

  // Public video pages: /v/<publicSlug>
  for (const v of videoRows) {
    if (!v.slug) continue;
    // Mirror the /v loader's gate (getPublicVideoBySlug + the public-videos
    // API both 404 a video without a publicly visible linked listing).
    if (
      v.listingStatus === null ||
      !isPublicListingVisible({
        status: v.listingStatus,
        isPublished: v.listingIsPublished === true,
        isSample: v.listingIsSample === true,
        isDemo: v.listingIsDemo === true,
      })
    ) {
      continue;
    }
    const vPath = `/v/${v.slug}`;
    entries.push(
      ...pageEntries(base, vPath, {
        changeFrequency: 'monthly',
        priority: 0.5,
        // L3: the /v query's `sql<Date>COALESCE(...)` can hand back node-postgres'
        // raw timestamp string ('2026-06-02 20:15:43.738+00') instead of a Date.
        // Next would serialise that verbatim — invalid vs the '...Z' ISO every
        // column-selected (Drizzle-coerced) Date produces. Coerce to a Date here
        // so a valid ISO-8601 <lastmod> always reaches the serializer.
        lastModified: new Date(v.updatedAt),
      }),
    );
  }

  return entries;
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.entries;
  const instance = await getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG);
  const base = (instance.appUrl || env.APP_URL).replace(/\/$/, '');

  // The dynamic (DB-backed) entries are best-effort: degrade to the
  // static-only sitemap on a transient DB outage rather than 500ing the
  // crawler. Outage results are NOT cached, so the next ping retries.
  let agents: {
    slug: string;
    updatedAt: Date;
    displayName: string | null;
    contactEnabled: boolean;
    publicListingCount: number;
  }[] = [];
  let listingRows: {
    id: string;
    agentSlug: string;
    listingSlug: string;
    publicSlug: string | null;
    status: ListingStatus;
    isPublished: boolean;
    isSample: boolean;
    isDemo: boolean;
    updatedAt: Date;
    coverR2Key: string | null;
  }[] = [];
  let videoRows: {
    slug: string | null;
    updatedAt: Date;
    listingStatus: ListingStatus | null;
    listingIsPublished: boolean | null;
    listingIsSample: boolean | null;
    listingIsDemo: boolean | null;
  }[] = [];
  let includeDemoHub = false;
  let dbOk = true;

  try {
    // Exclude isDemo agents: the demo account's public face is the framed
    // /demo hub (indexable, in STATIC_PATHS), not a bare /u/<slug> profile —
    // which renders an empty grid on /u anyway (demo listings are isDemo and
    // excluded there). Advertising it would ship a stray low-value indexable
    // URL. Keeps the demo account contained to the /demo route tree.
    const agentRows = await db
      .select({
        slug: agentProfile.slug,
        updatedAt: agentProfile.updatedAt,
        displayName: agentProfile.displayName,
      })
      .from(agentProfile)
      .innerJoin(users, eq(users.id, agentProfile.userId))
      .where(eq(users.isDemo, false));

    listingRows = await db
      .select({
        id: listings.id,
        agentSlug: agentProfile.slug,
        listingSlug: listings.slug,
        publicSlug: listings.publicSlug,
        status: listings.status,
        isPublished: listings.isPublished,
        isSample: listings.isSample,
        isDemo: listings.isDemo,
        updatedAt: listings.updatedAt,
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
      .innerJoin(agentProfile, eq(agentProfile.userId, listings.userId));
    includeDemoHub = listingRows.some(
      (row) =>
        row.agentSlug === DEMO_AGENT_SLUG &&
        row.isDemo === true &&
        isPublishable(row.status),
    );

    // Count publicly visible active listings per agent for the completeness gate.
    const listingCountByAgent = new Map<string, number>();
    for (const row of listingRows) {
      if (!isPublicListingVisible(row) || row.status !== 'active') continue;
      listingCountByAgent.set(
        row.agentSlug,
        (listingCountByAgent.get(row.agentSlug) ?? 0) + 1,
      );
    }
    // Built-in 2-way Web Chat is always active on published listings, so every
    // published agent is contactable even without WhatsApp connected.
    agents = agentRows.map((a) => ({
      slug: a.slug,
      updatedAt: a.updatedAt,
      displayName: a.displayName,
      contactEnabled: true,
      publicListingCount: listingCountByAgent.get(a.slug) ?? 0,
    }));

    // Left-join the linked listing so we can gate /v URLs the same way the
    // page loader does (drafts/held/sample 404). Left-join keeps videos with no
    // linked listing (listingId IS NULL → listingStatus null), which still ship.
    videoRows = await db
      .select({
        slug: videos.publicSlug,
        updatedAt: sql<Date>`COALESCE(${videos.completedAt}, ${videos.createdAt})`,
        listingStatus: listings.status,
        listingIsPublished: listings.isPublished,
        listingIsSample: listings.isSample,
        listingIsDemo: listings.isDemo,
      })
      .from(videos)
      .leftJoin(listings, eq(listings.id, videos.listingId))
      .where(eq(videos.status, 'ready'));
  } catch (err) {
    // Transient outage: ship static entries only.
    console.warn('[sitemap] DB unavailable, emitting static entries only:', err);
    agents = [];
    listingRows = [];
    videoRows = [];
    dbOk = false;
  }

  const entries = buildSitemapEntries({
    base,
    agents,
    listingRows,
    videoRows,
    includeDemoHub,
  });
  if (dbOk) cache = { at: Date.now(), entries };
  return entries;
}
