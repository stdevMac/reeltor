// Things that touch the same team buyer at the same moment, from different
// agents, through the real routes and functions. None may deadlock.
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import {
  agentProfile,
  assignRoundRobin,
  availabilityWindows,
  conversations,
  db,
  leads,
  listings,
  mergeConversations,
  mergeLeads,
  offboardOrganizationMember,
  organizations,
  orgMembers,
  reassignLead,
  users,
  viewings,
  type User,
} from '@reeltor/db';
import { computeOpenSlots } from '@reeltor/scheduling';
import {
  createContactConversation,
  ensureWebChatConversation,
  promoteWebChatConversation,
} from '@reeltor/listings';

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => null,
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
}));

import { POST as book } from '../src/app/api/listings/[id]/viewings/route';
import { POST as askForVisit } from '../src/app/api/listings/[id]/viewing-request/route';
import { deleteAccount } from '../src/lib/account-deletion';
import { cancelListingViewingsAndNotify } from '../src/lib/cancel-listing-viewings';
import { upsertLead } from '../src/lib/leads';
import { pauseAllAutoConversations, resumeAllPausedConversations } from '../src/lib/threads';

const ROUNDS = 50;
const orgId = randomUUID();
const people: User[] = [];
const homes: { id: string; userId: string; slug: string }[] = [];

async function seedAgent(role: 'manager' | 'agent') {
  const [user] = await db
    .insert(users)
    .values({ email: `lock-${randomUUID()}@test.local`, name: role, locale: 'en' })
    .returning();
  await db
    .insert(agentProfile)
    .values({ userId: user!.id, slug: `lock-${user!.id}`, displayName: role, timezone: 'UTC' });
  await db.insert(availabilityWindows).values(
    [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      userId: user!.id,
      weekday,
      startMinute: 0,
      endMinute: 1440,
    })),
  );
  if (people.length === 0) {
    await db
      .insert(organizations)
      .values({ id: orgId, ownerUserId: user!.id, name: 'Locks', slug: `lock-${orgId}` });
  }
  await db.insert(orgMembers).values({ orgId, userId: user!.id, role });
  await db.update(users).set({ activeOrgId: orgId }).where(eq(users.id, user!.id));
  const slug = `lock-home-${randomUUID()}`;
  const [home] = await db
    .insert(listings)
    .values({
      userId: user!.id,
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
  homes.push({ id: home!.id, userId: user!.id, slug: `lock-${user!.id}` });
  people.push(user!);
  return user!;
}

beforeAll(async () => {
  for (const role of ['manager', 'agent', 'agent'] as const) await seedAgent(role);
});

afterAll(async () => {
  const ids = people.map((p) => p.id);
  await db.update(users).set({ activeOrgId: null }).where(inArray(users.id, ids));
  for (const table of [viewings, leads, conversations, listings]) {
    await db.delete(table).where(eq(table.orgId, orgId));
  }
  await db.delete(orgMembers).where(eq(orgMembers.orgId, orgId));
  await db.delete(organizations).where(eq(organizations.id, orgId));
  await db.delete(users).where(inArray(users.id, ids));
});

const post = (body: object) =>
  new Request('http://localhost/api', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;

const isDeadlock = (err: unknown): boolean =>
  err instanceof Error &&
  ((err as { code?: string }).code === '40P01' ||
    /deadlock detected/.test(err.message) ||
    isDeadlock(err.cause));

it(`${ROUNDS} crossed rounds over the same buyers end without a deadlock`, async () => {
  const slots = new Map<string, Date[]>();
  for (const home of homes) {
    slots.set(
      home.id,
      (await computeOpenSlots(home.userId, { workspaceOrgId: orgId })).map((s) => s.startUtc),
    );
  }
  const deadlocks: string[] = [];
  const done = new Map<string, number>();

  for (let round = 0; round < ROUNDS; round++) {
    const phones = [0, 1].map((n) => `+1305${String(6_000_000 + round * 2 + n)}`);
    const jid = (phone: string) => `${phone.slice(1)}@s.whatsapp.net`;
    // Two buyers, each with one agent, a WhatsApp thread, a web chat and leads.
    const buyers = await Promise.all(
      phones.map(async (phone, n) => {
        const agent = people[1 + ((round + n) % 2)]!;
        const home = homes.find((h) => h.userId === agent.id)!;
        const [thread] = await db
          .insert(conversations)
          .values({ userId: agent.id, orgId, listingId: home.id, buyerJid: jid(phone) })
          .returning();
        const [bsuid] = await db
          .insert(conversations)
          .values({ userId: agent.id, orgId, buyerJid: `${randomUUID()}@bsuid.kapso` })
          .returning();
        const [lead] = await db
          .insert(leads)
          .values({ userId: agent.id, orgId, conversationId: thread!.id, buyerJid: jid(phone) })
          .returning();
        const [second] = await db
          .insert(leads)
          .values({
            userId: agent.id,
            orgId,
            conversationId: bsuid!.id,
            buyerJid: bsuid!.buyerJid,
          })
          .returning();
        const web = await ensureWebChatConversation({
          agentUserId: agent.id,
          listingId: home.id,
          sessionId: randomUUID(),
        });
        return { phone, agent, home, thread: thread!, bsuid: bsuid!, lead: lead!, second: second!, web };
      }),
    );
    const [leaver] = [people[1 + (round % 2)]!];

    const work: [string, () => Promise<unknown>][] = buyers.flatMap((b, n) => {
      const other = buyers[1 - n]!;
      const params = { params: Promise.resolve({ id: other.home.id }) };
      const startAt = slots.get(other.home.id)![round + 1];
      return [
        [
          'book',
          async () => {
            const res = await book(
              post({ name: 'Carla', whatsapp: b.phone, startAt: startAt?.toISOString(), locale: 'en' }),
              params,
            );
            if (res.status >= 500) throw new Error(await res.text());
          },
        ],
        [
          'viewing request',
          () =>
            askForVisit(
              post({ name: 'Carla', phone: b.phone, preferredTime: 'tomorrow', locale: 'en' }),
              params,
            ),
        ],
        [
          'contact',
          () =>
            createContactConversation({
              agentSlug: b.home.slug,
              listingId: b.home.id,
              buyerName: 'Carla',
              buyerPhoneE164: b.phone,
              bodyText: 'Hi',
            } as never),
        ],
        [
          'web chat contact',
          () =>
            promoteWebChatConversation({
              conversationId: b.web.id,
              name: 'Carla',
              phoneE164: b.phone,
            }),
        ],
        ['assign', () => reassignLead({ orgId, leadId: b.lead.id, toUserId: other.agent.id })],
        ['round robin', () => assignRoundRobin({ orgId, leadId: b.second.id })],
        [
          'merge leads',
          () =>
            mergeLeads({
              survivorId: n ? b.lead.id : b.second.id,
              mergedId: n ? b.second.id : b.lead.id,
              actorUserId: people[0]!.id,
            }),
        ],
        [
          'merge threads',
          () =>
            mergeConversations({
              survivorId: b.thread.id,
              mergedId: b.bsuid.id,
              actorUserId: people[0]!.id,
            }),
        ],
        [
          'lead details',
          () =>
            upsertLead({
              userId: b.agent.id,
              conversationId: b.thread.id,
              buyerJid: b.thread.buyerJid,
              preferences: {},
              state: 'soft',
            } as never),
        ],
        ['pause', () => pauseAllAutoConversations(b.agent.id)],
        ['resume', () => resumeAllPausedConversations(b.agent.id)],
        [
          'listing off',
          () => cancelListingViewingsAndNotify({ userId: b.home.userId, listingId: b.home.id }),
        ],
      ] as [string, () => Promise<unknown>][];
    });
    // Now and then someone goes, by either door, while all that is going on.
    if (round % 10 === 9) {
      work.push([
        'offboard',
        () =>
          offboardOrganizationMember({
            orgId,
            memberUserId: leaver.id,
            actorUserId: people[0]!.id,
            targetUserId: people.find((p) => p !== leaver && p !== people[0])!.id,
          }),
      ]);
    } else if (round % 10 === 4) {
      work.push(['delete account', () => deleteAccount(leaver.id)]);
    }

    // A different order each round, all at once.
    const order = work.map((item, i) => [(i * 7 + round * 5) % work.length, item] as const);
    await Promise.all(
      order
        .sort((a, b) => a[0] - b[0])
        .map(async ([, [name, run]]) => {
          try {
            await run();
            done.set(name, (done.get(name) ?? 0) + 1);
          } catch (err) {
            if (isDeadlock(err)) deadlocks.push(`${round}: ${name}`);
            // Anything else is one of them politely refusing: the lead was just
            // merged, moved or deleted.
          }
        }),
    );

    // One agent per person afterwards, whatever order it all happened in.
    const open = await db
      .select({ lead: leads.userId, thread: conversations.userId })
      .from(leads)
      .innerJoin(conversations, eq(conversations.id, leads.conversationId))
      .where(and(eq(leads.orgId, orgId), isNull(leads.mergedIntoLeadId)));
    expect(open.filter((row) => row.lead !== row.thread)).toEqual([]);

    if (round % 5 === 4) {
      // Whoever left is replaced, with a listing and free slots of their own.
      const at = people.indexOf(leaver);
      await seedAgent('agent');
      people[at] = people.pop()!;
      homes[at] = homes.pop()!;
      slots.set(
        homes[at]!.id,
        (await computeOpenSlots(homes[at]!.userId, { workspaceOrgId: orgId })).map((s) => s.startUtc),
      );
    }
  }
  expect(deadlocks).toEqual([]);
  // Every kind of work got through at least once, so the race was real.
  expect(done.size).toBe(14);
}, 300_000);
