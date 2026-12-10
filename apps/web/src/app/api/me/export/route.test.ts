import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  accounts,
  agentCalendarConnections,
  agentProfile,
  assistantEscalations,
  availabilityOverrides,
  availabilityWindows,
  briefingSends,
  calendarBusyBlocks,
  conversations,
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
  leadEvents,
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
  viewingFlowSessions,
  viewings,
  whatsappSessions,
} from '@reeltor/db';
import { USER_DATA_INVENTORY } from '@/lib/user-data-inventory';

// D-d / Lane 3 Task 5: the JSON export promises every inventoried user record.
// Maximal seed + inventory-key assertions live here (route) and in
// export-user-data.test.ts (service).

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

let mockUserId: string;

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => {
    const [u] = await db.select().from(users).where(eq(users.id, mockUserId));
    if (!u) throw new Error('user not found');
    return u;
  },
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: true, count: 1, retryAfter: 0 }),
}));

import { GET } from './route';

interface ExportBody {
  schemaVersion: number;
  exportedAt: string;
  mediaManifest: Array<{ kind: string; key: string; url: string | null }>;
  viewings: unknown[];
  funnelEvents: unknown[];
  listingEvents: unknown[];
  videoEvents: unknown[];
  matchScores: unknown[];
  nudges: unknown[];
  schedulingSettings: unknown;
  availabilityWindows: unknown[];
  whatsappSessions: unknown[];
  listings: unknown[];
  videos: unknown[];
  accounts: unknown[];
  sessions: unknown[];
  jobSteps: unknown[];
  marketingPosts: unknown[];
  marketingPostAssets: unknown[];
  marketingEvents: unknown[];
  marketingBrandMemory: unknown;
  marketingGenerationLocks: unknown[];
  opsAssistantThreads: unknown[];
  opsAssistantMessages: unknown[];
  opsAssistantToolCalls: unknown[];
  opsAssistantFeedback: unknown[];
  briefingSends: unknown[];
  conciergeSessions: unknown[];
  conciergeMessages: unknown[];
  marketingLeads: unknown[];
  assistantEscalations: unknown[];
  listingImports: unknown[];
  listingPhotos: unknown[];
  messages: unknown[];
  creditLedger: unknown[];
  subscriptions: unknown[];
  referrals: Array<{ referrerUserId: string; referredUserId: string }>;
  account: unknown;
  billing: unknown;
  assistants: unknown;
  [key: string]: unknown;
}

async function seedMaximalForRoute(): Promise<{
  userId: string;
  webhookSecret: string;
  accessToken: string;
}> {
  const webhookSecret = `SECRET-ENVELOPE-${rnd()}`;
  const accessToken = `ACCESS-${rnd()}`;
  const [u] = await db
    .insert(users)
    .values({
      email: `${rnd()}@export-test.local`,
      brandLogoR2Key: 'brand/logo.png',
      name: 'Route Export',
    })
    .returning();
  if (!u) throw new Error('seed failed');

  const [referred] = await db
    .insert(users)
    .values({ email: `${rnd()}@export-test.local` })
    .returning();
  if (!referred) throw new Error('referred seed failed');

  await db.insert(accounts).values({
    userId: u.id,
    type: 'oidc',
    provider: 'google',
    providerAccountId: `ga_${rnd()}`,
    access_token: accessToken,
  });
  await db.insert(sessions).values({
    sessionToken: `st_${rnd()}`,
    userId: u.id,
    expires: new Date(Date.now() + 86_400_000),
  });
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'Export Me',
    avatarR2Key: 'avatars/a.jpg',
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
    sourceUrl: 'https://example.test/l',
    payload: {
      downloadedPhotos: [
        { sourceUrl: 'https://example.test/p1.webp', r2Key: 'imports/p1.webp' },
      ],
    },
  });

  const [video] = await db
    .insert(videos)
    .values({
      userId: u.id,
      inputType: 'upload',
      outputMasterR2Key: 'videos/master.mp4',
    })
    .returning();
  if (!video) throw new Error('video seed failed');
  await db.insert(jobSteps).values({
    videoId: video.id,
    step: 'ingest',
    status: 'done',
  });
  await db.insert(videoEvents).values({ videoId: video.id, event: 'page_view' });

  const [conv] = await db
    .insert(conversations)
    .values({ userId: u.id, buyerJid: `${rnd()}@s.whatsapp.net` })
    .returning();
  if (!conv) throw new Error('conv seed failed');
  await db.insert(messages).values({
    conversationId: conv.id,
    direction: 'in',
    bodyText: 'hi',
  });
  const [lead] = await db
    .insert(leads)
    .values({
      userId: u.id,
      buyerJid: `${rnd()}@s.whatsapp.net`,
      state: 'soft',
    })
    .returning();
  if (!lead) throw new Error('lead seed failed');
  await db.insert(matchScores).values({
    listingId: listing.id,
    leadId: lead.id,
    score: 42,
  });
  await db.insert(leadEvents).values({
    leadId: lead.id,
    actorUserId: u.id,
    kind: 'note',
    source: 'agent',
    body: 'Follow up next week',
  });
  await db.insert(viewings).values({
    userId: u.id,
    buyerName: 'Buyer PII',
    buyerWhatsappE164: '+5491155551234',
    startAt: new Date(Date.now() + 86_400_000),
    endAt: new Date(Date.now() + 90_000_000),
    source: 'public_page',
    status: 'pending',
  });
  await db.insert(briefingSends).values({
    userId: u.id,
    sentDate: '2026-07-01',
  });
  await db.insert(schedulingSettings).values({ userId: u.id });
  await db.insert(availabilityWindows).values({
    userId: u.id,
    weekday: 2,
    startMinute: 600,
    endMinute: 1080,
  });
  await db.insert(availabilityOverrides).values({
    userId: u.id,
    localDate: '2026-07-20',
    kind: 'block',
    startMinute: 720,
    endMinute: 780,
    label: 'route block',
  });
  const [calConn] = await db
    .insert(agentCalendarConnections)
    .values({
      userId: u.id,
      provider: 'google',
      accountEmail: 'route@example.com',
      accessTokenEncrypted: `enc-access-${rnd()}`,
      refreshTokenEncrypted: `enc-refresh-${rnd()}`,
      scopes: 'calendar.readonly',
    })
    .returning();
  if (!calConn) throw new Error('calendar connection seed failed');
  await db.insert(calendarBusyBlocks).values({
    userId: u.id,
    connectionId: calConn.id,
    startAt: new Date('2026-07-21T15:00:00.000Z'),
    endAt: new Date('2026-07-21T16:00:00.000Z'),
  });
  await db.insert(viewingFlowSessions).values({
    flowToken: `flow_${rnd()}`,
    userId: u.id,
    conversationId: conv.id,
    listingId: listing.id,
    buyerJid: `${rnd()}@s.whatsapp.net`,
    offeredSlots: [
      {
        startAt: '2026-07-22T15:00:00.000Z',
        endAt: '2026-07-22T15:30:00.000Z',
      },
    ],
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  await db.insert(whatsappSessions).values({
    userId: u.id,
    displayPhoneNumber: '+5491140000000',
    webhookSecretEncrypted: webhookSecret,
  });

  const marketingPostId = randomUUID();
  await db.insert(marketingPosts).values({
    id: marketingPostId,
    userId: u.id,
    listingId: listing.id,
    template: 'just_listed',
    status: 'ready',
    caption: 'Listed',
    hashtags: [],
    heroPhotoR2Key: 'marketing/hero.png',
  });
  await db.insert(marketingPostAssets).values({
    postId: marketingPostId,
    aspect: '1x1',
    r2Key: 'marketing/asset.png',
    width: 1080,
    height: 1080,
  });
  await db.insert(marketingEvents).values({
    userId: u.id,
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
  if (!thread) throw new Error('thread seed failed');
  const [opsMsg] = await db
    .insert(opsAssistantMessages)
    .values({
      threadId: thread.id,
      userId: u.id,
      role: 'user',
      body: 'help',
    })
    .returning();
  if (!opsMsg) throw new Error('ops msg seed failed');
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

  await db.insert(assistantEscalations).values({
    kind: 'sales',
    userId: u.id,
    issue: 'demo',
    contactEmail: 'p@example.com',
    contactName: 'Prospect',
    status: 'open',
  });

  return { userId: u.id, webhookSecret, accessToken };
}

describe('GET /api/me/export — completeness (D-d / Lane 3 Task 5)', () => {
  beforeEach(async () => {
    await db.delete(leadEvents);
    await db.delete(matchScores);
    await db.delete(opsAssistantFeedback);
    await db.delete(opsAssistantToolCalls);
    await db.delete(opsAssistantMessages);
    await db.delete(opsAssistantThreads);
    await db.delete(assistantEscalations);
    await db.delete(marketingPostAssets);
    await db.delete(marketingEvents);
    await db.delete(marketingPosts);
    await db.delete(marketingBrandMemory);
    await db.delete(marketingGenerationLocks);
    await db.delete(videoEvents);
    await db.delete(jobSteps);
    await db.delete(messages);
    await db.delete(viewingFlowSessions);
    await db.delete(viewings);
    await db.delete(leads);
    await db.delete(conversations);
    await db.delete(listingPhotos);
    await db.delete(listingEvents);
    await db.delete(listingImports);
    await db.delete(videos);
    await db.delete(listings);
    await db.delete(briefingSends);
    await db.delete(calendarBusyBlocks);
    await db.delete(agentCalendarConnections);
    await db.delete(availabilityOverrides);
    await db.delete(availabilityWindows);
    await db.delete(schedulingSettings);
    await db.delete(whatsappSessions);
    await db.delete(sessions);
    await db.delete(accounts);
    await db.delete(agentProfile);
    await db.delete(users);
  });

  it('includes every inventory key, redacts secrets, and versioned Content-Disposition', async () => {
    const seed = await seedMaximalForRoute();
    mockUserId = seed.userId;

    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    const disposition = res.headers.get('Content-Disposition') ?? '';
    expect(disposition).toMatch(
      /attachment; filename="reeltor-export-v2-agent-.+-\d{4}-\d{2}-\d{2}\.json"/,
    );

    const body = (await res.json()) as ExportBody;
    expect(body.schemaVersion).toBe(2);
    expect(body.exportedAt).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}Z$/,
    );

    for (const entry of USER_DATA_INVENTORY) {
      expect(body).toHaveProperty(entry.exportKey);
    }
    for (const section of [
      'account',
      'listings',
      'conversations',
      'marketing',
      'assistants',
      'scheduling',
      'analytics',
    ]) {
      expect(body[section]).toBeDefined();
    }

    expect(body.viewings).toHaveLength(1);
    expect(JSON.stringify(body.viewings)).toContain('+5491155551234');
    expect(body.listingEvents).toHaveLength(1);
    expect(body.videoEvents).toHaveLength(1);
    expect(body.matchScores).toHaveLength(1);
    expect(body.availabilityWindows).toHaveLength(1);
    expect(body.schedulingSettings).not.toBeNull();
    expect(body.whatsappSessions).toHaveLength(1);
    expect(body.opsAssistantThreads).toHaveLength(1);
    expect(body.marketingPosts).toHaveLength(1);
    expect(body.assistantEscalations).toHaveLength(1);
    expect(body.jobSteps).toHaveLength(1);
    expect(body.mediaManifest.length).toBeGreaterThan(0);
    expect(body.mediaManifest.some((m) => m.key === 'photos/p.jpg')).toBe(
      true,
    );

    // Secrets never leave the server.
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(seed.webhookSecret);
    expect(serialized).not.toContain(seed.accessToken);
    expect(serialized).not.toContain('webhookSecretEncrypted');
  });
});
