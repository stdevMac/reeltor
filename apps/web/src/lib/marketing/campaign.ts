import type {
  MarketingCreativeAngle,
  MarketingPosterCreative,
  MarketingVisualStyle,
} from '@reeltor/media/marketing-poster';
import {
  MARKETING_ASPECTS,
  type MarketingAspect,
  type MarketingTemplate,
} from './model';

export const MARKETING_CAMPAIGN_VERSION = 2;

export const MARKETING_CAMPAIGN_VARIANT_IDS = [
  'recommended',
  'emotional',
  'direct',
] as const;

export type MarketingCampaignVariantId =
  (typeof MARKETING_CAMPAIGN_VARIANT_IDS)[number];

export interface MarketingCampaignRecommendation {
  opportunityType: string | null;
  score: number;
  reasons: string[];
}

export interface MarketingImageTreatmentMeta {
  used: boolean;
  sourcePhotoKey: string | null;
  treatedPhotoKey: string | null;
  preset: string | null;
  creditKind: 'touchup' | null;
}

export interface MarketingCampaignCopyPack {
  description: string;
  socialBlurb: string;
  emailTeaser: string;
}

export interface MarketingCampaignVariantAsset {
  aspect: MarketingAspect;
  key: string;
  width: number;
  height: number;
  signedUrl?: string | null;
  /** Optional carousel slide index (0 = hero, 1..n = walkthrough slides). */
  slideIndex?: number;
}

export interface MarketingCampaignVariant {
  id: MarketingCampaignVariantId;
  label: string;
  template?: MarketingTemplate;
  visualStyle: MarketingVisualStyle;
  angle: MarketingCreativeAngle;
  targetBuyer: string;
  selectedPhotoRole: string;
  recommendationReason: string;
  creative: MarketingPosterCreative;
  caption: string;
  hashtags: string[];
  copyPack: MarketingCampaignCopyPack;
  assets: MarketingCampaignVariantAsset[];
}

export interface MarketingCampaignMeta {
  campaignVersion: typeof MARKETING_CAMPAIGN_VERSION;
  recommendedVariantId: MarketingCampaignVariantId;
  recommendation: MarketingCampaignRecommendation;
  imageTreatment: MarketingImageTreatmentMeta;
  variants: MarketingCampaignVariant[];
}

export function objectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isVariantId(value: unknown): value is MarketingCampaignVariantId {
  return (
    typeof value === 'string' &&
    (MARKETING_CAMPAIGN_VARIANT_IDS as readonly string[]).includes(value)
  );
}

function isMarketingAspect(value: unknown): value is MarketingAspect {
  return (
    typeof value === 'string' &&
    (MARKETING_ASPECTS as readonly string[]).includes(value)
  );
}

function isCampaignMeta(value: unknown): value is MarketingCampaignMeta {
  if (!objectRecord(value)) return false;
  if (value.campaignVersion !== MARKETING_CAMPAIGN_VERSION) return false;
  if (!isVariantId(value.recommendedVariantId)) return false;
  if (!Array.isArray(value.variants) || value.variants.length === 0) {
    return false;
  }
  return value.variants.every((variant) => {
    if (!objectRecord(variant) || !isVariantId(variant.id)) return false;
    if (!Array.isArray(variant.assets)) return false;
    return variant.assets.every(
      (asset) => objectRecord(asset) && isMarketingAspect(asset.aspect),
    );
  });
}

export function campaignFromGenerationMeta(
  meta: unknown,
): MarketingCampaignMeta | null {
  if (!objectRecord(meta)) return null;
  const campaign = meta.campaign;
  return isCampaignMeta(campaign) ? campaign : null;
}

export function recommendedVariant(
  campaign: MarketingCampaignMeta,
): MarketingCampaignVariant | null {
  return (
    campaign.variants.find(
      (variant) => variant.id === campaign.recommendedVariantId,
    ) ??
    campaign.variants[0] ??
    null
  );
}

export function variantAssetsByAspect(
  variant: MarketingCampaignVariant,
): Map<MarketingAspect, MarketingCampaignVariantAsset> {
  const assets = new Map<MarketingAspect, MarketingCampaignVariantAsset>();
  for (const asset of variant.assets) {
    assets.set(asset.aspect, asset);
  }
  return assets;
}
