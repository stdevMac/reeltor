// Every way a buyer changes hands in a team × what happens to them next, through
// the public routes and the queries behind the pages.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { FakeLlmClient } from '@reeltor/conversation';
import {
  agentProfile,
  assignRoundRobin,
  availabilityWindows,
  conversations,
  db,
  jobOutbox,
  leads,
  listings,
  markWaConnected,
  mergeLeads,
  messages,
  offboardOrganizationMember,
  organizations,
  orgMembers,
  reassignLead,
  reassignListing,
  resolveWorkspaceScope,
  users,
  viewings,
  type User,
} from '@reeltor/db';

const session = vi.hoisted(() => ({ user: null as unknown }));
vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => session.user,
  ensureUserCached: async () => session.user,
  UnauthenticatedError: class UnauthenticatedError extends Error {},
}));
vi.mock('@/lib/rate-limit', async (original) => ({
  ...(await original<typeof import('../src/lib/rate-limit')>()),
  checkRateLimit: async () => ({ allowed: true, count: 1, retryAfter: 0 }),
}));
vi.mock('@/lib/captcha', () => ({ verifyCaptcha: async () => true }));
vi.mock('@reeltor/storage-notify/notify', async (original) => ({
  ...(await original<typeof import('@reeltor/storage-notify/notify')>()),
  notifyLeadArrived: vi.fn(async () => ({ sent: true })),
  notifyFirstLead: vi.fn(async () => ({ sent: true })),
  notifyEscalation: vi.fn(async () => ({ sent: true })),
}));
vi.mock('@reeltor/messaging', async (original) => ({
  ...(await original<typeof import('@reeltor/messaging')>()),
  isRunnerLive: async () => true,
}));

import { POST as chat, __setLlmFactoryForTests } from '../src/app/api/listing-chat/route';
import { POST as leaveContact } from '../src/app/api/listing-chat/contact/route';
import { POST as book } from '../src/app/api/listings/[id]/viewings/route';
import { POST as replyFromInbox } from '../src/app/api/inbox/reply/route';
import { POST as decide } from '../src/app/api/viewings/[id]/route';
import { deleteAccount } from '../src/lib/account-deletion';
import { exportUserData } from '../src/lib/export-user-data';
import { deleteLead, getLead, queryLeads } from '../src/lib/leads';
import { searchWorkspace } from '../src/lib/search';
import { loadAgenda } from '../src/lib/agenda';
import { getDashboardData } from '../src/lib/dashboard';
import { getConversationWithMessages, listConversationsForAgent } from '../src/lib/threads';
import { computeOpenSlots } from '@reeltor/scheduling';
import { notifyEscalation, notifyLeadArrived } from '@reeltor/storage-notify/notify';

const PHONE = '+13055551234';
const JID = '13055551234@s.whatsapp.net';
let boss: User;
let ana: User;
let beto: User;
let viewer: User;
let orgId: string;
let slug: string;
let listingId: string;
let chatSession: string;
const userIds: string[] = [];

async function seedUser(name: string): Promise<User> {
  const [user] = await db
    .insert(users)
    .values({ email: `${name}-${randomUUID()}@test.local`, name, locale: 'en' })
    .returning();
  userIds.push(user!.id);
  await db.insert(agentProfile).values({
    userId: user!.id,
    slug: `ho-${randomUUID()}`,
    displayName: name,
    timezone: 'UTC',
    languages: ['en'],
  });
  await db.insert(availabilityWindows).values(
    [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      userId: user!.id,
      weekday,
      startMinute: 0,
      endMinute: 1440,
    })),
  );
  return user!;
}

beforeEach(async () => {
  vi.stubEnv('WA_TRANSPORT', 'evolution');
  [boss, ana, beto, viewer] = [
    await seedUser('Boss'),
    await seedUser('Ana'),
    await seedUser('Beto'),
    await seedUser('Viewer'),
  ];
  orgId = randomUUID();
  await db.insert(organizations).values({
    id: orgId,
    ownerUserId: boss.id,
    name: 'Team',
    slug: `ho-${orgId}`,
  });
  await db.insert(orgMembers).values([
    // Out of the rotation, so round robin always finds Beto.
    { orgId, userId: boss.id, role: 'manager', acceptingLeads: false },
    { orgId, userId: ana.id, role: 'agent', acceptingLeads: false },
    { orgId, userId: beto.id, role: 'agent' },
    { orgId, userId: viewer.id, role: 'viewer' },
  ]);
  await db.update(users).set({ activeOrgId: orgId }).where(inArray(users.id, userIds));
  slug = `home-${randomUUID()}`;
  chatSession = randomUUID();
  const [listing] = await db
    .insert(listings)
    .values({
      userId: ana.id,
      orgId,
      slug,
      publicSlug: slug,
      status: 'active',
      isPublished: true,
      acceptsViewings: true,
      addressFull: '77 Secret St',
      addressPublicPart: 'Palermo',
      market: 'US',
    })
    .returning();
  listingId = listing!.id;
  __setLlmFactoryForTests(
    () =>
      new FakeLlmClient(
        JSON.stringify({ answer: 'It is.', confidence: 0.95, mustEscalate: false, escalationReason: null }),
      ),
  );
  vi.mocked(notifyEscalation).mockClear();
  vi.mocked(notifyLeadArrived).mockClear();
});

afterEach(async () => {
  __setLlmFactoryForTests(null as never);
  await db.update(users).set({ activeOrgId: null }).where(inArray(users.id, userIds));
  for (const table of [viewings, leads, conversations, listings]) {
    await db.delete(table).where(eq(table.orgId, orgId));
  }
  await db.delete(orgMembers).where(eq(orgMembers.orgId, orgId));
  await db.delete(organizations).where(eq(organizations.id, orgId));
  await db.delete(users).where(inArray(users.id, userIds));
  userIds.length = 0;
});

const post = (body: object) =>
  new Request('http://localhost/api', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
async function say(message: string) {
  const res = await chat(
    post({ sessionId: chatSession, listingSlug: slug, message, locale: 'en' }),
  );
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}
const thread = async () => {
  const [row] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.orgId, orgId), eq(conversations.buyerJid, `web:${chatSession}`)));
  return row!;
};
const openLead = async () => {
  const rows = await db.select().from(leads).where(eq(leads.orgId, orgId));
  return rows.find((l) => l.mergedIntoLeadId === null)!;
};
const said = async (direction: 'in' | 'out') =>
  (
    await db
      .select({ text: messages.bodyText })
      .from(messages)
      .where(and(eq(messages.conversationId, (await thread()).id), eq(messages.direction, direction)))
  ).map((m) => m.text);
const emailed = () =>
  [...vi.mocked(notifyEscalation).mock.calls, ...vi.mocked(notifyLeadArrived).mock.calls].map(
    ([mail]) => (mail as { to: string }).to,
  );

/** Carla asks Ana about her listing and leaves a number. */
async function meetAna() {
  await say('Hello, is it available?');
  const res = await leaveContact(
    post({ sessionId: chatSession, listingSlug: slug, name: 'Carla Ruiz', phone: PHONE, locale: 'en' }),
  );
  expect(res.status).toBe(200);
  expect((await thread()).userId).toBe(ana.id);
  vi.mocked(notifyEscalation).mockClear();
  vi.mocked(notifyLeadArrived).mockClear();
}

const HAND_OVERS: Record<string, () => Promise<unknown>> = {
  assign: async () =>
    reassignLead({ orgId, leadId: (await openLead()).id, toUserId: beto.id }),
  'round robin': async () => assignRoundRobin({ orgId, leadId: (await openLead()).id }),
  'listing reassigned': () => reassignListing({ orgId, listingId, toUserId: beto.id }),
  offboarding: () =>
    offboardOrganizationMember({
      orgId,
      memberUserId: ana.id,
      actorUserId: boss.id,
      targetUserId: beto.id,
    }),
  'merged into a lead of the new agent': async () => {
    const met = await openLead();
    const [known] = await db
      .insert(leads)
      .values({ userId: beto.id, orgId, buyerJid: '13055559999@s.whatsapp.net' })
      .returning();
    await mergeLeads({
      survivorId: known!.id,
      mergedId: met.id,
      actorUserId: boss.id,
    });
  },
};

describe.each(Object.entries(HAND_OVERS))('after: %s', (kind, handOver) => {
  const listingMoved = kind === 'listing reassigned' || kind === 'offboarding';
  beforeEach(async () => {
    await meetAna();
    await handOver();
  });

  it('shows the buyer to the new agent and the manager, not to the previous one', async () => {
    const { id } = await thread();
    const sees = async (user: User) => ({
      inbox: (await listConversationsForAgent(user.id)).map((c) => c.id).includes(id),
      open: (await getConversationWithMessages(user.id, id)) !== null,
      search: (await searchWorkspace(user.id, 'Carla')).some((hit) => hit.id === id),
      lead: (await getLead(user.id, (await openLead()).id)) != null,
    });
    const everything = { inbox: true, open: true, search: true, lead: true };
    expect(await sees(beto)).toEqual(everything);
    expect(await sees(boss)).toEqual(everything);
    expect(await sees(viewer)).toEqual(everything);
    expect(await sees(ana)).toEqual({ inbox: false, open: false, search: false, lead: false });
    const [row] = await listConversationsForAgent(beto.id);
    expect(row!.listingSlug).toBe(slug);
    const listed = await queryLeads(beto.id, { q: '', filters: {}, sort: 'recent', cursor: null } as never);
    expect(listed.rows).toHaveLength(1);
  });

  it('answers the visitor once, in the same chat, about the same listing', async () => {
    const before = await said('out');
    const reply = await say('Does it have a balcony?');
    expect(JSON.stringify(reply)).toContain('It is.');
    expect(await said('out')).toHaveLength(before.length + 1);
    expect(await thread()).toMatchObject({ userId: beto.id, listingId });
    expect((await openLead()).userId).toBe(beto.id);
  });

  it('tells the new agent when the buyer needs a person', async () => {
    __setLlmFactoryForTests(
      () =>
        new FakeLlmClient(
          JSON.stringify({ answer: '', confidence: 0.1, mustEscalate: true, escalationReason: 'unknown' }),
        ),
    );
    await say('Can I talk to a human please?');
    expect(emailed()).toContain(beto.email);
    expect(emailed()).not.toContain(ana.email);
  });

  it('takes the contact form again without losing or doubling the buyer', async () => {
    const res = await leaveContact(
      post({ sessionId: chatSession, listingSlug: slug, name: 'Carla Ruiz', phone: PHONE, locale: 'en' }),
    );
    expect(res.status).toBe(200);
    expect(emailed()).not.toContain(ana.email);
    const people = await db.select().from(leads).where(eq(leads.orgId, orgId));
    expect(people.filter((l) => l.mergedIntoLeadId === null)).toHaveLength(1);
    expect(new Set(people.map((l) => l.userId))).toEqual(new Set([beto.id]));
  });

  it('books on the calendar of the listing’s agent, in the thread of the new one', async () => {
    const holder = listingMoved ? beto : ana;
    const [slot] = await computeOpenSlots(holder.id);
    const res = await book(
      post({ name: 'Carla Ruiz', whatsapp: PHONE, startAt: slot!.startUtc.toISOString(), locale: 'en' }),
      { params: Promise.resolve({ id: listingId }) },
    );
    expect(res.status).toBeLessThan(300);
    const [visit] = await db.select().from(viewings).where(eq(viewings.orgId, orgId));
    expect(visit!.userId).toBe(holder.id);
    const [conv] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, visit!.conversationId!));
    expect(conv!.userId).toBe(beto.id);

    // The visit's agent finds it on their agenda, with a way into the thread
    // only when they may open it.
    const window = {
      start: new Date(visit!.startAt.getTime() - 1),
      end: new Date(visit!.startAt.getTime() + 1),
    };
    const shown = async (user: User) =>
      (await loadAgenda(await resolveWorkspaceScope(user.id), window as never)).map(
        (v) => v.conversationId,
      );
    expect(await shown(holder)).toEqual([listingMoved ? conv!.id : null]);
    expect(await shown(boss)).toEqual([conv!.id]);
    const [asked] = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.dedupeKey, `viewing-request_${visit!.id}`));
    const link = `/en/app/agenda?anchor=${visit!.startAt.toISOString()}`;
    expect(asked!.payload).toMatchObject({
      notification: { inboxUrl: expect.stringContaining(link) },
      email: { inboxHref: expect.stringContaining(link) },
    });
    const now = new Date(Date.now() + 60_000);
    await db
      .update(viewings)
      .set({ startAt: now, endAt: new Date(now.getTime() + 60_000) })
      .where(eq(viewings.id, visit!.id));
    const today = (await getDashboardData(holder.id, 'UTC')).today as unknown;
    expect(JSON.stringify(today)).toContain(visit!.id);
    expect(JSON.stringify(today).includes(conv!.id)).toBe(listingMoved);

    // Only the agent of the calendar decides, and the buyer hears it once.
    await db.update(viewings).set({ status: 'pending' }).where(eq(viewings.id, visit!.id));
    const approveAs = async (user: User) => {
      session.user = user;
      const answer = await decide(post({ action: 'approve' }), {
        params: Promise.resolve({ id: visit!.id }),
      });
      return answer.status;
    };
    expect(await approveAs(listingMoved ? ana : beto)).not.toBe(200);
    expect(await approveAs(holder)).toBe(200);
    const notices = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.dedupeKey, `viewing-decision_${visit!.id}_confirmed`));
    expect(notices).toHaveLength(1);
    expect(notices[0]!.payload).toMatchObject({
      notification: { conversationId: conv!.id },
    });
  });

  it('survives the listing being deleted', async () => {
    await db.delete(listings).where(eq(listings.id, listingId));
    expect(await thread()).toMatchObject({ userId: beto.id, listingId: null });
    expect((await listConversationsForAgent(beto.id)).map((c) => c.id)).toEqual([
      (await thread()).id,
    ]);
  });

  it('lets only the new agent answer from the inbox', async () => {
    const { id } = await thread();
    session.user = ana;
    expect((await replyFromInbox(post({ conversationId: id, text: 'from Ana' }))).status).toBe(404);
    session.user = beto;
    expect((await replyFromInbox(post({ conversationId: id, text: 'from Beto' }))).status).toBe(200);
    expect(await said('out')).toContain('from Beto');
    expect(await said('out')).not.toContain('from Ana');
  });

  it('exports and deletes the buyer with the new agent', async () => {
    const { id } = await thread();
    const lead = await openLead();
    const text = JSON.stringify(await exportUserData(beto.id));
    expect(text).toContain(id);
    expect(JSON.stringify(await exportUserData(ana.id))).not.toContain(id);
    await deleteLead(ana.id, lead.id);
    expect(await openLead()).toBeDefined();
    await deleteLead(beto.id, lead.id);
    expect(await db.select().from(leads).where(eq(leads.orgId, orgId))).toEqual([]);
  });

  it('survives the previous agent deleting their account', async () => {
    expect(await deleteAccount(ana.id)).toEqual({ ok: true });
    expect((await thread()).userId).toBe(beto.id);
    expect((await openLead()).userId).toBe(beto.id);
    expect(JSON.stringify(await say('Still there?'))).toContain('It is.');
  });

  it('goes back to the owner when the new agent deletes theirs', async () => {
    expect(await deleteAccount(beto.id)).toEqual({ ok: true });
    expect((await thread()).userId).toBe(boss.id);
    expect((await openLead()).userId).toBe(boss.id);
  });
});

it('replies on WhatsApp through the number the buyer wrote to', async () => {
  vi.stubEnv('WA_TRANSPORT', 'evolution');
  vi.stubEnv('EVOLUTION_API_URL', 'http://evolution.test');
  vi.stubEnv('EVOLUTION_API_KEY', 'k');
  await markWaConnected(ana.id, '13050000001@s.whatsapp.net', 'evolution');
  const [conv] = await db
    .insert(conversations)
    .values({ userId: ana.id, orgId, listingId, buyerJid: JID, buyerName: 'Carla' })
    .returning();
  await db.insert(messages).values({
    conversationId: conv!.id,
    direction: 'in',
    bodyText: 'Hi',
    aiMeta: { receivedBy: ana.id },
  });
  const [lead] = await db
    .insert(leads)
    .values({ userId: ana.id, orgId, buyerJid: JID, conversationId: conv!.id })
    .returning();
  await reassignLead({ orgId, leadId: lead!.id, toUserId: beto.id });

  // Beto has no WhatsApp of their own.
  session.user = beto;
  const res = await replyFromInbox(post({ conversationId: conv!.id, text: 'Hello from Beto' }));
  expect(res.status).toBe(200);
  const [row] = await db
    .select()
    .from(messages)
    .where(and(eq(messages.conversationId, conv!.id), eq(messages.direction, 'out')));
  expect(row!.senderJid).toBe('13050000001@s.whatsapp.net');
});

it('tells the buyer of a visit cancelled because its agent deleted their account', async () => {
  const startAt = new Date(Date.now() + 86_400_000);
  const times = { startAt, endAt: new Date(startAt.getTime() + 1_800_000) };
  await db.insert(viewings).values({
    userId: boss.id, orgId, listingId, status: 'confirmed', source: 'public_page', ...times,
  });
  const [lost] = await db
    .insert(viewings)
    .values({ userId: ana.id, orgId, listingId, status: 'confirmed', source: 'public_page', ...times })
    .returning();
  expect(await deleteAccount(ana.id)).toEqual({ ok: true });
  const notices = await db
    .select()
    .from(jobOutbox)
    .where(eq(jobOutbox.dedupeKey, `viewing-decision_${lost!.id}_cancelled`));
  expect(notices).toHaveLength(1);
  expect(notices[0]!.payload).toMatchObject({
    notification: { userId: boss.id, decision: 'cancelled' },
  });
});
