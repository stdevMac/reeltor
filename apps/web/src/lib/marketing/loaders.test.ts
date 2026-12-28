import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import {
  db,
  listingPhotos,
  listings,
  marketingEvents,
  marketingPostAssets,
  marketingPosts,
  organizations,
  orgMembers,
  users,
  videos,
} from '@reeltor/db';
import { loadMarketingPageData } from './loaders';
import { assetProxyUrl, listingPhotoProxyUrl } from './share';
import type { MarketingCampaignMeta } from './campaign';

vi.mock('server-only', () => ({}));

const createdUserIds: string[] = [];

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedUser() {
  const [user] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local`, locale: 'en' })
    .returning();
  if (!user) throw new Error('user seed failed');
  createdUserIds.push(user.id);
  return user;
}

afterEach(async () => {
  if (createdUserIds.length === 0) return;
  await db.delete(users).where(inArray(users.id, [...createdUserIds]));
  createdUserIds.length = 0;
});

describe('marketing loader helpers', () => {
  it('uses guarded asset proxy URLs', () => {
    expect(assetProxyUrl('users/u/marketing/p/a.png')).toContain(
      '/api/marketing/asset?key=',
    );
  });

  it('uses guarded listing photo preview URLs', () => {
    expect(listingPhotoProxyUrl('photo-id')).toBe(
      '/api/marketing/photo?photoId=photo-id',
    );
  });
});

describe('loadMarketingPageData opportunities', () => {
  it('projects a sample preview only when no real listings exist', async () => {
    const user = await seedUser();
    const [sampleListing] = await db
      .insert(listings)
      .values({
        userId: user.id,
        slug: `sample-preview-${rnd()}`,
        status: 'active',
        isSample: true,
        addressFull: 'Sample Listing',
        addressPublicPart: 'Palermo Showcase',
        neighborhood: 'Palermo',
        priceCents: 100_000_00,
        currency: 'USD',
      })
      .returning();
    if (!sampleListing) throw new Error('listing seed failed');

    const data = await loadMarketingPageData(user.id, 'en');

    expect(data.listings).toEqual([]);
    expect(data.posts).toEqual([]);
    expect(data.opportunities.filter((item) => item.listingId)).toEqual([]);
    expect(data.samplePreview).toMatchObject({
      id: sampleListing.id,
      isSample: true,
      title: 'Sample property · Palermo Soho',
    });
  });

  it('excludes sample listings, sample opportunities, and sample posts from marketing data', async () => {
    const user = await seedUser();
    const [sampleListing, realListing] = await db
      .insert(listings)
      .values([
        {
          userId: user.id,
          slug: `sample-${rnd()}`,
          status: 'active',
          isSample: true,
          addressFull: 'Sample Listing',
          addressPublicPart: 'Sample Showcase',
          priceCents: 100_000_00,
          currency: 'USD',
          publishedAt: new Date(),
        },
        {
          userId: user.id,
          slug: `real-${rnd()}`,
          status: 'active',
          isSample: false,
          addressFull: 'Real Listing',
          addressPublicPart: 'Real Home',
          priceCents: 200_000_00,
          currency: 'USD',
          publishedAt: new Date(),
        },
      ])
      .returning();
    if (!sampleListing || !realListing) throw new Error('listing seed failed');

    await db.insert(listingPhotos).values({
      listingId: sampleListing.id,
      r2Key: `users/${user.id}/sample-original.jpg`,
      touchedUpR2Key: `users/${user.id}/sample-touchup.png`,
      orderIndex: 0,
    });
    await db.insert(videos).values({
      userId: user.id,
      listingId: sampleListing.id,
      status: 'ready',
      inputType: 'upload',
    });
    const postId = randomUUID();
    await db.insert(marketingPosts).values({
      id: postId,
      userId: user.id,
      listingId: sampleListing.id,
      template: 'just_listed',
      status: 'ready',
      language: 'en',
      caption: 'Sample post',
      hashtags: [],
      listingSnapshot: { label: 'Sample Showcase' },
      templateInputs: {},
    });
    await db.insert(marketingPostAssets).values({
      postId,
      aspect: '1x1',
      r2Key: `users/${user.id}/marketing/${postId}/sample.1x1.png`,
      width: 1080,
      height: 1080,
    });

    const data = await loadMarketingPageData(user.id, 'en');

    expect(data.listings.map((listing) => listing.id)).toEqual([realListing.id]);
    expect(data.opportunities.map((item) => item.listingId)).not.toContain(
      sampleListing.id,
    );
    expect(data.posts.map((post) => post.id)).not.toContain(postId);
  });

  it('returns ranked opportunities from real listing, photo, video, and post rows', async () => {
    const user = await seedUser();
    const [videoListing] = await db
      .insert(listings)
      .values({
        userId: user.id,
        slug: `video-${rnd()}`,
        status: 'active',
        addressFull: '1 Video St',
        addressPublicPart: 'Palermo Video',
        priceCents: 420_000_00,
        currency: 'USD',
      })
      .returning();
    const [marketedListing] = await db
      .insert(listings)
      .values({
        userId: user.id,
        slug: `marketed-${rnd()}`,
        status: 'active',
        addressFull: '2 Marketed St',
        addressPublicPart: 'Recoleta Marketed',
        priceCents: 390_000_00,
        currency: 'USD',
      })
      .returning();
    if (!videoListing || !marketedListing) throw new Error('listing seed failed');

    await db.insert(listingPhotos).values([
      {
        listingId: videoListing.id,
        r2Key: `users/${user.id}/video-original.jpg`,
        touchedUpR2Key: `users/${user.id}/video-touchup.png`,
        orderIndex: 0,
      },
      {
        listingId: marketedListing.id,
        r2Key: `users/${user.id}/marketed-original.jpg`,
        orderIndex: 0,
      },
    ]);
    await db.insert(videos).values({
      userId: user.id,
      listingId: videoListing.id,
      status: 'ready',
      inputType: 'upload',
    });
    const postId = randomUUID();
    await db.insert(marketingPosts).values({
      id: postId,
      userId: user.id,
      listingId: marketedListing.id,
      template: 'just_listed',
      status: 'ready',
      language: 'en',
      caption: 'Already marketed',
      hashtags: [],
      listingSnapshot: { label: 'Recoleta Marketed' },
      templateInputs: {},
      createdAt: new Date(),
    });
    await db.insert(marketingPostAssets).values({
      postId,
      aspect: '1x1',
      r2Key: `users/${user.id}/marketing/${postId}/just_listed.1x1.png`,
      width: 1080,
      height: 1080,
    });

    const data = await loadMarketingPageData(user.id, 'en');

    expect(data.opportunities[0]).toMatchObject({
      listingId: videoListing.id,
      listingLabel: 'Palermo Video',
      type: 'promote_video',
      recommendedTemplate: 'just_listed',
      reasonKey: 'ready_video_without_post',
    });
    expect(data.opportunities.map((item) => item.listingId)).not.toContain(
      marketedListing.id,
    );
  });

  it('does not treat unfinished videos as video-promotion opportunities', async () => {
    const user = await seedUser();
    const [draftVideoListing] = await db
      .insert(listings)
      .values({
        userId: user.id,
        slug: `processing-${rnd()}`,
        status: 'active',
        addressFull: '3 Processing St',
        addressPublicPart: 'Belgrano Processing',
        priceCents: 410_000_00,
        currency: 'USD',
        publishedAt: new Date('2026-06-01T10:00:00.000Z'),
        updatedAt: new Date('2026-06-01T10:00:00.000Z'),
      })
      .returning();
    if (!draftVideoListing) throw new Error('listing seed failed');
    await db.insert(listingPhotos).values({
      listingId: draftVideoListing.id,
      r2Key: `users/${user.id}/processing-original.jpg`,
      orderIndex: 0,
    });
    await db.insert(videos).values({
      userId: user.id,
      listingId: draftVideoListing.id,
      status: 'processing',
      inputType: 'upload',
    });

    const data = await loadMarketingPageData(user.id, 'en');

    expect(data.opportunities[0]).toMatchObject({
      listingId: draftVideoListing.id,
      type: 'refresh_stale_listing',
      reasonKey: 'stale_listing_without_recent_post',
    });
  });

  it('suppresses recently dismissed opportunities from the event stream', async () => {
    const user = await seedUser();
    const [listing] = await db
      .insert(listings)
      .values({
        userId: user.id,
        slug: `dismissed-${rnd()}`,
        status: 'active',
        addressFull: '4 Quiet St',
        addressPublicPart: 'Palermo Quiet',
        priceCents: 410_000_00,
        currency: 'USD',
        publishedAt: new Date(),
      })
      .returning();
    if (!listing) throw new Error('listing seed failed');
    await db.insert(listingPhotos).values({
      listingId: listing.id,
      r2Key: `users/${user.id}/quiet-original.jpg`,
      orderIndex: 0,
    });
    await db.insert(marketingEvents).values({
      userId: user.id,
      listingId: listing.id,
      event: 'opportunity_dismissed',
      opportunityType: 'launch_listing',
    });

    const data = await loadMarketingPageData(user.id, 'en');

    expect(data.opportunities.map((item) => item.listingId)).not.toContain(
      listing.id,
    );
  });

  it('builds price-improvement opportunities from real price-change events', async () => {
    const user = await seedUser();
    const [listing] = await db
      .insert(listings)
      .values({
        userId: user.id,
        slug: `price-drop-${rnd()}`,
        status: 'active',
        addressFull: '5 Price St',
        addressPublicPart: 'Palermo Price',
        priceCents: 380_000_00,
        currency: 'USD',
      })
      .returning();
    if (!listing) throw new Error('listing seed failed');
    await db.insert(listingPhotos).values({
      listingId: listing.id,
      r2Key: `users/${user.id}/price-original.jpg`,
      orderIndex: 0,
    });
    await db.insert(marketingEvents).values({
      userId: user.id,
      listingId: listing.id,
      event: 'listing_price_changed',
      opportunityType: 'price_improvement',
      metadata: {
        previousPriceCents: 420_000_00,
        priceCents: 380_000_00,
        currency: 'USD',
      },
    });

    const data = await loadMarketingPageData(user.id, 'en');

    expect(data.opportunities[0]).toMatchObject({
      listingId: listing.id,
      type: 'price_improvement',
      recommendedTemplate: 'price_improved',
      reasonKey: 'price_drop_detected',
      recommendedInputs: { oldPrice: '$420,000' },
    });
  });

  it('ignores stale price-change events whose new price no longer matches the listing', async () => {
    const user = await seedUser();
    const [listing] = await db
      .insert(listings)
      .values({
        userId: user.id,
        slug: `stale-price-drop-${rnd()}`,
        status: 'active',
        addressFull: '6 Stale Price St',
        addressPublicPart: 'Belgrano Price',
        priceCents: 390_000_00,
        currency: 'USD',
        publishedAt: new Date('2026-06-01T10:00:00.000Z'),
        updatedAt: new Date('2026-06-01T10:00:00.000Z'),
      })
      .returning();
    if (!listing) throw new Error('listing seed failed');
    await db.insert(listingPhotos).values({
      listingId: listing.id,
      r2Key: `users/${user.id}/stale-price-original.jpg`,
      orderIndex: 0,
    });
    await db.insert(marketingEvents).values({
      userId: user.id,
      listingId: listing.id,
      event: 'listing_price_changed',
      opportunityType: 'price_improvement',
      metadata: {
        previousPriceCents: 420_000_00,
        priceCents: 380_000_00,
        currency: 'USD',
      },
    });

    const data = await loadMarketingPageData(user.id, 'en');

    expect(data.opportunities[0]).toMatchObject({
      listingId: listing.id,
      type: 'refresh_stale_listing',
    });
  });
});

describe('loadMarketingPageData posts', () => {
  it('loads v2 campaign metadata from saved marketing posts', async () => {
    const user = await seedUser();
    const postId = randomUUID();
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

    await db.insert(marketingPosts).values({
      id: postId,
      userId: user.id,
      template: 'just_listed',
      status: 'ready',
      language: 'en',
      caption: 'A bright new listing in Palermo.',
      hashtags: ['#palermo', '#realestate'],
      listingSnapshot: { label: 'Palermo Soho' },
      templateInputs: {},
      generationMeta: { campaign },
    });
    await db.insert(marketingPostAssets).values({
      postId,
      aspect: '1x1',
      r2Key: 'users/u/marketing/p/recommended/just_listed.1x1.png',
      width: 1080,
      height: 1080,
    });

    const data = await loadMarketingPageData(user.id, 'en');

    expect(data.posts[0]?.campaign).toEqual(campaign);
  });

  it('tells a listing with only hidden photos from one without any', async () => {
    const user = await seedUser();
    const rows = await db
      .insert(listings)
      .values([
        { userId: user.id, slug: `hidden-${rnd()}`, addressFull: 'Hidden' },
        { userId: user.id, slug: `none-${rnd()}`, addressFull: 'None' },
      ])
      .returning();
    await db.insert(listingPhotos).values({
      listingId: rows[0]!.id,
      r2Key: 'k.jpg',
      orderIndex: 0,
      isPublic: false,
    });
    const data = await loadMarketingPageData(user.id, 'en');
    expect(data.ownListingsOnly).toBe(false);
    expect(
      Object.fromEntries(data.listings.map((l) => [l.id, [l.photos.length, l.allPhotosHidden]])),
    ).toEqual({ [rows[0]!.id]: [0, true], [rows[1]!.id]: [0, false] });
  });

  it('says a manager can use only their own listings', async () => {
    const manager = await seedUser();
    const agent = await seedUser();
    const orgId = randomUUID();
    await db.insert(organizations).values({
      id: orgId,
      ownerUserId: manager.id,
      name: 'Team',
      slug: `team-${orgId}`,
    });
    await db.insert(orgMembers).values([
      { orgId, userId: manager.id, role: 'manager', status: 'active' },
      { orgId, userId: agent.id, role: 'agent', status: 'active' },
    ]);
    await db.update(users).set({ activeOrgId: orgId }).where(eq(users.id, manager.id));
    try {
      const data = await loadMarketingPageData(manager.id, 'en');
      expect(data.ownListingsOnly).toBe(true);
    } finally {
      await db.update(users).set({ activeOrgId: null }).where(eq(users.id, manager.id));
      await db.delete(orgMembers).where(eq(orgMembers.orgId, orgId));
      await db.delete(organizations).where(eq(organizations.id, orgId));
    }
  });

  it('offers the AI photo finish only when an image model can run', async () => {
    const user = await seedUser();
    const previous = {
      LLM_API_KEY: process.env.LLM_API_KEY,
      LLM_IMAGE_MODEL: process.env.LLM_IMAGE_MODEL,
      OPENROUTER_IMAGE_MODEL: process.env.OPENROUTER_IMAGE_MODEL,
    };
    try {
      process.env.LLM_API_KEY = 'test-key';
      delete process.env.LLM_IMAGE_MODEL;
      delete process.env.OPENROUTER_IMAGE_MODEL;
      expect((await loadMarketingPageData(user.id, 'en')).touchupCredits).toBe(0);
      process.env.LLM_IMAGE_MODEL = 'some/image-model';
      expect(
        (await loadMarketingPageData(user.id, 'en')).touchupCredits,
      ).toBeGreaterThan(0);
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
