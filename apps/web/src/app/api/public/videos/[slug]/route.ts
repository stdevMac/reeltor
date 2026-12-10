import { NextResponse } from 'next/server';
import { and, eq, sql } from 'drizzle-orm';
import { db, videos, users, agentProfile, videoEvents, listings, whatsappSessions, resolveBrandName } from '@reeltor/db';
import { publicDownload } from '@reeltor/storage-notify/r2';
import type { ListingMeta } from '@reeltor/media/types';
import {
  getMarketProfile,
  isFieldPublic,
  isPublicListingVisible,
  projectPublic,
  publicListingTitle,
  resolveMarket,
  workJidToE164,
  type MarketCode,
} from '@reeltor/listings';
import { checkRateLimit, clientIpFromHeaders } from '@/lib/rate-limit';

export const runtime = 'nodejs';

// M-4: this is the heaviest anonymous read (6 table lookups, up to 2 R2
// presigns, a view-count scan, and the agent's real phone). Per-IP + per-slug
// ceilings blunt scrapers. Keys use the `video-events:` prefix so they
// inherit the existing fail-closed family for public video surfaces
// (isFailClosedRateLimitKey) without touching rate-limit.ts.
const RL_IP_LIMIT = 60;
const RL_SLUG_LIMIT = 120;
const RL_WINDOW_S = 60;

export async function GET(
  req: Request,
  ctx: { params: Promise<{ slug: string }> },
) {
  const { slug } = await ctx.params;

  const ip = clientIpFromHeaders(new Headers(req.headers));
  const ipRl = await checkRateLimit(
    `video-events:get:ip:${ip}`,
    RL_IP_LIMIT,
    RL_WINDOW_S,
  );
  if (!ipRl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAfter: ipRl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(ipRl.retryAfter) } },
    );
  }
  const slugRl = await checkRateLimit(
    `video-events:get:slug:${slug}`,
    RL_SLUG_LIMIT,
    RL_WINDOW_S,
  );
  if (!slugRl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAfter: slugRl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(slugRl.retryAfter) } },
    );
  }

  // Column allowlist: never load hold-settlement secrets, upload paths, or
  // retry tokens into this anonymous handler. listingMeta stays because the
  // JSON bag still gates the legacy free-form price string. The listing row
  // below stays a full select so projectPublic / isPublicListingVisible see
  // the same fields as /p.
  const [video] = await db
    .select({
      id: videos.id,
      userId: videos.userId,
      listingId: videos.listingId,
      status: videos.status,
      outputMasterR2Key: videos.outputMasterR2Key,
      outputStreamableUrl: videos.outputStreamableUrl,
      listingMeta: videos.listingMeta,
    })
    .from(videos)
    .where(eq(videos.publicSlug, slug));

  if (!video || video.status !== 'ready') {
    return NextResponse.json({ error: 'not found' }, { status: 404 });
  }

  const [owner] = await db
    .select({ brandName: users.brandName })
    .from(users)
    .where(eq(users.id, video.userId));

  const [profile] = await db
    .select({
      displayName: agentProfile.displayName,
      slug: agentProfile.slug,
      market: agentProfile.market,
      avatarR2Key: agentProfile.avatarR2Key,
      palette: agentProfile.palette,
    })
    .from(agentProfile)
    .where(eq(agentProfile.userId, video.userId));

  const [waRow] = await db
    .select({ workJid: whatsappSessions.workJid })
    .from(whatsappSessions)
    .where(eq(whatsappSessions.userId, video.userId));

  // The creator's brand: team members inherit the COMPANY brand; solo users /
  // un-branded orgs resolve to their personal brandName (today's value).
  const brandName = (await resolveBrandName(video.userId)) ?? null;

  // Fetch the FULL associated listing row so the same per-field visibility
  // projection that guards /p (projectPublic) also guards this twin surface —
  // the previous fixed-column select read beds/baths/sqm straight from the
  // frozen listingMeta JSON, bypassing the agent's visibility settings (M1).
  const listing =
    video.listingId
      ? (
          await db
            .select()
            .from(listings)
            .where(eq(listings.id, video.listingId))
            .limit(1)
        )[0] ?? null
      : null;

  // Match GET /v/[slug]: unpublished, sample, demo, or non-publishable
  // statuses must not serve a public video payload (or OG card).
  if (!listing || !isPublicListingVisible(listing)) {
    return NextResponse.json({ error: 'not found' }, { status: 404 });
  }

  // Run the live listing through the public projection so visibility-gated
  // fields (beds/baths/m2/price/currency) are nulled exactly as on /p. Market
  // is a rendering hint and always projects.
  const projected = listing ? projectPublic(listing) : null;
  // M1: gate the legacy free-form listingMeta.price string on the same
  // visibility as priceCents (projectPublic only nulls the structured field).
  const priceIsPublic = listing
    ? isFieldPublic('priceCents', listing.fieldVisibility)
    : false;

  const playableKey = video.outputMasterR2Key;
  const streamableUrl = video.outputStreamableUrl;

  // Presign video URL (1 hour)
  let videoUrl: string | null = null;
  if (streamableUrl) {
    videoUrl = streamableUrl;
  } else if (playableKey) {
    try {
      videoUrl = await publicDownload(playableKey, 3600);
    } catch (err) {
      console.error('[public-video] master presign failed', {
        videoId: video.id,
        key: playableKey,
        err,
      });
    }
  }

  // Area unit follows the listing's market (falling back to the agent's
  // workspace market), NOT the viewer's locale — a Dubai listing stays in ft²
  // and a Buenos Aires one in m² no matter which /<locale>/v URL is opened.
  const areaUnit = getMarketProfile(
    resolveMarket(
      (listing?.market ?? null) as MarketCode | null,
      (profile?.market ?? null) as MarketCode | null,
    ),
  ).areaUnit;

  // View count
  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(videoEvents)
    .where(and(eq(videoEvents.videoId, video.id), eq(videoEvents.event, 'page_view')));
  const viewCount = countRow?.count ?? 0;

  const meta = video.listingMeta as unknown as ListingMeta | null;

  // Avatar presigned URL
  let avatarUrl: string | null = null;
  if (profile?.avatarR2Key) {
    try {
      avatarUrl = await publicDownload(profile.avatarR2Key, 3600);
    } catch (err) {
      console.error('[public-video] avatar presign failed', {
        videoId: video.id,
        key: profile.avatarR2Key,
        err,
      });
    }
  }

  return NextResponse.json({
    videoUrl,
    listing: {
      // H2 (render-side): derive a public-safe title from the LIVE listing so
      // older video rows that froze the private full address into listingMeta
      // stop re-exposing it.
      //
      // L31: when the listing is gone (deleted → listingId null) we CANNOT
      // re-derive a safe title and we cannot trust the frozen
      // listingMeta.address — legacy rows (pre-H2 write fix) may have frozen the
      // RAW private full address there. Emit an empty string so the /v page +
      // OG card substitute their own localized generic label ("Video tour")
      // instead of risking a private street address on a public surface.
      //
      // M1: build the title from the PROJECTED listing — projectPublic() nulls
      // addressPublicPart/neighborhood/propertyType when the agent marks them
      // private, so feeding raw row values here would leak them in the /v <h1>
      // and OG card (the same twin-surface leak M1 closes for beds/baths/sqm).
      // A fully-private title falls back to the generic localized label.
      address: projected
        ? publicListingTitle({
            addressPublicPart: projected.addressPublicPart,
            neighborhood: projected.neighborhood,
            propertyType: projected.propertyType,
            slug: projected.slug,
          })
        : '',
      // Legacy free-form price string — kept for back-compat, gated on price
      // visibility so a "price on request" listing doesn't leak it.
      price: priceIsPublic ? (meta?.price ?? '') : '',
      // Visibility-gated: sourced from the projection (null when the agent
      // marked the field private) — NOT from the frozen listingMeta snapshot.
      beds: projected?.beds ?? null,
      baths: projected?.baths ?? null,
      sqm: projected?.m2 ?? null,
      // Structured price fields gated through the projection exactly like /p
      // (null when the agent marked price/currency private).
      priceCents: projected?.priceCents ?? null,
      currency: projected?.currency ?? null,
      // Visibility-gated via the projection — clients gate price-per-area on
      // === 'sale' (parity with /p) so rentals don't show a rent ÷ area stat.
      operationType: projected?.operationType ?? null,
      publicSlug: listing?.publicSlug ?? null,
      // 'm2' | 'sqft' — market-derived so the page never hardcodes m².
      areaUnit,
    },
    agent: {
      displayName: profile?.displayName ?? owner?.brandName ?? '',
      brandName,
      phone: workJidToE164(waRow?.workJid),
      avatarUrl,
      palette: profile?.palette ?? null,
      agentSlug: profile?.slug ?? null,
    },
    viewCount,
  });
}
