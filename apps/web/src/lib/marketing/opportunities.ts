import { resolvePostLanguage } from './language';
import type { MarketingTemplate } from './model';
import { formatPostPrice } from './price';

export type MarketingOpportunityType =
  | 'launch_listing'
  | 'refresh_stale_listing'
  | 'price_improvement'
  | 'promote_video'
  | 'promote_touched_up_photos'
  | 'seller_proof'
  | 'lead_reactivation'
  | 'brand_authority';

export type MarketingOpportunityReasonKey =
  | 'new_listing_without_post'
  | 'price_drop_detected'
  | 'ready_video_without_post'
  | 'ai_photo_without_post'
  | 'stale_listing_without_recent_post'
  | 'brand_presence_gap';

export interface MarketingOpportunityListing {
  id: string;
  label: string;
  status: string;
  hasPhotos: boolean;
  hasTouchedUpPhoto: boolean;
  hasReadyVideo: boolean;
  priceCents: number | null;
  previousPriceCents: number | null;
  currency?: string | null;
  operationType?: string | null;
  /** The post speaks the language of this market, prices too. */
  market?: string | null;
  updatedAt: Date | string | null;
  publishedAt: Date | string | null;
}

export interface MarketingOpportunityPost {
  listingId: string | null;
  template: string;
  createdAt: Date | string;
}

export interface MarketingOpportunityEvent {
  listingId: string | null;
  opportunityType: MarketingOpportunityType;
  eventType: 'opportunity_dismissed' | 'pack_generated' | string;
  createdAt: Date | string;
}

export interface MarketingOpportunityInput {
  now: Date;
  /** Of the agent, for a listing without a market (defaults to en-US). */
  locale?: string;
  listings: MarketingOpportunityListing[];
  posts: MarketingOpportunityPost[];
  events: MarketingOpportunityEvent[];
}

export interface MarketingOpportunity {
  id: string;
  listingId: string | null;
  listingLabel: string | null;
  type: MarketingOpportunityType;
  priority: number;
  score: number;
  reasonKey: MarketingOpportunityReasonKey;
  reasons: MarketingOpportunityReasonKey[];
  recommendedTemplate: MarketingTemplate;
  recommendedInputs: Record<string, string>;
}

const RECENT_POST_DAYS = 14;
const DISMISSAL_COOLDOWN_DAYS = 14;
const FRESH_LISTING_DAYS = 7;
const STALE_LISTING_DAYS = 21;

function ageDays(now: Date, value: Date | string | null): number {
  if (!value) return Number.POSITIVE_INFINITY;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return Number.POSITIVE_INFINITY;
  return Math.floor((now.getTime() - date.getTime()) / 86_400_000);
}

function isWithinDays(now: Date, value: Date | string, days: number): boolean {
  return ageDays(now, value) <= days;
}

function hasRecentPost(
  input: MarketingOpportunityInput,
  listingId: string,
  template: MarketingTemplate,
): boolean {
  return input.posts.some(
    (post) =>
      post.listingId === listingId &&
      post.template === template &&
      isWithinDays(input.now, post.createdAt, RECENT_POST_DAYS),
  );
}

function wasRecentlyDismissed(
  input: MarketingOpportunityInput,
  listingId: string | null,
  type: MarketingOpportunityType,
): boolean {
  return input.events.some(
    (event) =>
      event.eventType === 'opportunity_dismissed' &&
      event.listingId === listingId &&
      event.opportunityType === type &&
      isWithinDays(input.now, event.createdAt, DISMISSAL_COOLDOWN_DAYS),
  );
}

function opportunity(args: {
  listing: MarketingOpportunityListing;
  type: MarketingOpportunityType;
  priority: number;
  reasonKey: MarketingOpportunityReasonKey;
  recommendedTemplate: MarketingTemplate;
  recommendedInputs?: Record<string, string>;
}): MarketingOpportunity {
  return {
    id: `${args.type}:${args.listing.id}`,
    listingId: args.listing.id,
    listingLabel: args.listing.label,
    type: args.type,
    priority: args.priority,
    score: args.priority,
    reasonKey: args.reasonKey,
    reasons: [args.reasonKey],
    recommendedTemplate: args.recommendedTemplate,
    recommendedInputs: args.recommendedInputs ?? {},
  };
}

function priceDropOpportunity(
  input: MarketingOpportunityInput,
  listing: MarketingOpportunityListing,
): MarketingOpportunity | null {
  if (
    listing.previousPriceCents == null ||
    listing.priceCents == null ||
    listing.priceCents >= listing.previousPriceCents
  ) {
    return null;
  }
  if (hasRecentPost(input, listing.id, 'price_improved')) return null;
  return opportunity({
    listing,
    type: 'price_improvement',
    priority: 110,
    reasonKey: 'price_drop_detected',
    recommendedTemplate: 'price_improved',
    recommendedInputs: {
      oldPrice:
        formatPostPrice(
          listing.previousPriceCents,
          listing.currency ?? 'USD',
          resolvePostLanguage(listing.market, input.locale),
          listing.operationType,
        ) ?? '',
    },
  });
}

function listingOpportunities(
  input: MarketingOpportunityInput,
  listing: MarketingOpportunityListing,
): MarketingOpportunity[] {
  if (listing.status !== 'active' || !listing.hasPhotos) return [];

  const candidates: Array<MarketingOpportunity | null> = [
    priceDropOpportunity(input, listing),
  ];

  if (listing.hasReadyVideo && !hasRecentPost(input, listing.id, 'just_listed')) {
    candidates.push(
      opportunity({
        listing,
        type: 'promote_video',
        priority: 105,
        reasonKey: 'ready_video_without_post',
        recommendedTemplate: 'just_listed',
      }),
    );
  }

  if (
    listing.hasTouchedUpPhoto &&
    !hasRecentPost(input, listing.id, 'just_listed')
  ) {
    candidates.push(
      opportunity({
        listing,
        type: 'promote_touched_up_photos',
        priority: 100,
        reasonKey: 'ai_photo_without_post',
        recommendedTemplate: 'just_listed',
      }),
    );
  }

  if (
    ageDays(input.now, listing.publishedAt) <= FRESH_LISTING_DAYS &&
    !hasRecentPost(input, listing.id, 'just_listed')
  ) {
    candidates.push(
      opportunity({
        listing,
        type: 'launch_listing',
        priority: 95,
        reasonKey: 'new_listing_without_post',
        recommendedTemplate: 'just_listed',
      }),
    );
  }

  if (
    ageDays(input.now, listing.updatedAt ?? listing.publishedAt) >=
      STALE_LISTING_DAYS &&
    !hasRecentPost(input, listing.id, 'just_listed')
  ) {
    candidates.push(
      opportunity({
        listing,
        type: 'refresh_stale_listing',
        priority: 60,
        reasonKey: 'stale_listing_without_recent_post',
        recommendedTemplate: 'just_listed',
      }),
    );
  }

  return candidates
    .filter((item): item is MarketingOpportunity => Boolean(item))
    .filter(
      (item) =>
        !wasRecentlyDismissed(input, item.listingId, item.type),
    )
    .sort((a, b) => b.score - a.score)
    .slice(0, 1);
}

export function buildMarketingOpportunities(
  input: MarketingOpportunityInput,
): MarketingOpportunity[] {
  const listingOpportunitiesList = input.listings
    .flatMap((listing) => listingOpportunities(input, listing))
    .sort((a, b) => b.score - a.score);

  if (listingOpportunitiesList.length > 0) return listingOpportunitiesList;

  if (input.listings.length > 0) return [];

  if (wasRecentlyDismissed(input, null, 'brand_authority')) return [];

  return [
    {
      id: 'brand-authority',
      listingId: null,
      listingLabel: null,
      type: 'brand_authority',
      priority: 10,
      score: 10,
      reasonKey: 'brand_presence_gap',
      reasons: ['brand_presence_gap'],
      recommendedTemplate: 'brand_card',
      recommendedInputs: {
        brandHeadline: 'Your next move deserves sharper marketing',
        brandCta: 'Message me for a sharper pricing plan',
      },
    },
  ];
}
