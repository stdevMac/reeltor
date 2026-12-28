import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import {
  actorRecordPredicate,
  agentProfile,
  db,
  listingPhotos,
  listings,
  resolveBrandLogoKey,
  resolveBrandName,
  resolveWorkspaceScope,
  users,
  loadWhatsappPairing,
} from "@reeltor/db";
import { renderFlyer } from "@reeltor/media/flyer-poster";
import { getObjectBuffer } from "@reeltor/storage-notify/r2";
import { getMarketProfile, knownMarket } from "@reeltor/listings/markets";
import { publicListingTitle } from "@reeltor/listings/public-title";
import { withAuth } from "@/lib/api";
import { checkRateLimit } from "@/lib/rate-limit";
import { publicFacts } from "@/lib/public-facts";
import { buildFlyerPosterInput } from "@/lib/marketing/flyer";
import {
  posterLangForDialect,
  resolvePostLanguage,
} from "@/lib/marketing/language";
import { formatPostPrice } from "@/lib/marketing/price";
import { assertNotViewer, ViewerReadOnlyError } from "@/lib/org-context";
import { env } from "@/env";

export const runtime = "nodejs";

// The flyer is a satori + sharp render with ZERO provider cost, so it spends no
// credit. The only thing worth protecting is CPU, hence the rate limit.
const RL_LIMIT = 20;
const RL_WINDOW_S = 60;

interface RouteContext {
  params: Promise<{ id: string }>;
}

export const POST = withAuth(async (user, _req, ctx: RouteContext) => {
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: "viewer_read_only" }, { status: 403 });
    }
    throw err;
  }
  const { id: listingId } = await ctx.params;
  const scope = await resolveWorkspaceScope(user.id);

  const rl = await checkRateLimit(`flyer:${user.id}`, RL_LIMIT, RL_WINDOW_S);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "rate_limited", retryAfter: rl.retryAfter },
      { status: 429, headers: { "Retry-After": String(rl.retryAfter) } },
    );
  }

  const [row] = await db
    .select({
      id: listings.id,
      isSample: listings.isSample,
      market: listings.market,
      publicSlug: listings.publicSlug,
      priceCents: listings.priceCents,
      currency: listings.currency,
      addressPublicPart: listings.addressPublicPart,
      neighborhood: listings.neighborhood,
      propertyType: listings.propertyType,
      operationType: listings.operationType,
      slug: listings.slug,
      beds: listings.beds,
      baths: listings.baths,
      m2: listings.m2,
      descriptionLong: listings.descriptionLong,
      fieldVisibility: listings.fieldVisibility,
    })
    .from(listings)
    .where(
      and(eq(listings.id, listingId), actorRecordPredicate(scope, listings)),
    );
  if (!row) {
    return NextResponse.json({ error: "listing not found" }, { status: 404 });
  }
  if (row.isSample) {
    return NextResponse.json({ error: "sample_read_only" }, { status: 403 });
  }
  const listing = publicFacts(row);

  const [profile] = await db
    .select({
      market: agentProfile.market,
      displayName: agentProfile.displayName,
      palette: agentProfile.palette,
    })
    .from(agentProfile)
    .where(eq(agentProfile.userId, user.id));
  const [owner] = await db
    .select({ locale: users.locale, email: users.email })
    .from(users)
    .where(eq(users.id, user.id));

  const [hero] = await db
    .select({
      r2Key: listingPhotos.r2Key,
      touched: listingPhotos.touchedUpR2Key,
    })
    .from(listingPhotos)
    .where(
      and(
        eq(listingPhotos.listingId, listing.id),
        eq(listingPhotos.isPublic, true),
      ),
    )
    .orderBy(asc(listingPhotos.orderIndex))
    .limit(1);

  let heroPhoto: Buffer | undefined;
  if (hero) {
    try {
      heroPhoto = await getObjectBuffer(hero.touched ?? hero.r2Key);
    } catch {
      heroPhoto = undefined;
    }
  }

  const brandName = (await resolveBrandName(user.id)) ?? undefined;
  let brandLogo: Buffer | undefined;
  const brandLogoKey = await resolveBrandLogoKey(user.id);
  if (brandLogoKey) {
    try {
      brandLogo = await getObjectBuffer(brandLogoKey);
    } catch {
      brandLogo = undefined;
    }
  }

  const lang = resolvePostLanguage(
    knownMarket(listing.market, profile?.market),
    owner?.locale ?? null,
  );
  const posterLang = posterLangForDialect(lang);
  const qrUrl = listing.publicSlug
    ? `${env.APP_URL}/${owner?.locale ?? "en"}/p/${listing.publicSlug}`
    : undefined;

  const png = await renderFlyer(
    buildFlyerPosterInput({
      lang: posterLang,
      heroPhoto,
      price: formatPostPrice(listing.priceCents, listing.currency, lang, listing.operationType),
      addressPublic: publicListingTitle({
        addressPublicPart: listing.addressPublicPart,
        neighborhood: listing.neighborhood,
        propertyType: listing.propertyType,
      }, lang),
      where:
        listing.addressPublicPart?.trim() || listing.neighborhood?.trim() || undefined,
      areaUnit: getMarketProfile(knownMarket(listing.market, profile?.market)).areaUnit,
      stats: {
        beds: listing.beds ?? undefined,
        baths: listing.baths ?? undefined,
        m2: listing.m2 ?? undefined,
      },
      description: listing.descriptionLong ?? undefined,
      agentName: profile?.displayName ?? undefined,
      // The number buyers write to; the personal one is private.
      agentPhone: (await loadWhatsappPairing(user.id)).publicE164 ?? undefined,
      agentEmail: owner?.email ?? undefined,
      brandName,
      brandLogo,
      palette: (profile?.palette as never) ?? undefined,
      qrUrl,
    }),
    { aspect: "4x5" },
  );

  return new NextResponse(new Uint8Array(png), {
    status: 200,
    headers: {
      "content-type": "image/png",
      "content-disposition": `attachment; filename="flyer-${listing.slug ?? listing.id}.png"`,
      "cache-control": "no-store",
    },
  });
});
