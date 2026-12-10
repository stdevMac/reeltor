import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, or } from 'drizzle-orm';
import {
  abortWorkspaceMutationLease,
  accounts,
  acquireWorkspaceMutationLease,
  agentProfile,
  assistantEscalations,
  availabilityWindows,
  briefingSends,
  conversations,
  dataCleanupJobs,
  db,
  jobSteps,
  leads,
  listingEvents,
  listingImports,
  listingPhotos,
  listings,
  marketingBrandMemory,
  marketingEvents,
  marketingGenerationLocks,
  marketingPostAssets,
  marketingPosts,
  matchScores,
  messages,
  opsAssistantFeedback,
  opsAssistantMessages,
  opsAssistantThreads,
  opsAssistantToolCalls,
  schedulingSettings,
  sessions,
  users,
  videoEvents,
  videos,
  viewings,
  whatsappSessions,
} from '@reeltor/db';

// Track 04 + Lane 3 Task 3 — account-deletion coverage.
//
// Covers:
//   1. deleteAccount removes every inventoried user/PII row and enqueues
//      durable R2/Stripe/provider cleanup jobs in the same transaction.
//   2. deleteAccount refuses when subscriptions.status === 'active'.
//   3. DELETE /api/me/delete typed-confirmation gate.
//   4. Enqueue failure rolls the DB erasure back.

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedFullUser(): Promise<{
  userId: string;
  email: string;
  listingId: string;
  conversationId: string;
  leadId: string;
}> {
  const email = `${rnd()}@delete-test.local`;
  const [u] = await db.insert(users).values({ email }).returning();
  if (!u) throw new Error('seed users failed');

  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'Delete Me',
    personalWhatsappE164: '+5491155557777',
  });

  const [listing] = await db
    .insert(listings)
    .values({
      userId: u.id,
      slug: `listing-${rnd()}`,
      status: 'active',
      addressFull: '123 Test St',
    })
    .returning();
  if (!listing) throw new Error('seed listing failed');

  await db.insert(listingPhotos).values({
    listingId: listing.id,
    r2Key: `photos/${rnd()}.jpg`,
    orderIndex: 0,
  });

  const [conv] = await db
    .insert(conversations)
    .values({
      userId: u.id,
      buyerJid: `${rnd()}@s.whatsapp.net`,
    })
    .returning();
  if (!conv) throw new Error('seed conversation failed');

  await db.insert(messages).values({
    conversationId: conv.id,
    direction: 'in',
    bodyText: 'hi',
  });

  const [lead] = await db
    .insert(leads)
    .values({
      userId: u.id,
      conversationId: conv.id,
      buyerJid: `${rnd()}@s.whatsapp.net`,
      state: 'soft',
    })
    .returning();
  if (!lead) throw new Error('seed lead failed');

  await db.insert(matchScores).values({
    listingId: listing.id,
    leadId: lead.id,
    score: 50,
  });

  await db.insert(videos).values({
    userId: u.id,
    inputType: 'upload',
  });

  return {
    userId: u.id,
    email,
    listingId: listing.id,
    conversationId: conv.id,
    leadId: lead.id,
  };
}

/** Seed one row in every inventory surface + every R2 key family. */
async function seedMaximalUser(): Promise<{
  userId: string;
  email: string;
  phoneNumberId: string;
  expectedR2Keys: string[];
  residualIds: {
    listingId: string;
    conversationId: string;
    leadId: string;
    videoId: string;
    marketingPostId: string;
    opsThreadId: string;
    opsMessageId: string;
    escalationId: string;
    referredUserId: string;
  };
}> {
  const email = `${rnd()}@delete-test.local`;
  const phoneNumberId = `pn_${rnd()}`;
  const expectedR2Keys = [
    'brand/logo.png',
    'avatars/a.jpg',
    'voice/v.mp3',
    'photos/p.jpg',
    'photos/p-touched.jpg',
    'videos/master.mp4',
    'videos/portrait.mp4',
    'videos/9x16.mp4',
    'videos/1x1.mp4',
    'uploads/src-a.jpg',
    'imports/p1.webp',
    'marketing/hero.png',
    'marketing/1x1.png',
    'marketing/9x16.png',
    'marketing/asset-1x1.png',
    'wa-media/msg.ogg',
  ];

  const [u] = await db
    .insert(users)
    .values({
      email,
      brandLogoR2Key: 'brand/logo.png',
      name: 'Maximal Agent',
    })
    .returning();
  if (!u) throw new Error('seed user failed');

  // Second user so referrals (referrer + referred) can be seeded.
  const [referred] = await db
    .insert(users)
    .values({ email: `${rnd()}@delete-test.local` })
    .returning();
  if (!referred) throw new Error('seed referred failed');

  await db.insert(accounts).values({
    userId: u.id,
    type: 'oidc',
    provider: 'google',
    providerAccountId: `ga_${rnd()}`,
  });
  await db.insert(sessions).values({
    sessionToken: `st_${rnd()}`,
    userId: u.id,
    expires: new Date(Date.now() + 86_400_000),
  });

  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'Maximal Agent',
    avatarR2Key: 'avatars/a.jpg',
    voiceSampleR2Key: 'voice/v.mp3',
  });

  const [listing] = await db
    .insert(listings)
    .values({
      userId: u.id,
      slug: `listing-${rnd()}`,
      status: 'active',
      addressFull: '1 Maximal Way',
    })
    .returning();
  if (!listing) throw new Error('listing seed failed');

  await db.insert(listingPhotos).values({
    listingId: listing.id,
    r2Key: 'photos/p.jpg',
    touchedUpR2Key: 'photos/p-touched.jpg',
    orderIndex: 0,
  });

  await db.insert(listingEvents).values({
    listingId: listing.id,
    userId: u.id,
    kind: 'view',
    visitorHash: 'vh',
  });

  await db.insert(listingImports).values({
    userId: u.id,
    sourceUrl: 'https://example.test/listing',
    payload: {
      downloadedPhotos: [
        {
          sourceUrl: 'https://example.test/p1.jpg',
          r2Key: 'imports/p1.webp',
        },
      ],
    },
  });

  const [video] = await db
    .insert(videos)
    .values({
      userId: u.id,
      inputType: 'upload',
      outputMasterR2Key: 'videos/master.mp4',
      outputPortraitR2Key: 'videos/portrait.mp4',
      r2Key9x16: 'videos/9x16.mp4',
      r2Key1x1: 'videos/1x1.mp4',
      outputStreamableUrl: 'https://streamable.com/delete-me-123',
      sourcePhotos: ['uploads/src-a.jpg'],
    })
    .returning();
  if (!video) throw new Error('video seed failed');

  await db.insert(jobSteps).values({
    videoId: video.id,
    step: 'ingest',
    status: 'done',
  });
  await db.insert(videoEvents).values({
    videoId: video.id,
    event: 'page_view',
  });

  const [conv] = await db
    .insert(conversations)
    .values({
      userId: u.id,
      buyerJid: `${rnd()}@s.whatsapp.net`,
    })
    .returning();
  if (!conv) throw new Error('conversation seed failed');

  await db.insert(messages).values({
    conversationId: conv.id,
    direction: 'in',
    bodyText: 'voice note',
    media: { kind: 'audio', r2Key: 'wa-media/msg.ogg', mimeType: 'audio/ogg' },
  });

  const [lead] = await db
    .insert(leads)
    .values({
      userId: u.id,
      conversationId: conv.id,
      buyerJid: `${rnd()}@s.whatsapp.net`,
      state: 'soft',
    })
    .returning();
  if (!lead) throw new Error('lead seed failed');

  await db.insert(matchScores).values({
    listingId: listing.id,
    leadId: lead.id,
    score: 80,
  });

  await db.insert(viewings).values({
    userId: u.id,
    listingId: listing.id,
    conversationId: conv.id,
    buyerName: 'Private Buyer',
    buyerWhatsappE164: '+5491155550000',
    startAt: new Date(Date.now() + 86_400_000),
    endAt: new Date(Date.now() + 90_000_000),
    source: 'public_page',
    status: 'pending',
  });

  await db.insert(schedulingSettings).values({ userId: u.id });
  await db.insert(availabilityWindows).values({
    userId: u.id,
    weekday: 1,
    startMinute: 540,
    endMinute: 1020,
  });

  await db.insert(whatsappSessions).values({
    userId: u.id,
    phoneNumberId,
    kapsoCustomerId: `kc_${rnd()}`,
    displayPhoneNumber: '+15551234567',
  });

  const marketingPostId = randomUUID();
  await db.insert(marketingPosts).values({
    id: marketingPostId,
    userId: u.id,
    listingId: listing.id,
    template: 'just_listed',
    status: 'ready',
    caption: 'Just listed',
    hashtags: ['#homes'],
    heroPhotoR2Key: 'marketing/hero.png',
    r2Key1x1: 'marketing/1x1.png',
    r2Key9x16: 'marketing/9x16.png',
  });
  await db.insert(marketingPostAssets).values({
    postId: marketingPostId,
    aspect: '1x1',
    r2Key: 'marketing/asset-1x1.png',
    width: 1080,
    height: 1080,
  });
  await db.insert(marketingEvents).values({
    userId: u.id,
    listingId: listing.id,
    postId: marketingPostId,
    event: 'generated',
  });
  await db.insert(marketingBrandMemory).values({
    userId: u.id,
    voiceSummary: 'warm',
  });
  await db.insert(marketingGenerationLocks).values({
    userId: u.id,
    requestId: `req_${rnd()}`,
  });

  const [thread] = await db
    .insert(opsAssistantThreads)
    .values({ userId: u.id, title: 'Help' })
    .returning();
  if (!thread) throw new Error('ops thread seed failed');
  const [opsMsg] = await db
    .insert(opsAssistantMessages)
    .values({
      threadId: thread.id,
      userId: u.id,
      role: 'user',
      body: 'how do I…',
    })
    .returning();
  if (!opsMsg) throw new Error('ops message seed failed');
  await db.insert(opsAssistantToolCalls).values({
    messageId: opsMsg.id,
    userId: u.id,
    toolName: 'list_listings',
    status: 'ok',
  });
  await db.insert(opsAssistantFeedback).values({
    messageId: opsMsg.id,
    userId: u.id,
    rating: 1,
  });

  await db.insert(briefingSends).values({
    userId: u.id,
    sentDate: '2026-07-01',
  });

  const [escalation] = await db
    .insert(assistantEscalations)
    .values({
      kind: 'sales',
      userId: u.id,
      issue: 'wants demo',
      contactEmail: 'prospect@example.com',
      contactName: 'Prospect',
      status: 'open',
    })
    .returning();
  if (!escalation) throw new Error('escalation seed failed');

  return {
    userId: u.id,
    email,
    phoneNumberId,
    expectedR2Keys,
    residualIds: {
      listingId: listing.id,
      conversationId: conv.id,
      leadId: lead.id,
      videoId: video.id,
      marketingPostId,
      opsThreadId: thread.id,
      opsMessageId: opsMsg.id,
      escalationId: escalation.id,
      referredUserId: referred.id,
    },
  };
}

// Mock ensureUser before the route is imported.
let mockUserId: string | null = null;

vi.mock('@/lib/ensure-user', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/ensure-user')>();
  return {
    ...actual,
    ensureUser: async () => {
      if (!mockUserId) throw new actual.UnauthenticatedError();
      const [u] = await db.select().from(users).where(eq(users.id, mockUserId));
      if (!u) throw new Error('user not found');
      return u;
    },
  };
});

vi.mock('@/auth', () => ({
  auth: vi.fn(),
  signOut: vi.fn(async () => undefined),
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn().mockResolvedValue({
    allowed: true,
    count: 1,
    retryAfter: 0,
  }),
}));

import { signOut } from '@/auth';

describe('deleteAccount service', () => {
  it('removes the user row and every dependent row in cascade order', async () => {
    const seed = await seedFullUser();
    const { deleteAccount } = await import('../src/lib/account-deletion');

    const res = await deleteAccount(seed.userId);
    expect(res).toEqual({ ok: true });

    expect(
      await db.select().from(users).where(eq(users.id, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(agentProfile)
        .where(eq(agentProfile.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db.select().from(listings).where(eq(listings.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(listingPhotos)
        .where(eq(listingPhotos.listingId, seed.listingId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(conversations)
        .where(eq(conversations.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, seed.conversationId)),
    ).toHaveLength(0);
    expect(
      await db.select().from(leads).where(eq(leads.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(matchScores)
        .where(eq(matchScores.leadId, seed.leadId)),
    ).toHaveLength(0);
    expect(
      await db.select().from(videos).where(eq(videos.userId, seed.userId)),
    ).toHaveLength(0);
  });

  it('erases every inventoried row and enqueues durable cleanup jobs (maximal seed)', async () => {
    const seed = await seedMaximalUser();
    const { deleteAccount } = await import('../src/lib/account-deletion');
    const { residualIds } = seed;

    const res = await deleteAccount(seed.userId);
    expect(res).toEqual({ ok: true });

    // Direct user-scoped residual checks.
    expect(
      await db.select().from(users).where(eq(users.id, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db.select().from(accounts).where(eq(accounts.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db.select().from(sessions).where(eq(sessions.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(agentProfile)
        .where(eq(agentProfile.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db.select().from(listings).where(eq(listings.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(listingPhotos)
        .where(eq(listingPhotos.listingId, residualIds.listingId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(listingEvents)
        .where(eq(listingEvents.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(listingImports)
        .where(eq(listingImports.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db.select().from(videos).where(eq(videos.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(jobSteps)
        .where(eq(jobSteps.videoId, residualIds.videoId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(videoEvents)
        .where(eq(videoEvents.videoId, residualIds.videoId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(conversations)
        .where(eq(conversations.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, residualIds.conversationId)),
    ).toHaveLength(0);
    expect(
      await db.select().from(leads).where(eq(leads.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(matchScores)
        .where(eq(matchScores.leadId, residualIds.leadId)),
    ).toHaveLength(0);
    expect(
      await db.select().from(viewings).where(eq(viewings.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(schedulingSettings)
        .where(eq(schedulingSettings.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(availabilityWindows)
        .where(eq(availabilityWindows.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(whatsappSessions)
        .where(eq(whatsappSessions.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(marketingPosts)
        .where(eq(marketingPosts.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(marketingPostAssets)
        .where(eq(marketingPostAssets.postId, residualIds.marketingPostId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(marketingEvents)
        .where(eq(marketingEvents.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(marketingBrandMemory)
        .where(eq(marketingBrandMemory.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(marketingGenerationLocks)
        .where(eq(marketingGenerationLocks.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(opsAssistantThreads)
        .where(eq(opsAssistantThreads.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(opsAssistantMessages)
        .where(eq(opsAssistantMessages.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(opsAssistantToolCalls)
        .where(eq(opsAssistantToolCalls.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(opsAssistantFeedback)
        .where(eq(opsAssistantFeedback.userId, seed.userId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(briefingSends)
        .where(eq(briefingSends.userId, seed.userId)),
    ).toHaveLength(0);
    // SET NULL PII must be hard-deleted (not left with null user_id).
    expect(
      await db
        .select()
        .from(assistantEscalations)
        .where(eq(assistantEscalations.id, residualIds.escalationId)),
    ).toHaveLength(0);

    // Peer user must survive.
    expect(
      await db
        .select()
        .from(users)
        .where(eq(users.id, residualIds.referredUserId)),
    ).toHaveLength(1);

    // Durable cleanup jobs — exact kinds + payloads.
    const jobs = await db
      .select()
      .from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.userIdSnapshot, seed.userId));
    expect(jobs.map((j) => j.kind).sort()).toEqual([
      'provider_delete',
      'provider_delete',
      'r2_delete',
    ]);
    expect(jobs.every((j) => j.status === 'pending')).toBe(true);

    const r2Job = jobs.find((j) => j.kind === 'r2_delete')!;
    const keys = (r2Job.payload as { keys: string[] }).keys;
    for (const k of seed.expectedR2Keys) {
      expect(keys).toContain(k);
    }

    const providerJobs = jobs.filter((j) => j.kind === 'provider_delete');
    expect(providerJobs.map((job) => job.payload)).toContainEqual({
      provider: 'kapso',
      phoneNumberId: seed.phoneNumberId,
      kapsoCustomerId: expect.any(String),
    });
    expect(providerJobs.map((job) => job.payload)).toContainEqual({
      provider: 'streamable',
      shortcode: 'delete-me-123',
    });

    // Cleanup peer user.
    await db.delete(users).where(eq(users.id, residualIds.referredUserId));
  });

  it('rolls back the DB erasure when cleanup job enqueue fails', async () => {
    const seed = await seedFullUser();
    const { deleteAccount } = await import('../src/lib/account-deletion');

    const res = await deleteAccount(seed.userId, {
      enqueueCleanupJobs: async () => {
        throw new Error('enqueue boom');
      },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe('db_error');
      expect(res.detail).toMatch(/enqueue boom/);
    }
    // User + dependents still present.
    expect(
      await db.select().from(users).where(eq(users.id, seed.userId)),
    ).toHaveLength(1);
    expect(
      await db.select().from(listings).where(eq(listings.userId, seed.userId)),
    ).toHaveLength(1);
    expect(
      await db
        .select()
        .from(dataCleanupJobs)
        .where(eq(dataCleanupJobs.userIdSnapshot, seed.userId)),
    ).toHaveLength(0);

    // Cleanup for suite hygiene.
    await deleteAccount(seed.userId);
  });
});

describe('DELETE /api/me/delete route', () => {
  beforeEach(() => {
    mockUserId = null;
  });

  afterEach(() => {
    mockUserId = null;
  });

  it('401s (not 500) when unauthenticated', async () => {
    mockUserId = null;
    const { DELETE } = await import('../src/app/api/me/delete/route');
    const req = new Request('http://localhost/api/me/delete', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: 'DELETE someone@example.com' }),
    });
    const res = await DELETE(req);
    expect(res.status).toBe(401);
    expect((await res.json()) as { error: string }).toEqual({
      error: 'unauthenticated',
    });
  });

  it('400s when the confirmation string does not match exactly', async () => {
    const seed = await seedFullUser();
    mockUserId = seed.userId;

    const { DELETE } = await import('../src/app/api/me/delete/route');
    const req = new Request('http://localhost/api/me/delete', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: 'delete me', locale: 'en' }),
    });
    const res = await DELETE(req);
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe('confirmation_mismatch');
    expect(
      await db.select().from(users).where(eq(users.id, seed.userId)),
    ).toHaveLength(1);

    const { deleteAccount } = await import('../src/lib/account-deletion');
    await deleteAccount(seed.userId);
  });

  it('200s with redirect on exact confirmation', async () => {
    const seed = await seedFullUser();
    mockUserId = seed.userId;
    vi.mocked(signOut).mockClear();

    const { DELETE } = await import('../src/app/api/me/delete/route');
    const req = new Request('http://localhost/api/me/delete', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        confirm: `DELETE ${seed.email}`,
        locale: 'es-AR',
      }),
    });
    const res = await DELETE(req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; redirect: string };
    expect(json.ok).toBe(true);
    expect(json.redirect).toBe('/es-AR');
    expect(signOut).toHaveBeenCalled();
    expect(
      await db.select().from(users).where(eq(users.id, seed.userId)),
    ).toHaveLength(0);
  });

  it('falls back to "/en" when no locale is supplied', async () => {
    const seed = await seedFullUser();
    mockUserId = seed.userId;

    const { DELETE } = await import('../src/app/api/me/delete/route');
    const req = new Request('http://localhost/api/me/delete', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: `DELETE ${seed.email}` }),
    });
    const res = await DELETE(req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { redirect: string };
    expect(json.redirect).toBe('/en');
  });
});

// Durable cleanup job enqueue — replaces best-effort in-process R2/Stripe.
describe('deleteAccount — durable cleanup enqueue', () => {
  it('collects every per-user R2 key into a pending r2_delete job', async () => {
    const email = `${rnd()}@delete-test.local`;
    const [u] = await db
      .insert(users)
      .values({ email, brandLogoR2Key: 'brand/logo.png' })
      .returning();
    if (!u) throw new Error('seed failed');
    await db.insert(agentProfile).values({
      userId: u.id,
      slug: `agent-${rnd()}`,
      displayName: 'Delete Me',
      avatarR2Key: 'avatars/a.jpg',
      voiceSampleR2Key: 'voice/v.mp3',
    });
    const [listing] = await db
      .insert(listings)
      .values({
        userId: u.id,
        slug: `listing-${rnd()}`,
        status: 'active',
        addressFull: '123 Test St',
      })
      .returning();
    if (!listing) throw new Error('listing seed failed');
    await db.insert(listingPhotos).values({
      listingId: listing.id,
      r2Key: 'photos/p.jpg',
      touchedUpR2Key: 'photos/p-touched.jpg',
    });
    await db.insert(videos).values({
      userId: u.id,
      inputType: 'upload',
      outputMasterR2Key: 'videos/master.mp4',
      outputPortraitR2Key: 'videos/portrait.mp4',
      r2Key9x16: 'videos/9x16.mp4',
      r2Key1x1: 'videos/1x1.mp4',
    });

    const { deleteAccount } = await import('../src/lib/account-deletion');
    const res = await deleteAccount(u.id);
    expect(res).toEqual({ ok: true });

    const jobs = await db
      .select()
      .from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.userIdSnapshot, u.id));
    const r2Job = jobs.find((j) => j.kind === 'r2_delete');
    expect(r2Job).toBeDefined();
    const keys = (r2Job!.payload as { keys: string[] }).keys;
    for (const key of [
      'brand/logo.png',
      'avatars/a.jpg',
      'voice/v.mp3',
      'photos/p.jpg',
      'photos/p-touched.jpg',
      'videos/master.mp4',
      'videos/portrait.mp4',
      'videos/9x16.mp4',
      'videos/1x1.mp4',
    ]) {
      expect(keys).toContain(key);
    }
    expect(
      await db.select().from(users).where(eq(users.id, u.id)),
    ).toHaveLength(0);
  });

  it('includes upload-input photos and import photos in the r2_delete payload', async () => {
    const [u] = await db
      .insert(users)
      .values({ email: `${rnd()}@delete-test.local` })
      .returning();
    if (!u) throw new Error('seed failed');
    await db.insert(videos).values({
      userId: u.id,
      inputType: 'upload',
      sourcePhotos: [`uploads/${u.id}/a.jpg`, `uploads/${u.id}/b.jpg`],
    });
    await db.insert(listingImports).values({
      userId: u.id,
      sourceUrl: 'https://example.test/listing',
      payload: {
        downloadedPhotos: [
          {
            sourceUrl: 'https://example.test/p1.jpg',
            r2Key: `imports/${u.id}/p1.webp`,
          },
        ],
      },
    });

    const { deleteAccount } = await import('../src/lib/account-deletion');
    const res = await deleteAccount(u.id);
    expect(res).toEqual({ ok: true });

    const [r2Job] = await db
      .select()
      .from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.userIdSnapshot, u.id));
    expect(r2Job!.kind).toBe('r2_delete');
    const keys = (r2Job!.payload as { keys: string[] }).keys;
    expect(keys).toContain(`uploads/${u.id}/a.jpg`);
    expect(keys).toContain(`uploads/${u.id}/b.jpg`);
    expect(keys).toContain(`imports/${u.id}/p1.webp`);
  });

  it('explicitly deletes viewings (buyer PII) for the user', async () => {
    const email = `${rnd()}@delete-test.local`;
    const [u] = await db.insert(users).values({ email }).returning();
    if (!u) throw new Error('seed failed');
    await db.insert(viewings).values({
      userId: u.id,
      buyerName: 'Private Buyer',
      buyerWhatsappE164: '+5491155550000',
      startAt: new Date(Date.now() + 86_400_000),
      endAt: new Date(Date.now() + 90_000_000),
      source: 'public_page',
      status: 'pending',
    });

    const { deleteAccount } = await import('../src/lib/account-deletion');
    const res = await deleteAccount(u.id);
    expect(res).toEqual({ ok: true });
    expect(
      await db.select().from(viewings).where(eq(viewings.userId, u.id)),
    ).toHaveLength(0);
  });

  it('purges remaining user-scoped tables (listing/video events, scheduling, imports)', async () => {
    const email = `${rnd()}@delete-test.local`;
    const [u] = await db.insert(users).values({ email }).returning();
    if (!u) throw new Error('seed failed');
    const [listing] = await db
      .insert(listings)
      .values({
        userId: u.id,
        slug: `listing-${rnd()}`,
        status: 'active',
        addressFull: '123 Test St',
      })
      .returning();
    if (!listing) throw new Error('listing seed failed');

    await db.insert(listingEvents).values({
      listingId: listing.id,
      userId: u.id,
      kind: 'view',
      visitorHash: 'h',
    });
    const [video] = await db
      .insert(videos)
      .values({ userId: u.id, inputType: 'upload' })
      .returning();
    if (!video) throw new Error('video seed failed');
    await db
      .insert(videoEvents)
      .values({ videoId: video.id, event: 'page_view' });
    await db.insert(schedulingSettings).values({ userId: u.id });
    await db.insert(availabilityWindows).values({
      userId: u.id,
      weekday: 1,
      startMinute: 540,
      endMinute: 1020,
    });
    await db.insert(listingImports).values({
      userId: u.id,
      sourceUrl: 'https://example.test/x',
    });

    const { deleteAccount } = await import('../src/lib/account-deletion');
    const res = await deleteAccount(u.id);
    expect(res).toEqual({ ok: true });

    expect(
      await db
        .select()
        .from(schedulingSettings)
        .where(eq(schedulingSettings.userId, u.id)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(availabilityWindows)
        .where(eq(availabilityWindows.userId, u.id)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(listingImports)
        .where(eq(listingImports.userId, u.id)),
    ).toHaveLength(0);
    expect(
      await db.select().from(users).where(eq(users.id, u.id)),
    ).toHaveLength(0);
  });

  it('returns a typed conflict instead of deleting an actor with an open provider mutation', async () => {
    const [user] = await db.insert(users).values({
      email: `${rnd()}@delete-test.local`,
    }).returning();
    if (!user) throw new Error('seed failed');
    const lease = await acquireWorkspaceMutationLease(user.id, {
      kind: 'stripe',
      operationKey: randomUUID(),
      reservedTtlMs: 30_000,
    });

    const { deleteAccount } = await import('../src/lib/account-deletion');
    await expect(deleteAccount(user.id)).resolves.toEqual({
      ok: false,
      reason: 'workspace_mutation_in_progress',
    });
    expect(await db.select().from(users).where(eq(users.id, user.id))).toHaveLength(1);

    await abortWorkspaceMutationLease(lease);
    await db.delete(users).where(eq(users.id, user.id));
  });
});
