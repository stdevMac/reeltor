/**
 * Tests for GET /api/public/videos/[slug]
 *
 * H2/M1 twin-surface: this route is the parallel public endpoint to
 * getPublicVideoBySlug (packages/listings). It powers the /v OG share image
 * (opengraph-image.tsx self-fetches it). It must:
 *   - derive a public-safe `listing.address` from the LIVE listing via
 *     publicListingTitle, NEVER leak the frozen private listingMeta.address
 *     for a video whose linked listing still exists;
 *   - 404 a video whose linked listing is draft/held or isSample, so the OG
 *     card falls back to the generic placeholder instead of rendering a card
 *     for an unpublished listing.
 *
 * Uses real local Postgres (reeltor_test) + mocked R2 presign, following the
 * pattern established in media-route.test.ts. The route imports
 * @reeltor/pipeline/r2 for publicDownload (video/avatar presign) which we stub.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  agentProfile,
  conversations,
  db,
  leads,
  listingPhotos,
  listings,
  matchScores,
  messages,
  users,
  videoEvents,
  videos,
  whatsappSessions,
} from '@reeltor/db';

// ── mock R2 presign BEFORE the route module is imported ──────────────────────
vi.mock('@reeltor/storage-notify/r2', () => ({
  publicDownload: vi.fn(async (key: string) => `https://r2.test/${key}`),
  getObjectBuffer: vi.fn(),
  presignDownload: vi.fn(),
  presignUpload: vi.fn(),
  putObject: vi.fn(),
  putFile: vi.fn(),
  publicAssetUrl: vi.fn(),
}));

// WS-7 M-4: route now rate-limits per-IP + per-slug via Redis. Mock open so
// content assertions are not flaky against a shared Redis window from other
// suites (or prior runs) that burned the real `video-events:get:*` keys.
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, count: 1, retryAfter: 1 })),
  clientIpFromHeaders: () => '203.0.113.44',
}));

import { GET } from '../src/app/api/public/videos/[slug]/route';

function rnd(): string {
  return Math.random().toString(36).slice(2, 10);
}

async function seedAgent(): Promise<{ userId: string; slug: string }> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed user failed');
  const slug = `agent-${rnd()}`;
  await db.insert(agentProfile).values({
    userId: u.id,
    slug,
    displayName: 'Demo',
    personalWhatsappE164: '+5491155555555',
    languages: ['es-AR'],
  });
  return { userId: u.id, slug };
}

async function seedReadyVideo(opts: {
  userId: string;
  listingId: string | null;
  publicSlug: string;
  metaAddress: string;
}): Promise<void> {
  await db.insert(videos).values({
    userId: opts.userId,
    listingId: opts.listingId,
    status: 'ready',
    inputType: 'upload',
    sourcePhotos: ['x'],
    publicSlug: opts.publicSlug,
    listingMeta: {
      address: opts.metaAddress,
      price: 'USD 100,000',
      beds: 2,
      baths: 1,
      sqm: 50,
    },
    outputMasterR2Key: 'out/master.mp4',
  });
}

function makeRequest(slug: string): Request {
  return new Request(`http://localhost/api/public/videos/${slug}`);
}

async function clearAll(): Promise<void> {
  await db.delete(matchScores);
  await db.delete(leads);
  await db.delete(messages);
  await db.delete(conversations);
  await db.delete(listingPhotos);
  await db.delete(videoEvents);
  await db.delete(videos);
  await db.delete(listings);
  await db.delete(whatsappSessions);
  await db.delete(agentProfile);
  await db.delete(users);
}

describe('GET /api/public/videos/[slug]', () => {
  beforeEach(async () => {
    await clearAll();
  });

  it('derives a public title from the live listing and never returns the private full address', async () => {
    const { userId } = await seedAgent();
    const [l] = await db
      .insert(listings)
      .values({
        userId,
        slug: `s-${rnd()}`,
        publicSlug: `pub-${rnd()}`,
        status: 'active',
        isPublished: true,
        addressFull: '742 Evergreen Terrace',
        addressPublicPart: null,
        neighborhood: 'Palermo',
        propertyType: 'apartment',
        priceCents: 10_000_000,
        currency: 'USD',
      })
      .returning();
    await seedReadyVideo({
      userId,
      listingId: l!.id,
      publicSlug: 'vid-leak',
      metaAddress: '742 Evergreen Terrace',
    });

    const res = await GET(makeRequest('vid-leak'), {
      params: Promise.resolve({ slug: 'vid-leak' }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { listing: { address: string } };
    expect(json.listing.address).toBe('Apartment in Palermo');
    expect(json.listing.address).not.toContain('Evergreen');
  });

  it('returns 404 for a draft listing video', async () => {
    const { userId } = await seedAgent();
    const [l] = await db
      .insert(listings)
      .values({
        userId,
        slug: `s-${rnd()}`,
        publicSlug: `pub-${rnd()}`,
        status: 'draft',
        addressFull: 'x',
        neighborhood: 'Palermo',
        propertyType: 'apartment',
      })
      .returning();
    await seedReadyVideo({
      userId,
      listingId: l!.id,
      publicSlug: 'vid-draft',
      metaAddress: 'Palermo',
    });

    const res = await GET(makeRequest('vid-draft'), {
      params: Promise.resolve({ slug: 'vid-draft' }),
    });
    expect(res.status).toBe(404);
  });

  it('returns 404 for a sample listing video even when active', async () => {
    const { userId } = await seedAgent();
    const [l] = await db
      .insert(listings)
      .values({
        userId,
        slug: `s-${rnd()}`,
        publicSlug: `pub-${rnd()}`,
        status: 'active',
        isSample: true,
        addressFull: 'x',
        neighborhood: 'Palermo',
        propertyType: 'apartment',
      })
      .returning();
    await seedReadyVideo({
      userId,
      listingId: l!.id,
      publicSlug: 'vid-sample',
      metaAddress: 'Palermo',
    });

    const res = await GET(makeRequest('vid-sample'), {
      params: Promise.resolve({ slug: 'vid-sample' }),
    });
    expect(res.status).toBe(404);
  });

  it('returns 404 for a demo listing video even when active', async () => {
    const { userId } = await seedAgent();
    const [l] = await db
      .insert(listings)
      .values({
        userId,
        slug: `s-${rnd()}`,
        publicSlug: `pub-${rnd()}`,
        status: 'active',
        isDemo: true,
        addressFull: 'x',
        neighborhood: 'Palermo',
        propertyType: 'apartment',
      })
      .returning();
    await seedReadyVideo({
      userId,
      listingId: l!.id,
      publicSlug: 'vid-demo',
      metaAddress: 'Palermo',
    });

    const res = await GET(makeRequest('vid-demo'), {
      params: Promise.resolve({ slug: 'vid-demo' }),
    });
    expect(res.status).toBe(404);
  });

  it('never surfaces a frozen listingMeta.address when the linked listing is gone (L31)', async () => {
    // Legacy rows (pre-H2 write fix) may have frozen the RAW private full
    // address into listingMeta.address. With the listing deleted (listingId
    // null) there is no live row to re-derive a safe title from, so the public
    // payload must render a generic placeholder — never the frozen string.
    const { userId } = await seedAgent();
    await seedReadyVideo({
      userId,
      listingId: null,
      publicSlug: 'vid-orphan',
      metaAddress: '742 Evergreen Terrace, Apt 4B',
    });

    const res = await GET(makeRequest('vid-orphan'), {
      params: Promise.resolve({ slug: 'vid-orphan' }),
    });
    expect(res.status).toBe(404);
  });

  it('enforces per-field visibility: nulls hidden beds/baths/sqm but keeps price (M1)', async () => {
    const { userId } = await seedAgent();
    const [l] = await db
      .insert(listings)
      .values({
        userId,
        slug: `s-${rnd()}`,
        publicSlug: `pub-${rnd()}`,
        status: 'active',
        isPublished: true,
        propertyType: 'apartment',
        addressFull: '742 Evergreen Terrace',
        neighborhood: 'Palermo',
        beds: 4,
        baths: 3,
        m2: 120,
        priceCents: 10_000_000,
        currency: 'USD',
        fieldVisibility: {
          beds: 'private',
          baths: 'private',
          m2: 'private',
        },
      })
      .returning();
    // The frozen listingMeta carries beds:2/baths:1/sqm:50 — the leak path the
    // projection must override.
    await seedReadyVideo({
      userId,
      listingId: l!.id,
      publicSlug: 'vid-vis',
      metaAddress: 'Palermo',
    });

    const res = await GET(makeRequest('vid-vis'), {
      params: Promise.resolve({ slug: 'vid-vis' }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      listing: {
        beds: number | null;
        baths: number | null;
        sqm: number | null;
        priceCents: number | null;
        currency: string | null;
      };
    };
    expect(json.listing.beds ?? null).toBeNull();
    expect(json.listing.baths ?? null).toBeNull();
    expect(json.listing.sqm ?? null).toBeNull();
    // Price / currency are PUBLIC here (not toggled private) so they show.
    expect(json.listing.priceCents).toBe(10_000_000);
    expect(json.listing.currency).toBe('USD');
  });

  it('M1: gates a private price — API nulls priceCents/currency and clears the legacy price string', async () => {
    const { userId } = await seedAgent();
    const [l] = await db
      .insert(listings)
      .values({
        userId,
        slug: `s-${rnd()}`,
        publicSlug: `pub-${rnd()}`,
        status: 'active',
        isPublished: true,
        propertyType: 'apartment',
        addressFull: '742 Evergreen Terrace',
        neighborhood: 'Palermo',
        priceCents: 10_000_000,
        currency: 'USD',
        // "Price on request" — price + currency marked private.
        fieldVisibility: { priceCents: 'private', currency: 'private' },
      })
      .returning();
    // seedReadyVideo freezes listingMeta.price = 'USD 100,000' — the legacy
    // string leak path that must also be cleared.
    await seedReadyVideo({
      userId,
      listingId: l!.id,
      publicSlug: 'vid-price-priv',
      metaAddress: 'Palermo',
    });

    const res = await GET(makeRequest('vid-price-priv'), {
      params: Promise.resolve({ slug: 'vid-price-priv' }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      listing: { priceCents: number | null; currency: string | null; price: string };
    };
    expect(json.listing.priceCents ?? null).toBeNull();
    expect(json.listing.currency ?? null).toBeNull();
    expect(json.listing.price).toBe('');
  });

  it('returns the business number and omits personal number + email', async () => {
    const { userId } = await seedAgent();
    await db.insert(whatsappSessions).values({
      userId,
      workJid: '5491145558821@s.whatsapp.net',
    });
    const [l] = await db
      .insert(listings)
      .values({
        userId,
        slug: `s-${rnd()}`,
        publicSlug: `pub-${rnd()}`,
        status: 'active',
        isPublished: true,
        propertyType: 'apartment',
        addressFull: '742 Evergreen Terrace',
        neighborhood: 'Palermo',
      })
      .returning();
    await seedReadyVideo({
      userId,
      listingId: l!.id,
      publicSlug: 'vid-api-contact',
      metaAddress: 'Palermo',
    });

    const res = await GET(makeRequest('vid-api-contact'), {
      params: Promise.resolve({ slug: 'vid-api-contact' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { agent: Record<string, unknown> };
    expect(body.agent.phone).toBe('+5491145558821');
    expect(body.agent).not.toHaveProperty('email');
  });
});
