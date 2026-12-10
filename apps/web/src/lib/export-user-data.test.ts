import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  accounts,
  agentCalendarConnections,
  agentProfile,
  assistantEscalations,
  availabilityOverrides,
  availabilityWindows,
  briefingSends,
  calendarBusyBlocks,
  conversationReads,
  conversations,
  db,
  jobSteps,
  leads,
  listingEvents,
  listingImports,
  listingPhotos,
  mediaAiDisclosures,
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
import {
  buildExportFilename,
  exportUserData,
  inventoryExportKeys,
  toJsonSafe,
  type UserDataExportV2,
} from './export-user-data';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

/** Seed one row in every inventory surface + every media key family. */
async function seedMaximalUser(): Promise<{
  userId: string;
  expectedMediaKeys: string[];
  secretTokens: string[];
}> {
  const email = `${rnd()}@export-test.local`;
  const accessToken = `ACCESS-TOKEN-${rnd()}`;
  const refreshToken = `REFRESH-TOKEN-${rnd()}`;
  const idToken = `ID-TOKEN-${rnd()}`;
  const sessionToken = `SESSION-TOKEN-${rnd()}`;
  const webhookSecret = `WEBHOOK-SECRET-${rnd()}`;
  const conciergeToken = `CONCIERGE-TOKEN-${rnd()}`;
  const ownerToken = randomUUID();

  const expectedMediaKeys = [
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
      name: 'Export Me',
    })
    .returning();
  if (!u) throw new Error('seed user failed');

  const [referred] = await db
    .insert(users)
    .values({ email: `${rnd()}@export-test.local` })
    .returning();
  if (!referred) throw new Error('seed referred failed');

  await db.insert(accounts).values({
    userId: u.id,
    type: 'oidc',
    provider: 'google',
    providerAccountId: `ga_${rnd()}`,
    access_token: accessToken,
    refresh_token: refreshToken,
    id_token: idToken,
  });
  await db.insert(sessions).values({
    sessionToken,
    userId: u.id,
    expires: new Date(Date.now() + 86_400_000),
  });

  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'Export Me',
    avatarR2Key: 'avatars/a.jpg',
    voiceSampleR2Key: 'voice/v.mp3',
  });

  const [listing] = await db
    .insert(listings)
    .values({
      userId: u.id,
      slug: `listing-${rnd()}`,
      status: 'active',
      addressFull: '1 Export Way',
    })
    .returning();
  if (!listing) throw new Error('listing seed failed');

  await db.insert(listingPhotos).values({
    listingId: listing.id,
    r2Key: 'photos/p.jpg',
    touchedUpR2Key: 'photos/p-touched.jpg',
    orderIndex: 0,
  });
  await db.insert(mediaAiDisclosures).values({
    userId: u.id,
    orgId: null,
    subjectKind: 'listing_photo',
    subjectId: crypto.randomUUID(),
    originalR2Key: 'photos/p.jpg',
    alteredR2Key: 'photos/p-touched.jpg',
    provider: 'openrouter',
    model: 'google/gemini-2.5-flash-image',
    technique: 'declutter',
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
  await db.insert(conversationReads).values({
    userId: u.id,
    conversationId: conv.id,
    lastReadAt: new Date('2026-08-01T12:00:00Z'),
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
  await db.insert(leadEvents).values({
    leadId: lead.id,
    actorUserId: u.id,
    kind: 'note',
    source: 'agent',
    body: 'Called about Palermo',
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
  await db.insert(availabilityOverrides).values({
    userId: u.id,
    localDate: '2026-07-20',
    kind: 'block',
    startMinute: 720,
    endMinute: 780,
    label: 'personal block',
  });
  const [calConn] = await db
    .insert(agentCalendarConnections)
    .values({
      userId: u.id,
      provider: 'google',
      accountEmail: 'agent@example.com',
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
    phoneNumberId: `pn_${rnd()}`,
    displayPhoneNumber: '+15551234567',
    webhookSecretEncrypted: webhookSecret,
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

  await db.insert(assistantEscalations).values({
    kind: 'sales',
    userId: u.id,
    issue: 'wants demo',
    contactEmail: 'prospect@example.com',
    contactName: 'Prospect',
    status: 'open',
  });

  return {
    userId: u.id,
    expectedMediaKeys,
    secretTokens: [
      accessToken,
      refreshToken,
      idToken,
      sessionToken,
      webhookSecret,
      conciergeToken,
      ownerToken,
    ],
  };
}

describe('exportUserData', () => {
  beforeEach(async () => {
    // Child-first cleanup for inventory surfaces (test DB is shared).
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
    await db.delete(viewings);
    await db.delete(leads);
    await db.delete(conversations);
    await db.delete(listingPhotos);
    await db.delete(listingEvents);
    await db.delete(listingImports);
    await db.delete(videos);
    await db.delete(listings);
    await db.delete(briefingSends);
    await db.delete(viewingFlowSessions);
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

  it('exports every inventory key, redacts secrets, and ships media as a manifest', async () => {
    process.env.R2_PUBLIC_BASE_URL = 'https://media.export-test.local';
    const seed = await seedMaximalUser();

    const body = await exportUserData(seed.userId);

    // Stable envelope.
    expect(body.schemaVersion).toBe(2);
    expect(body.exportedAt).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}Z$/,
    );

    // Grouped plan sections.
    for (const section of [
      'account',
      'listings',
      'conversations',
      'marketing',
      'assistants',
      'scheduling',
      'analytics',
    ] as const) {
      expect(body[section], `missing section ${section}`).toBeDefined();
    }

    // Every inventory exportKey is present and non-empty for the maximal seed.
    for (const entry of USER_DATA_INVENTORY) {
      expect(
        body,
        `missing inventory exportKey ${entry.exportKey}`,
      ).toHaveProperty(entry.exportKey);
      const value = body[entry.exportKey];
      if (Array.isArray(value)) {
        expect(
          value.length,
          `expected non-empty array for ${entry.exportKey}`,
        ).toBeGreaterThan(0);
      } else {
        expect(value, `expected non-null ${entry.exportKey}`).not.toBeNull();
        expect(value, `expected defined ${entry.exportKey}`).toBeDefined();
      }
    }

    // Assistant / support / marketing / ops coverage (named surfaces).
    expect(
      (body.opsAssistantThreads as unknown[]).length,
    ).toBeGreaterThan(0);
    expect(
      (body.opsAssistantMessages as unknown[]).length,
    ).toBeGreaterThan(0);
    expect(
      (body.assistantEscalations as unknown[]).length,
    ).toBeGreaterThan(0);
    expect((body.marketingPosts as unknown[]).length).toBeGreaterThan(0);
    expect((body.jobSteps as unknown[]).length).toBeGreaterThan(0);
    expect((body.briefingSends as unknown[]).length).toBeGreaterThan(0);

    // Buyer PII the agent owns is present.
    expect(JSON.stringify(body.viewings)).toContain('+5491155550000');

    // Secrets redacted — raw tokens never appear in the payload.
    const serialized = JSON.stringify(body);
    for (const secret of seed.secretTokens) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).not.toContain('webhookSecretEncrypted');
    expect(serialized).toContain('[redacted]');

    // Media manifest contains key+URL metadata, not binary bodies.
    expect(Array.isArray(body.mediaManifest)).toBe(true);
    const keys = body.mediaManifest.map((m) => m.key).sort();
    for (const expected of seed.expectedMediaKeys) {
      expect(keys, `missing media key ${expected}`).toContain(expected);
    }
    for (const entry of body.mediaManifest) {
      expect(entry.kind).toBeTruthy();
      expect(entry.key).toBeTruthy();
      expect(entry.url).toBe(
        `https://media.export-test.local/${entry.key
          .split('/')
          .map(encodeURIComponent)
          .join('/')}`,
      );
      // No binary blob fields.
      expect(entry).not.toHaveProperty('bytes');
      expect(entry).not.toHaveProperty('body');
      expect(entry).not.toHaveProperty('base64');
    }

    // ISO timestamps throughout (no raw Date objects after toJsonSafe).
    const rewalk = (v: unknown): void => {
      if (v instanceof Date) {
        throw new Error('raw Date leaked into export body');
      }
      if (Array.isArray(v)) {
        for (const item of v) rewalk(item);
        return;
      }
      if (v && typeof v === 'object') {
        for (const child of Object.values(v as Record<string, unknown>)) {
          rewalk(child);
        }
      }
    };
    rewalk(body);
  });

  it('buildExportFilename is versioned', () => {
    const name = buildExportFilename({
      slugOrUserId: 'agent-slug',
      exportedAt: new Date('2026-07-10T12:00:00.000Z'),
    });
    expect(name).toBe('reeltor-export-v2-agent-slug-2026-07-10.json');
  });

  it('inventoryExportKeys matches USER_DATA_INVENTORY', () => {
    expect(inventoryExportKeys()).toEqual(
      USER_DATA_INVENTORY.map((e) => e.exportKey),
    );
  });

  it('toJsonSafe converts Date and bigint', () => {
    const out = toJsonSafe({
      at: new Date('2026-01-01T00:00:00.000Z'),
      n: 10n,
    }) as { at: string; n: number };
    expect(out.at).toBe('2026-01-01T00:00:00.000Z');
    expect(out.n).toBe(10);
  });
});

// Type-level smoke: UserDataExportV2 schemaVersion is literal 2.
const _typeCheck: UserDataExportV2['schemaVersion'] = 2;
void _typeCheck;
