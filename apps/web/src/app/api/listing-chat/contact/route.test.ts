import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  agentProfile,
  conversations,
  createOrganization,
  db,
  leads,
  listings,
  messages,
  orgMembers,
  users,
} from '@reeltor/db';
import { ensureWebChatConversation } from '@reeltor/listings';
import type { NextRequest } from 'next/server';

vi.mock('@reeltor/storage-notify/notify', () => ({
  notifyLeadArrived: vi.fn(),
  notifyFirstLead: vi.fn(),
  notifyEscalation: vi.fn(),
}));
const rateLimitCounts = vi.hoisted(() => new Map<string, number>());
vi.mock('@/lib/rate-limit', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/rate-limit')>();
  return {
    ...actual,
    checkRateLimit: async (key: string, limit: number) => {
      const count = (rateLimitCounts.get(key) ?? 0) + 1;
      rateLimitCounts.set(key, count);
      return { allowed: count <= limit, count, retryAfter: 60 };
    },
  };
});

import { POST } from './route';
import { notifyEscalation, notifyLeadArrived } from '@reeltor/storage-notify/notify';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

const SESSION_ID = '11111111-2222-3333-4444-555555555555';

let nextTestIp = 0;
function buildRequest(body: Record<string, unknown>): NextRequest {
  nextTestIp += 1;
  return new Request('http://localhost/api/listing-chat/contact', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': `203.0.114.${(nextTestIp % 253) + 1}`,
    },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

async function seed(opts?: { market?: 'AR' | 'BR' | 'UAE' | 'US' }) {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed failed');
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'Marcos',
    market: opts?.market ?? 'AR',
    languages: ['es'],
  });
  const [listing] = await db
    .insert(listings)
    .values({
      userId: u.id,
      slug: 'my-listing',
      publicSlug: 'my-listing',
      status: 'active',
      isPublished: true,
      addressFull: '123 Main St',
    })
    .returning();
  const conv = await ensureWebChatConversation({
    agentUserId: u.id,
    listingId: listing!.id,
    sessionId: SESSION_ID,
  });
  // The escalated question the buyer asked before the capture card appeared.
  await db.insert(messages).values({
    conversationId: conv.id,
    direction: 'in',
    senderJid: conv.buyerJid,
    bodyText: 'hasta cuando podemos negociar?',
    aiMeta: { source: 'web_chat' },
  });
  return { userId: u.id, listingId: listing!.id, conversationId: conv.id };
}

describe('POST /api/listing-chat/contact', () => {
  beforeEach(async () => {
    await db.delete(messages);
    await db.delete(leads);
    await db.delete(conversations);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.delete(users);
    vi.mocked(notifyLeadArrived).mockClear();
    vi.mocked(notifyEscalation).mockClear();
    rateLimitCounts.clear();
  });

  it('promotes the conversation, forwards the pending question, and confirms in-chat', async () => {
    const { conversationId } = await seed();

    const res = await POST(
      buildRequest({
        sessionId: SESSION_ID,
        listingSlug: 'my-listing',
        name: 'Juan',
        phone: '11 5555 4444',
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(typeof body.reply).toBe('string');

    // Conversation visible (promoted) with the buyer's name.
    const [conv] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId));
    expect(conv!.pendingContact).toBe(false);
    expect(conv!.buyerName).toBe('Juan');
    // The agent is reminded of it while it stays open.
    expect(conv!.lastEscalatedAt).not.toBeNull();
    // No model here: nobody to keep asking.
    expect(body.reply).toMatch(/dejá más detalles por acá/);

    // Lead row carries the normalized AR phone (the WhatsApp '9' inserted).
    const leadRows = await db
      .select()
      .from(leads)
      .where(eq(leads.conversationId, conversationId));
    expect(leadRows).toHaveLength(1);
    expect((leadRows[0]!.preferences as Record<string, unknown>).phone).toBe(
      '+5491155554444',
    );

    // The agent email carries the buyer's ACTUAL question — no retyping.
    expect(notifyLeadArrived).toHaveBeenCalledOnce();
    expect(vi.mocked(notifyLeadArrived).mock.calls[0]![0]).toMatchObject({
      buyerName: 'Juan',
      bodyPreview: 'hasta cuando podemos negociar?',
    });

    // Confirmation persisted to the thread; canned text is never charged.
    const outs = await db
      .select()
      .from(messages)
      .where(eq(messages.direction, 'out'));
    expect(outs).toHaveLength(1);
  });

  it('keeps a teammate lead theirs but still shows the thread and details to the listing agent', async () => {
    const seeded = await seed();
    const { org } = await createOrganization({
      ownerUserId: seeded.userId,
      name: `Contact Collision ${rnd()}`,
    });
    const [other] = await db
      .insert(users)
      .values({ email: `${rnd()}@test.local` })
      .returning();
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: other!.id,
      role: 'agent',
    });
    await db.transaction(async (tx) => {
      await tx
        .update(listings)
        .set({ orgId: org.id })
        .where(eq(listings.id, seeded.listingId));
      await tx
        .update(conversations)
        .set({ orgId: org.id })
        .where(eq(conversations.id, seeded.conversationId));
    });
    await db.insert(leads).values({
      userId: other!.id,
      orgId: org.id,
      buyerJid: '5491155554444@s.whatsapp.net',
      preferences: {},
      state: 'qualified',
      lastUpdatedAt: new Date(),
    });

    const res = await POST(
      buildRequest({
        sessionId: SESSION_ID,
        listingId: seeded.listingId,
        listingSlug: 'my-listing',
        name: 'Juan',
        phone: '11 5555 4444',
      }),
    );

    expect(res.status).toBe(200);
    expect(notifyLeadArrived).toHaveBeenCalledOnce();
    const leadRows = await db.select().from(leads);
    expect(leadRows).toHaveLength(1);
    expect(leadRows[0]!.userId).toBe(other!.id);
    const inbound = await db
      .select({ bodyText: messages.bodyText })
      .from(messages)
      .where(eq(messages.direction, 'in'));
    expect(inbound.map((m) => m.bodyText)).toContain('Juan · +5491155554444');
    const [conversation] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, seeded.conversationId));
    expect(conversation).toMatchObject({
      pendingContact: false,
      buyerName: 'Juan',
    });
  });

  it('replaces a number picked up earlier with the one the buyer submits', async () => {
    const { conversationId } = await seed();
    const submit = (phone: string) =>
      POST(
        buildRequest({
          sessionId: SESSION_ID,
          listingSlug: 'my-listing',
          name: 'Juan',
          phone,
        }),
      );
    await submit('11 4444 0000');
    expect((await submit('11 5555 4444')).status).toBe(200);
    const leadRows = await db.select().from(leads);
    expect(leadRows).toHaveLength(1);
    expect(leadRows[0]).toMatchObject({
      conversationId,
      preferences: { phone: '+5491155554444' },
    });
    expect(notifyLeadArrived).toHaveBeenCalledTimes(1);
    expect(notifyEscalation).toHaveBeenCalledTimes(1);
    expect(vi.mocked(notifyEscalation).mock.calls[0]![0].note).toBe(
      'Juan · +5491155554444',
    );
    // The same number again is no news, and a second change waits for the hour.
    await submit('11 5555 4444');
    await submit('11 6666 4444');
    expect(notifyEscalation).toHaveBeenCalledTimes(1);
    // The chat counts corrections under the same key.
    expect(
      [...rateLimitCounts.keys()].filter((k) => k.startsWith('listing-chat-escalation-phone:')),
    ).toHaveLength(1);
  });

  it("reads a local number in the listing's market, then the agent's", async () => {
    const submit = (phone: string) =>
      POST(
        buildRequest({ sessionId: SESSION_ID, listingSlug: 'my-listing', name: 'Ana', phone }),
      );
    const { userId, listingId } = await seed({ market: 'AR' });
    await db.update(listings).set({ market: 'US' }).where(eq(listings.id, listingId));
    expect((await submit('305 555 1234')).status).toBe(200);
    expect((await db.select().from(leads))[0]!.preferences.phone).toBe('+13055551234');

    // An agent who never set a market.
    await db.update(agentProfile).set({ market: null }).where(eq(agentProfile.userId, userId));
    expect((await submit('305 555 1235')).status).toBe(200);
  });

  it('uses listingId as authority when Personal and Team listings share a workspace slug and session', async () => {
    const [personalUser, teamUser] = await db.insert(users).values([
      { email: `${rnd()}@test.local` },
      { email: `${rnd()}@test.local` },
    ]).returning();
    await db.insert(agentProfile).values([
      {
        userId: personalUser!.id,
        slug: `agent-${rnd()}`,
        displayName: 'Marcos',
        market: 'AR',
        languages: ['es'],
      },
      {
        userId: teamUser!.id,
        slug: `agent-${rnd()}`,
        displayName: 'Lucia',
        market: 'AR',
        languages: ['es'],
      },
    ]);
    const { org } = await createOrganization({
      ownerUserId: teamUser!.id,
      name: `Contact Scope Team ${rnd()}`,
    });
    const [personal] = await db.insert(listings).values({
      userId: personalUser!.id,
      slug: 'shared-contact-home',
      publicSlug: `personal-${rnd()}`,
      status: 'active',
      isPublished: true,
      addressFull: 'Personal Home',
    }).returning();
    const [team] = await db.insert(listings).values({
      userId: teamUser!.id,
      orgId: org.id,
      slug: 'shared-contact-home',
      publicSlug: `team-${rnd()}`,
      status: 'active',
      isPublished: true,
      addressFull: 'Team Home',
    }).returning();
    const seededConversations = await db.insert(conversations).values([
      {
        userId: personalUser!.id,
        listingId: personal!.id,
        buyerJid: `web:${SESSION_ID}`,
        channel: 'web' as const,
        pendingContact: true,
        mode: 'auto' as const,
      },
      {
        userId: teamUser!.id,
        orgId: org.id,
        listingId: team!.id,
        buyerJid: `web:${SESSION_ID}`,
        channel: 'web' as const,
        pendingContact: true,
        mode: 'auto' as const,
      },
    ]).returning();
    await db.insert(messages).values(seededConversations.map((conversation) => ({
      conversationId: conversation.id,
      direction: 'in' as const,
      senderJid: conversation.buyerJid,
      bodyText: 'Please contact me',
      aiMeta: { source: 'web_chat' },
    })));

    const res = await POST(buildRequest({
      sessionId: SESSION_ID,
      listingId: team!.id,
      listingSlug: personal!.publicSlug,
      name: 'Juan',
      phone: '11 5555 4444',
    }));

    expect(res.status).toBe(200);
    const [teamConv] = await db.select().from(conversations)
      .where(eq(conversations.id, seededConversations[1]!.id));
    const [personalConv] = await db.select().from(conversations)
      .where(eq(conversations.id, seededConversations[0]!.id));
    expect(teamConv?.pendingContact).toBe(false);
    expect(personalConv?.pendingContact).toBe(true);
  });

  it('uses listingId as authority when different agents share a workspace slug and session', async () => {
    const first = await seed();
    const [secondUser] = await db.insert(users)
      .values({ email: `${rnd()}@test.local` }).returning();
    await db.insert(agentProfile).values({
      userId: secondUser!.id,
      slug: `agent-${rnd()}`,
      displayName: 'Lucia',
      market: 'AR',
      languages: ['es'],
    });
    const [secondListing] = await db.insert(listings).values({
      userId: secondUser!.id,
      slug: 'my-listing',
      publicSlug: `second-${rnd()}`,
      status: 'active',
      isPublished: true,
      addressFull: 'Second Agent Home',
    }).returning();
    const [secondConv] = await db.insert(conversations).values({
      userId: secondUser!.id,
      listingId: secondListing!.id,
      buyerJid: `web:${SESSION_ID}`,
      channel: 'web',
      pendingContact: true,
      mode: 'auto',
    }).returning();
    await db.insert(messages).values({
      conversationId: secondConv!.id,
      direction: 'in',
      senderJid: secondConv!.buyerJid,
      bodyText: 'Please contact the second agent',
      aiMeta: { source: 'web_chat' },
    });

    const res = await POST(buildRequest({
      sessionId: SESSION_ID,
      listingId: secondListing!.id,
      listingSlug: 'my-listing',
      name: 'Juan',
      phone: '11 5555 4444',
    }));

    expect(res.status).toBe(200);
    const [promoted] = await db.select().from(conversations)
      .where(eq(conversations.id, secondConv!.id));
    const [untouched] = await db.select().from(conversations)
      .where(eq(conversations.id, first.conversationId));
    expect(promoted?.pendingContact).toBe(false);
    expect(untouched?.pendingContact).toBe(true);
  });

  it('is idempotent: a second submit changes nothing and does not re-notify', async () => {
    await seed();
    const submit = () =>
      POST(
        buildRequest({
          sessionId: SESSION_ID,
          listingSlug: 'my-listing',
          name: 'Juan',
          phone: '11 5555 4444',
        }),
      );

    expect((await submit()).status).toBe(200);
    vi.mocked(notifyLeadArrived).mockClear();
    expect((await submit()).status).toBe(200);
    expect(notifyLeadArrived).not.toHaveBeenCalled();
  });

  it('rejects an un-normalizable phone with 400 invalid_phone', async () => {
    await seed();
    const res = await POST(
      buildRequest({
        sessionId: SESSION_ID,
        listingSlug: 'my-listing',
        name: 'Juan',
        phone: 'not a phone',
      }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe('invalid_phone');
    expect(notifyLeadArrived).not.toHaveBeenCalled();
  });

  it('silently drops a honeypot submission: 200, but no lead, no email, never promoted', async () => {
    await seed();
    const res = await POST(
      buildRequest({
        sessionId: SESSION_ID,
        listingSlug: 'my-listing',
        name: 'Spammy McBot',
        phone: '11 5555 4444',
        hp: 'bot@spam.example',
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.reply).toBeUndefined();

    // Nothing persisted or promoted.
    expect(await db.select().from(leads)).toHaveLength(0);
    const outs = await db
      .select()
      .from(messages)
      .where(eq(messages.direction, 'out'));
    expect(outs).toHaveLength(0);
    const [conv] = await db.select().from(conversations);
    expect(conv!.pendingContact).toBe(true);
    expect(notifyLeadArrived).not.toHaveBeenCalled();
  });

  it('404s when the session never chatted (no conversation to promote)', async () => {
    await seed();
    const res = await POST(
      buildRequest({
        sessionId: '99999999-8888-7777-6666-555555555555',
        listingSlug: 'my-listing',
        name: 'Juan',
        phone: '11 5555 4444',
      }),
    );
    expect(res.status).toBe(404);
  });

  it('404s a stale session when it belongs to another selected listing', async () => {
    const { userId, conversationId } = await seed();
    const [otherListing] = await db
      .insert(listings)
      .values({
      userId,
      slug: 'another-listing',
        publicSlug: `another-${rnd()}`,
      status: 'active',
      isPublished: true,
      addressFull: '456 Other St',
      })
      .returning();

    const res = await POST(
      buildRequest({
        sessionId: SESSION_ID,
        listingId: otherListing!.id,
        listingSlug: 'another-listing',
        name: 'Juan',
        phone: '11 5555 4444',
      }),
    );

    expect(res.status).toBe(404);
    expect(await db.select().from(leads)).toHaveLength(0);
    const [unchanged] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId));
    expect(unchanged?.pendingContact).toBe(true);
  });

  // WC-a (L27): the contact-capture endpoint has the same sample gap as the
  // chat endpoint. A sample (fixture) listing must never spawn a real lead /
  // agent email — 404 it, promote nothing.
  it('refuses to promote a lead on a SAMPLE listing: 404, no lead, no email', async () => {
    const [u] = await db
      .insert(users)
      .values({ email: `${rnd()}@test.local` })
      .returning();
    if (!u) throw new Error('seed failed');
    await db.insert(agentProfile).values({
      userId: u.id,
      slug: `agent-${rnd()}`,
      displayName: 'Marcos',
      market: 'AR',
      languages: ['es'],
    });
    const [sample] = await db
      .insert(listings)
      .values({
        userId: u.id,
        slug: 'sample-listing-zzz999',
        status: 'active',
        isPublished: true,
        isSample: true,
        addressFull: '123 Demo St',
      })
      .returning();
    // A pending conversation exists on the sample (as if a chat had run) — the
    // listing-gate must still reject before any promotion.
    await db.insert(conversations).values({
      userId: u.id,
      listingId: sample!.id,
      buyerJid: `web:${SESSION_ID}`,
      channel: 'web',
      pendingContact: true,
      mode: 'auto',
      lastMessageAt: new Date(),
    });

    const res = await POST(
      buildRequest({
        sessionId: SESSION_ID,
        listingSlug: 'sample-listing-zzz999',
        name: 'Juan',
        phone: '11 5555 4444',
      }),
    );

    expect(res.status).toBe(404);
    expect(await db.select().from(leads)).toHaveLength(0);
    expect(notifyLeadArrived).not.toHaveBeenCalled();
    // Conversation untouched (still pending — never promoted).
    const [conv] = await db.select().from(conversations);
    expect(conv!.pendingContact).toBe(true);
  });

  // D2: an opted-out conversation must never be promoted to a lead or emailed.
  // A stale/forged capture-card POST against a session that typed STOP must be
  // refused — no lead, no notify, conversation untouched.
  it('refuses to promote an opted-out conversation (no lead, no email)', async () => {
    const { userId, conversationId } = await seed();
    // The buyer opted out after chatting; the chat route marked it terminal.
    await db
      .update(conversations)
      .set({ mode: 'opted_out' })
      .where(eq(conversations.id, conversationId));

    const res = await POST(
      buildRequest({
        sessionId: SESSION_ID,
        listingSlug: 'my-listing',
        name: 'Juan',
        phone: '11 5555 4444',
      }),
    );

    // 200 so the widget shows a benign confirmation, but nothing is promoted.
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.optedOut).toBe(true);

    // No lead created, no email, conversation still pending + opted out.
    expect(
      await db
        .select()
        .from(leads)
        .where(eq(leads.conversationId, conversationId)),
    ).toHaveLength(0);
    expect(notifyLeadArrived).not.toHaveBeenCalled();
    const [conv] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId));
    expect(conv!.pendingContact).toBe(true);
    expect(conv!.buyerName).toBeNull();
    expect(conv!.mode).toBe('opted_out');
  });

  it('refuses to promote a conversation that has no inbound message', async () => {
    const [u] = await db
      .insert(users)
      .values({ email: `${rnd()}@test.local` })
      .returning();
    if (!u) throw new Error('seed failed');
    const userId = u.id;
    await db.insert(agentProfile).values({
      userId,
      slug: `agent-${rnd()}`,
      displayName: 'Marcos',
      market: 'AR',
      languages: ['es'],
    });
    const [listing] = await db
      .insert(listings)
      .values({
        userId,
        slug: 'contact-guard',
        status: 'active',
        isPublished: true,
        addressFull: '123 Main St',
      })
      .returning();
    const sessionId = '12121212-3434-5656-7878-909090909090';
    // A bare conversation with zero messages (the artifact a bypass would try to use).
    await db.insert(conversations).values({
      userId,
      listingId: listing!.id,
      buyerJid: `web:${sessionId}`,
      channel: 'web',
      pendingContact: true,
      mode: 'auto',
    });
    const res = await POST(
      buildRequest({
        sessionId,
        listingSlug: 'contact-guard',
        name: 'Bot',
        phone: '+5491140000000',
      }),
    );
    expect(res.status).toBe(404);
  });

  it('confirms in the page language when the conversation has no locale yet', async () => {
    await seed();
    const res = await POST(
      buildRequest({
        sessionId: SESSION_ID,
        listingSlug: 'my-listing',
        name: 'Juan',
        phone: '11 5555 4444',
        locale: 'en',
      }),
    );
    expect(((await res.json()) as { reply: string }).reply).toMatch(/^Done!/);
    // The notices of a later visit are written in it.
    expect((await db.select().from(conversations))[0]!.buyerLocale).toBe('en');
  });
});
