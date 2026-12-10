import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  changeMemberRole,
  createOrganization,
  db,
  jobOutbox,
  orgMembers,
  organizations,
  reassignAllFromAgent,
  users,
  viewings,
  type User,
} from '@reeltor/db';

let currentUser: User | null = null;
const userIds: string[] = [];
const orgIds: string[] = [];

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => {
    if (!currentUser) throw new Error('missing test user');
    return currentUser;
  },
  UnauthenticatedError: class UnauthenticatedError extends Error {},
}));

import {
  POST,
  __setAfterViewingDecisionLockForTests,
  __setBeforeViewingDecisionIntentForTests,
} from '../src/app/api/viewings/[id]/route';

async function seed(): Promise<{
  user: User;
  ownerUserId: string;
  orgId: string;
  viewingId: string;
}> {
  const [owner, user] = await db
    .insert(users)
    .values([
      { email: `viewing-owner-${crypto.randomUUID()}@test.local` },
      { email: `viewing-agent-${crypto.randomUUID()}@test.local` },
    ])
    .returning();
  userIds.push(owner!.id, user!.id);
  const { org } = await createOrganization({
    ownerUserId: owner!.id,
    name: `Viewing transition ${crypto.randomUUID()}`,
  });
  orgIds.push(org.id);
  await db.insert(orgMembers).values({
    orgId: org.id,
    userId: user!.id,
    role: 'agent',
    status: 'active',
  });
  await db
    .update(users)
    .set({ activeOrgId: org.id })
    .where(eq(users.id, user!.id));
  const startAt = new Date(Date.now() + 7 * 24 * 60 * 60_000);
  const [viewing] = await db
    .insert(viewings)
    .values({
      userId: user!.id,
      orgId: org.id,
      buyerJid: 'buyer@s.whatsapp.net',
      startAt,
      endAt: new Date(startAt.getTime() + 30 * 60_000),
      source: 'public_page',
      status: 'pending',
    })
    .returning();
  return {
    user: user!,
    ownerUserId: owner!.id,
    orgId: org.id,
    viewingId: viewing!.id,
  };
}

async function cleanup(): Promise<void> {
  if (userIds.length > 0) {
    await db.delete(jobOutbox).where(
      sql`${jobOutbox.payload}->'notification'->>'userId' IN (${sql.join(
        userIds.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    );
    await db.delete(viewings).where(inArray(viewings.userId, userIds));
  }
  if (orgIds.length > 0) {
    await db.delete(organizations).where(inArray(organizations.id, orgIds));
  }
  if (userIds.length > 0) {
    await db.delete(users).where(inArray(users.id, userIds));
  }
  userIds.length = 0;
  orgIds.length = 0;
}

const request = () =>
  new Request('http://localhost/api/viewings/id', {
    method: 'POST',
    body: JSON.stringify({ action: 'approve' }),
  });

describe('viewing decision workspace-transition fencing', () => {
  beforeEach(async () => {
    await cleanup();
    currentUser = null;
    __setBeforeViewingDecisionIntentForTests(null);
    __setAfterViewingDecisionLockForTests(null);
  });
  afterAll(async () => {
    __setBeforeViewingDecisionIntentForTests(null);
    __setAfterViewingDecisionLockForTests(null);
    await cleanup();
  });

  it('demotion-before-intent leaves the viewing and outbox untouched', async () => {
    const seeded = await seed();
    currentUser = seeded.user;
    let reached!: () => void;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => (reached = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    __setBeforeViewingDecisionIntentForTests(async () => {
      reached();
      await released;
    });

    const pending = POST(request(), {
      params: Promise.resolve({ id: seeded.viewingId }),
    });
    await barrier;
    await reassignAllFromAgent({
      orgId: seeded.orgId,
      fromUserId: seeded.user.id,
      toUserId: seeded.ownerUserId,
    });
    await changeMemberRole({
      orgId: seeded.orgId,
      userId: seeded.user.id,
      role: 'viewer',
      actorUserId: seeded.ownerUserId,
    });
    release();

    expect((await pending).status).toBe(403);
    const [unchanged] = await db
      .select({ status: viewings.status })
      .from(viewings)
      .where(eq(viewings.id, seeded.viewingId));
    expect(unchanged?.status).toBe('pending');
    expect(
      await db
        .select()
        .from(jobOutbox)
        .where(
          eq(
            jobOutbox.dedupeKey,
            `viewing-decision_${seeded.viewingId}_confirmed`,
          ),
        ),
    ).toHaveLength(0);
  });

  it('serializes a later demotion after the committed decision intents', async () => {
    const seeded = await seed();
    currentUser = seeded.user;
    let reached!: () => void;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => (reached = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    __setAfterViewingDecisionLockForTests(async () => {
      reached();
      await released;
    });

    const decision = POST(request(), {
      params: Promise.resolve({ id: seeded.viewingId }),
    });
    await barrier;
    const reassignment = reassignAllFromAgent({
      orgId: seeded.orgId,
      fromUserId: seeded.user.id,
      toUserId: seeded.ownerUserId,
    });
    release();

    expect((await decision).status).toBe(200);
    await reassignment;
    await changeMemberRole({
      orgId: seeded.orgId,
      userId: seeded.user.id,
      role: 'viewer',
      actorUserId: seeded.ownerUserId,
    });
    const [persisted] = await db
      .select({ status: viewings.status })
      .from(viewings)
      .where(eq(viewings.id, seeded.viewingId));
    expect(persisted?.status).toBe('confirmed');
    expect(
      await db
        .select()
        .from(jobOutbox)
        .where(
          eq(
            jobOutbox.dedupeKey,
            `viewing-decision_${seeded.viewingId}_confirmed`,
          ),
        ),
    ).toHaveLength(1);
  });
});
