import { describe, expect, it } from 'vitest';
import {
  campaignFromGenerationMeta,
  recommendedVariant,
  variantAssetsByAspect,
  type MarketingCampaignMeta,
} from './campaign';

const campaign: MarketingCampaignMeta = {
  campaignVersion: 2,
  recommendedVariantId: 'recommended',
  recommendation: {
    opportunityType: 'launch_listing',
    score: 86,
    reasons: ['strong_touched_up_photo', 'no_recent_post'],
  },
  imageTreatment: {
    used: false,
    sourcePhotoKey: 'users/u/listings/living.jpg',
    treatedPhotoKey: null,
    preset: null,
    creditKind: null,
  },
  variants: [
    {
      id: 'recommended',
      label: 'Recommended',
      visualStyle: 'warm_lifestyle',
      angle: 'lifestyle_first',
      targetBuyer: 'Owner-occupier',
      selectedPhotoRole: 'hero_living',
      recommendationReason: 'Strong living room image and no recent post.',
      creative: {
        headline: 'Balcony living in Palermo',
        subheadline: 'A polished launch for buyers scrolling fast.',
        featureBadge: 'Balcony + pool',
        proofLine: '3 bd · 2 ba · 120 m²',
      },
      caption: 'A bright new listing in Palermo.',
      hashtags: ['#palermo', '#realestate'],
      copyPack: {
        description: 'Bright listing description.',
        socialBlurb: 'Fresh in Palermo.',
        emailTeaser: 'New in Palermo.',
      },
      assets: [
        {
          aspect: '1x1',
          key: 'users/u/marketing/p/recommended/just_listed.1x1.png',
          width: 1080,
          height: 1080,
        },
      ],
    },
  ],
};

describe('campaignFromGenerationMeta', () => {
  it('parses a v2 campaign from generation metadata', () => {
    expect(campaignFromGenerationMeta({ campaign })).toEqual(campaign);
  });

  it('returns null for legacy metadata', () => {
    expect(campaignFromGenerationMeta({ copyPack: {} })).toBeNull();
    expect(campaignFromGenerationMeta(null)).toBeNull();
  });

  it('finds the recommended variant and groups assets by aspect', () => {
    const parsed = campaignFromGenerationMeta({ campaign });
    expect(parsed).not.toBeNull();
    expect(recommendedVariant(parsed!)?.id).toBe('recommended');
    expect(variantAssetsByAspect(parsed!.variants[0]!).get('1x1')?.width).toBe(
      1080,
    );
  });
});
