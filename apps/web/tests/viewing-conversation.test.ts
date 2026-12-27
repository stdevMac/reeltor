/**
 * Personal conversations are unique per user+buyer; Team conversations are
 * unique org-wide. ON CONFLICT + re-select yields one assigned thread without
 * treating another Team member's row as mutation authority.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import {
  AssignedRecordCollisionError,
  conversations,
  createOrganization,
  db,
  leads,
  listingImports,
  listings,
  lockWorkspaceTransition,
  organizations,
  orgInvitations,
  orgMembers,
  users,
  viewings,
} from '@reeltor/db';
import { findOrCreateConversation } from '../src/lib/viewing-conversation';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedUser(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}

async function holdTeamTransition(userId: string, listingId: string) {
  const orgId = randomUUID();
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let ready!: (pid: number) => void;
  const acquired = new Promise<number>((resolve) => {
    ready = resolve;
  });
  const done = db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, userId);
    const [session] = await tx.execute<{ pid: number }>(
      sql`SELECT pg_backend_pid() AS pid`,
    );
    await tx.insert(organizations).values({
      id: orgId,
      ownerUserId: userId,
      name: 'Viewing transition',
      slug: `viewing-transition-${orgId}`,
    });
    await tx.insert(orgMembers).values({
      orgId,
      userId,
      role: 'manager',
      status: 'active',
    });
    await tx
      .update(users)
      .set({ activeOrgId: orgId })
      .where(eq(users.id, userId));
    await tx.update(listings).set({ orgId }).where(eq(listings.id, listingId));
    ready(session!.pid);
    await released;
  });
  return { orgId, pid: await acquired, release, done: () => done };
}

async function waitUntilBlockedBy(blockerPid: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const blocked = await db.execute<{ pid: number }>(sql`
      SELECT pid
      FROM pg_stat_activity
      WHERE ${blockerPid} = ANY(pg_blocking_pids(pid))
    `);
    if (blocked.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for a session blocked by ${blockerPid}`);
}

describe('findOrCreateConversation', () => {
  beforeEach(async () => {
    await db.delete(viewings);
    await db.delete(leads);
    await db.delete(conversations);
    await db.delete(listingImports);
    await db.delete(listings);
    await db.delete(orgInvitations);
    await db.update(users).set({ activeOrgId: null });
    await db.delete(orgMembers);
    await db.delete(organizations);
    await db.delete(users);
  });

  it('returns the same conversation on a repeat call (find path)', async () => {
    const userId = await seedUser();
    const args = {
      userId,
      listingId: null,
      buyerE164: '+5491100000001',
      buyerName: 'X',
    };
    const first = await findOrCreateConversation(args);
    const second = await findOrCreateConversation(args);
    expect(second.conversationId).toBe(first.conversationId);
  });

  it('uses the selected Team for a standalone conversation', async () => {
    const userId = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: userId,
      name: 'Standalone conversation Team',
    });

    const result = await findOrCreateConversation({
      userId,
      listingId: null,
      buyerE164: '+5491100000055',
      buyerName: 'Buyer',
    });
    const [conversation] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, result.conversationId));

    expect(conversation?.orgId).toBe(org.id);
  });

  it('derives a new conversation from the listing after a Team transition', async () => {
    const userId = await seedUser();
    const [listing] = await db
      .insert(listings)
      .values({
        userId,
        slug: `viewing-${rnd()}`,
        addressFull: 'Transition St',
      })
      .returning();
    if (!listing) throw new Error('listing seed failed');
    const transition = await holdTeamTransition(userId, listing.id);

    const create = findOrCreateConversation({
      userId,
      listingId: listing.id,
      buyerE164: '+5491100000044',
      buyerName: 'Buyer',
    });
    try {
      await waitUntilBlockedBy(transition.pid);
    } finally {
      transition.release();
      await transition.done();
    }
    const result = await create;
    const [conversation] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, result.conversationId));

    expect(conversation?.orgId).toBe(transition.orgId);
  });

  it('returns one conversation under a concurrent race (ON CONFLICT path)', async () => {
    const userId = await seedUser();
    const args = {
      userId,
      listingId: null,
      buyerE164: '+5491100000000',
      buyerName: 'X',
    };
    const [a, b] = await Promise.all([
      findOrCreateConversation(args),
      findOrCreateConversation(args),
    ]);
    expect(a.conversationId).toBe(b.conversationId);
    const rows = await db
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.userId, userId),
          eq(conversations.buyerJid, a.buyerJid),
        ),
      );
    expect(rows).toHaveLength(1);
  });

  it('copies authoritative Team scope from the listing', async () => {
    const userId = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: userId,
      name: 'Viewing Scope Team',
    });
    const [listing] = await db
      .insert(listings)
      .values({
        userId,
        orgId: org.id,
        slug: `viewing-${rnd()}`,
        addressFull: 'Viewing St',
      })
      .returning();
    if (!listing) throw new Error('listing seed failed');

    const result = await findOrCreateConversation({
      userId,
      listingId: listing.id,
      buyerE164: '+5491100000022',
      buyerName: 'Buyer',
    });

    const [conversation] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, result.conversationId));
    expect(conversation).toMatchObject({
      userId,
      orgId: org.id,
      listingId: listing.id,
    });
  });

  it('rejects a Team buyer identity assigned to another member', async () => {
    const ownerId = await seedUser();
    const memberId = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: ownerId,
      name: 'Viewing Collision Team',
    });
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: memberId,
      role: 'agent',
      status: 'active',
    });
    const [listing] = await db
      .insert(listings)
      .values({
        userId: memberId,
        orgId: org.id,
        slug: `viewing-${rnd()}`,
        addressFull: 'Collision St',
      })
      .returning();
    if (!listing) throw new Error('listing seed failed');
    await db.insert(conversations).values({
      userId: ownerId,
      orgId: org.id,
      buyerJid: '5491100000033@s.whatsapp.net',
      mode: 'auto',
    });

    await expect(
      findOrCreateConversation({
        userId: memberId,
        listingId: listing.id,
        buyerE164: '+5491100000033',
        buyerName: 'Buyer',
      }),
    ).rejects.toBeInstanceOf(AssignedRecordCollisionError);
  });

  it('upgrades a BSUID-keyed conversation linked from a phone lead', async () => {
    const userId = await seedUser();
    const bsuidJid = 'US.viewing-bsuid@bsuid.kapso';
    const [bsuidConv] = await db
      .insert(conversations)
      .values({
        userId,
        buyerJid: bsuidJid,
        buyerBsuid: 'US.viewing-bsuid',
        mode: 'auto',
      })
      .returning();
    if (!bsuidConv) throw new Error('bsuid conv seed failed');
    await db.insert(leads).values({
      userId,
      conversationId: bsuidConv.id,
      buyerJid: '5491100000066@s.whatsapp.net',
      buyerBsuid: 'US.viewing-bsuid',
      preferences: { phone: '+5491100000066' },
      state: 'soft',
      lastUpdatedAt: new Date(),
    });

    const result = await findOrCreateConversation({
      userId,
      listingId: null,
      buyerE164: '+5491100000066',
      buyerName: 'BSUID Buyer',
    });

    expect(result.conversationId).toBe(bsuidConv.id);
    expect(result.buyerJid).toBe('5491100000066@s.whatsapp.net');
    const [row] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, bsuidConv.id));
    expect(row?.buyerJid).toBe('5491100000066@s.whatsapp.net');
  });

  it('keeps a live web chat reachable when its buyer books by phone', async () => {
    const userId = await seedUser();
    const [webConv] = await db
      .insert(conversations)
      .values({
        userId,
        buyerJid: 'web:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
        channel: 'web',
        pendingContact: false,
        mode: 'auto',
      })
      .returning();
    if (!webConv) throw new Error('web conv seed failed');
    await db.insert(leads).values({
      userId,
      conversationId: webConv.id,
      buyerJid: '5491100000077@s.whatsapp.net',
      preferences: { source: 'web_chat', phone: '+5491100000077' },
      state: 'soft',
      lastUpdatedAt: new Date(),
    });

    const result = await findOrCreateConversation({
      userId,
      listingId: null,
      buyerE164: '+5491100000077',
      buyerName: 'Web Buyer',
    });

    expect(result.conversationId).toBe(webConv.id);
    const [row] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, webConv.id));
    expect(result.buyerJid).toBe('5491100000077@s.whatsapp.net');
    expect(row?.buyerJid).toBe('web:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
    expect(row?.channel).toBe('web');
  });
});
