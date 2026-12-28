import { describe, expect, it } from 'vitest';
import {
  buildMarketingOpportunities,
  type MarketingOpportunityInput,
} from './opportunities';

const NOW = new Date('2026-07-02T12:00:00.000Z');

function listing(
  overrides: Partial<MarketingOpportunityInput['listings'][number]> = {},
): MarketingOpportunityInput['listings'][number] {
  return {
    id: `listing-${Math.random().toString(36).slice(2)}`,
    label: 'Palermo Soho apartment',
    status: 'active',
    hasPhotos: true,
    hasTouchedUpPhoto: false,
    hasReadyVideo: false,
    priceCents: 350_000_00,
    previousPriceCents: null,
    updatedAt: new Date('2026-06-26T12:00:00.000Z'),
    publishedAt: new Date('2026-06-26T12:00:00.000Z'),
    ...overrides,
  };
}

function input(
  overrides: Partial<MarketingOpportunityInput> = {},
): MarketingOpportunityInput {
  return {
    now: NOW,
    listings: [],
    posts: [],
    events: [],
    ...overrides,
  };
}

describe('buildMarketingOpportunities', () => {
  it('prioritizes fresh active listings with photos that have never been marketed', () => {
    const fresh = listing({
      id: 'fresh',
      label: 'Fresh listing',
      publishedAt: new Date('2026-07-01T15:00:00.000Z'),
    });
    const stale = listing({
      id: 'stale',
      label: 'Stale listing',
      publishedAt: new Date('2026-05-10T15:00:00.000Z'),
      updatedAt: new Date('2026-05-10T15:00:00.000Z'),
    });

    const opportunities = buildMarketingOpportunities(
      input({ listings: [stale, fresh] }),
    );

    expect(opportunities[0]).toMatchObject({
      listingId: 'fresh',
      type: 'launch_listing',
      recommendedTemplate: 'just_listed',
      priority: 95,
      reasonKey: 'new_listing_without_post',
      score: 95,
      reasons: ['new_listing_without_post'],
    });
    expect(opportunities.map((item) => item.listingId)).toContain('stale');
  });

  it('recommends price-improvement posts when the current price dropped', () => {
    const priceDrop = listing({
      id: 'price-drop',
      label: 'Reduced listing',
      priceCents: 310_000_00,
      previousPriceCents: 350_000_00,
    });

    const [opportunity] = buildMarketingOpportunities(
      input({ listings: [priceDrop] }),
    );

    expect(opportunity).toMatchObject({
      listingId: 'price-drop',
      type: 'price_improvement',
      recommendedTemplate: 'price_improved',
      recommendedInputs: { oldPrice: '$350,000' },
      reasonKey: 'price_drop_detected',
      score: expect.any(Number),
      reasons: expect.arrayContaining(['price_drop_detected']),
    });
    expect(opportunity?.priority).toBeGreaterThanOrEqual(100);
  });

  it.each([
    ['MX', 'MXN', '$350,000'],
    ['BR', 'BRL', 'R$ 350.000'],
    [null, 'USD', 'US$ 350.000'],
  ])('writes the old price as the post writes the new one: %s', (market, currency, oldPrice) => {
    const [opportunity] = buildMarketingOpportunities(
      input({
        locale: 'es-AR',
        listings: [
          listing({ market, currency, priceCents: 310_000_00, previousPriceCents: 350_000_00 }),
        ],
      }),
    );
    expect(String(opportunity?.recommendedInputs?.oldPrice).replace(/\s/g, ' ')).toBe(oldPrice);
  });

  it('recommends video and touched-up-photo opportunities before generic refreshes', () => {
    const video = listing({
      id: 'video',
      label: 'Video-ready listing',
      hasReadyVideo: true,
    });
    const touchup = listing({
      id: 'touchup',
      label: 'AI photo listing',
      hasTouchedUpPhoto: true,
    });
    const refresh = listing({
      id: 'refresh',
      label: 'Refresh listing',
      updatedAt: new Date('2026-05-01T12:00:00.000Z'),
      publishedAt: new Date('2026-05-01T12:00:00.000Z'),
    });

    const opportunities = buildMarketingOpportunities(
      input({ listings: [refresh, touchup, video] }),
    );

    expect(opportunities.map((item) => item.type)).toEqual([
      'promote_video',
      'promote_touched_up_photos',
      'refresh_stale_listing',
    ]);
    expect(opportunities[0]).toMatchObject({
      score: 105,
      reasons: ['ready_video_without_post'],
    });
    expect(opportunities[1]).toMatchObject({
      score: 100,
      reasons: ['ai_photo_without_post'],
    });
  });

  it('does not repeat the same listing/template when a recent post already exists', () => {
    const active = listing({
      id: 'active',
      label: 'Already marketed listing',
      publishedAt: new Date('2026-07-01T12:00:00.000Z'),
    });

    const opportunities = buildMarketingOpportunities(
      input({
        listings: [active],
        posts: [
          {
            listingId: 'active',
            template: 'just_listed',
            createdAt: new Date('2026-07-01T18:00:00.000Z'),
          },
        ],
      }),
    );

    expect(opportunities).toEqual([]);
  });

  it('suppresses dismissed opportunities for the same listing and type', () => {
    const active = listing({
      id: 'active',
      publishedAt: new Date('2026-07-01T12:00:00.000Z'),
    });

    const opportunities = buildMarketingOpportunities(
      input({
        listings: [active],
        events: [
          {
            listingId: 'active',
            opportunityType: 'launch_listing',
            eventType: 'opportunity_dismissed',
            createdAt: new Date('2026-07-02T10:00:00.000Z'),
          },
        ],
      }),
    );

    expect(opportunities).toEqual([]);
  });

  it('returns a brand-authority fallback when there are no listing opportunities', () => {
    const [opportunity] = buildMarketingOpportunities(input());

    expect(opportunity).toMatchObject({
      id: 'brand-authority',
      listingId: null,
      type: 'brand_authority',
      recommendedTemplate: 'brand_card',
      recommendedInputs: {
        brandHeadline: 'Your next move deserves sharper marketing',
      },
      priority: 10,
      score: 10,
      reasons: ['brand_presence_gap'],
    });
  });
});
