import { publicFacts } from '@/lib/public-facts';
import 'server-only';

import { and, asc, desc, eq, gte, inArray } from 'drizzle-orm';
import {
  aggregateRecordPredicate,
  db,
  listingPhotos,
  listings as listingRecords,
  listMarketingPostPackagesForAgent,
  marketingEvents,
  resolveWorkspaceScope,
  videos,
} from '@reeltor/db';
import {
  getAgentProfileByUserId,
  listListingsForAgent,
  listListingsForUsers,
} from '@reeltor/listings';
import {
  buildMarketingOpportunities,
  type MarketingOpportunityType,
} from './opportunities';
import { listingLabel } from '../listing-label';
import { assetProxyUrl, listingPhotoProxyUrl } from './share';
import { campaignFromGenerationMeta } from './campaign';
import { loadSamplePreview } from '../sample-preview';
import { generativeTouchupAvailable } from '../generative-touchup';

export interface MarketingCopyPack {
  description: string;
  socialBlurb: string;
  emailTeaser: string;
}

function copyPackFromGenerationMeta(
  meta: Record<string, unknown> | null | undefined,
): MarketingCopyPack | undefined {
  if (!meta || typeof meta !== 'object') return undefined;
  const pack = meta.copyPack;
  if (!pack || typeof pack !== 'object' || Array.isArray(pack))
    return undefined;
  const record = pack as Record<string, unknown>;
  const description =
    typeof record.description === 'string' ? record.description : '';
  const socialBlurb =
    typeof record.socialBlurb === 'string' ? record.socialBlurb : '';
  const emailTeaser =
    typeof record.emailTeaser === 'string' ? record.emailTeaser : '';
  if (!description && !socialBlurb && !emailTeaser) return undefined;
  return { description, socialBlurb, emailTeaser };
}

export async function loadMarketingPageData(userId: string, locale: string) {
  const scope = await resolveWorkspaceScope(userId);
  // A post can only be made for your own listing, so teammates' listings are not
  // offered. Viewers make nothing; they see the team's marketing as it stands.
  const loadAggregateListings =
    scope.kind === 'organization' && scope.role === 'viewer';
  const [
    actorListings,
    aggregateListings,
    sampleRows,
    posts,
    profile,
  ] = await Promise.all([
    listListingsForAgent(userId),
    loadAggregateListings
      ? listListingsForUsers(scope)
      : Promise.resolve(
          [] as Awaited<ReturnType<typeof listListingsForUsers>>,
        ),
    db
      .select({ id: listingRecords.id })
      .from(listingRecords)
      .where(
        and(
          aggregateRecordPredicate(scope, listingRecords),
          eq(listingRecords.isSample, true),
        ),
      ),
    listMarketingPostPackagesForAgent(userId),
    getAgentProfileByUserId(userId),
  ]);
  const postCredits = 999;
  // No ledger here: 0 only means a generative finish cannot run at all.
  const touchupCredits = (await generativeTouchupAvailable()) ? 999 : 0;
  const listings =
    loadAggregateListings
      ? [
          ...aggregateListings,
          ...actorListings.filter((listing) => listing.isSample),
        ]
      : actorListings;
  const sampleListingIds = new Set(sampleRows.map((listing) => listing.id));
  const realListings = listings.filter((listing) => !listing.isSample);
  const sampleListing = listings.find((listing) => listing.isSample);
  const samplePreview =
    realListings.length === 0 && sampleListing
      ? await loadSamplePreview(userId, locale, sampleListing)
      : null;
  const marketingPosts = posts.filter(
    (post) => !post.listingId || !sampleListingIds.has(post.listingId),
  );
  const listingIds = realListings.map((listing) => listing.id);
  const [photos, readyVideos, recentEvents] = listingIds.length
    ? await Promise.all([
        db
          .select({
            id: listingPhotos.id,
            listingId: listingPhotos.listingId,
            touchedUpR2Key: listingPhotos.touchedUpR2Key,
            isPublic: listingPhotos.isPublic,
          })
          .from(listingPhotos)
          .where(inArray(listingPhotos.listingId, listingIds))
          .orderBy(listingPhotos.listingId, asc(listingPhotos.orderIndex)),
        db
          .select({
            listingId: videos.listingId,
          })
          .from(videos)
          .where(
            and(
              inArray(videos.listingId, listingIds),
              eq(videos.status, 'ready'),
            ),
          ),
        db
          .select({
            listingId: marketingEvents.listingId,
            opportunityType: marketingEvents.opportunityType,
            eventType: marketingEvents.event,
            metadata: marketingEvents.metadata,
            createdAt: marketingEvents.createdAt,
          })
          .from(marketingEvents)
          .where(
            and(
              aggregateRecordPredicate(scope, marketingEvents),
              gte(
                marketingEvents.createdAt,
                new Date(Date.now() - 30 * 86_400_000),
              ),
            ),
          )
          .orderBy(desc(marketingEvents.createdAt)),
      ])
    : [[], [], []];
  const readyVideoListingIds = new Set(
    readyVideos
      .filter((video) => video.listingId != null)
      .map((video) => video.listingId!),
  );
  const photosByListing = new Map<
    string,
    Array<{ id: string; touchedUpR2Key: string | null }>
  >();
  const hiddenPhotoListingIds = new Set<string>();
  for (const photo of photos) {
    if (!photo.isPublic) {
      hiddenPhotoListingIds.add(photo.listingId);
      continue;
    }
    const bucket = photosByListing.get(photo.listingId) ?? [];
    bucket.push(photo);
    photosByListing.set(photo.listingId, bucket);
  }
  const photoFlagsByListing = new Map<
    string,
    { hasPhotos: boolean; hasTouchedUpPhoto: boolean }
  >();
  for (const [listingId, listingPhotos_] of photosByListing) {
    photoFlagsByListing.set(listingId, {
      hasPhotos: listingPhotos_.length > 0,
      hasTouchedUpPhoto: listingPhotos_.some((p) => Boolean(p.touchedUpR2Key)),
    });
  }
  const priceDropByListing = new Map<
    string,
    { previousPriceCents: number; priceCents: number }
  >();
  for (const event of recentEvents) {
    if (event.eventType !== 'listing_price_changed' || !event.listingId) {
      continue;
    }
    if (priceDropByListing.has(event.listingId)) continue;
    const metadata =
      event.metadata &&
      typeof event.metadata === 'object' &&
      !Array.isArray(event.metadata)
        ? event.metadata
        : null;
    const previousPriceCents = metadata?.previousPriceCents;
    const priceCents = metadata?.priceCents;
    if (
      typeof previousPriceCents === 'number' &&
      typeof priceCents === 'number' &&
      previousPriceCents > priceCents
    ) {
      priceDropByListing.set(event.listingId, {
        previousPriceCents,
        priceCents,
      });
    }
  }

  const opportunities = buildMarketingOpportunities({
    now: new Date(),
    locale,
    listings: realListings.map((listing) => {
      const flags = photoFlagsByListing.get(listing.id);
      return {
        id: listing.id,
        label: listingLabel(listing) ?? listing.slug,
        status: listing.status,
        hasPhotos: flags?.hasPhotos ?? false,
        hasTouchedUpPhoto: flags?.hasTouchedUpPhoto ?? false,
        hasReadyVideo: readyVideoListingIds.has(listing.id),
        priceCents: listing.priceCents,
        operationType: publicFacts(listing).operationType,
        market: listing.market ?? profile?.market,
        previousPriceCents: (() => {
          const priceDrop = priceDropByListing.get(listing.id);
          return priceDrop && priceDrop.priceCents === listing.priceCents
            ? priceDrop.previousPriceCents
            : null;
        })(),
        currency: listing.currency,
        updatedAt: listing.updatedAt,
        publishedAt: listing.publishedAt ?? listing.createdAt,
      };
    }),
    posts: marketingPosts.map((post) => ({
      listingId: post.listingId,
      template: post.template,
      createdAt: post.createdAt,
    })),
    events: recentEvents
      .filter((event) => event.opportunityType)
      .map((event) => ({
        listingId: event.listingId,
        opportunityType: event.opportunityType! as MarketingOpportunityType,
        eventType: event.eventType,
        createdAt: event.createdAt,
      })),
  });

  return {
    postCredits,
    touchupCredits,
    /** A manager sees the team everywhere else, so the page says why not here. */
    ownListingsOnly:
      scope.kind === 'organization' && scope.role === 'manager',
    samplePreview,
    opportunities,
    listings: realListings.map((listing) => ({
      id: listing.id,
      label: listingLabel(listing) ?? listing.slug,
      priceCents: listing.priceCents?.toString() ?? null,
      currency: listing.currency,
      status: listing.status,
      photos: (photosByListing.get(listing.id) ?? []).map((photo) => ({
        id: photo.id,
        url: listingPhotoProxyUrl(photo.id),
        isTouchedUp: Boolean(photo.touchedUpR2Key),
      })),
      allPhotosHidden:
        hiddenPhotoListingIds.has(listing.id) &&
        !photosByListing.has(listing.id),
    })),
    posts: marketingPosts
      .filter((post) => post.status !== 'archived')
      .map((post) => ({
        id: post.id,
        template: post.template,
        status: post.status,
        caption: post.caption ?? '',
        hashtags: post.hashtags ?? [],
        createdAt: post.createdAt.toISOString(),
        scheduledAt: post.scheduledAt?.toISOString() ?? null,
        publishedAt: post.publishedAt?.toISOString() ?? null,
        listingSnapshot: post.listingSnapshot,
        copyPack: copyPackFromGenerationMeta(post.generationMeta),
        campaign: campaignFromGenerationMeta(post.generationMeta) ?? undefined,
        assets: post.assets.map((asset) => ({
          id: asset.id,
          aspect: asset.aspect,
          url: assetProxyUrl(asset.r2Key),
          key: asset.r2Key,
          width: asset.width,
          height: asset.height,
        })),
      })),
  };
}
