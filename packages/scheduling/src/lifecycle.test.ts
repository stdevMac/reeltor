import { randomUUID } from 'node:crypto';
import { afterAll, describe, it, expect } from 'vitest';
import {
  createOrganization,
  db,
  listings,
  organizations,
  orgMembers,
  resolveWorkspaceScope,
  users,
  viewings,
} from '@reeltor/db';
import { eq, inArray, like } from 'drizzle-orm';
import {
  requestViewing,
  approveViewing,
  declineViewing,
  cancelViewing,
  expireHolds,
} from './booking';

async function cleanupSchedulingFixtures(): Promise<void> {
  const seeded = await db
    .select({ id: users.id })
    .from(users)
    .where(like(users.email, '%@t.io'));
  const userIds = seeded.map((row) => row.id);
  if (userIds.length === 0) return;
  await db.delete(viewings).where(inArray(viewings.userId, userIds));
  await db.delete(listings).where(inArray(listings.userId, userIds));
  await db
    .update(users)
    .set({ activeOrgId: null })
    .where(inArray(users.id, userIds));
  await db.delete(orgMembers).where(inArray(orgMembers.userId, userIds));
  await db
    .delete(organizations)
    .where(inArray(organizations.ownerUserId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
}

afterAll(cleanupSchedulingFixtures);

async function pending(userId: string, startIso: string) {
  const r = await requestViewing({
    userId,
    listingId: null,
    conversationId: null,
    buyerJid: null,
    buyerName: 'X',
    buyerWhatsappE164: '+5491150000002',
    startAt: new Date(startIso),
    endAt: new Date(new Date(startIso).getTime() + 1.8e6),
    source: 'public_page',
    holdExpiryHours: 24,
  });
  if (!r.ok) throw new Error('seed failed');
  return r.viewing;
}
async function newUser() {
  // randomUUID, not Date.now() plus a rounded performance.now(): both of those
  // are millisecond resolution, so two users seeded inside the same millisecond
  // collided on users_email_unique and failed the suite at random. The @t.io
  // suffix is load bearing, cleanupSchedulingFixtures matches on it.
  const rows = await db
    .insert(users)
    .values({ email: `l-${randomUUID()}@t.io` })
    .returning();
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return rows[0]!.id;
}

describe('lifecycle', () => {
  it('approve sets confirmed + decidedAt', async () => {
    const userId = await newUser();
    const v = await pending(userId, '2099-07-01T17:00:00Z');
    const out = await approveViewing(v.id, await resolveWorkspaceScope(userId));
    expect(out?.status).toBe('confirmed');
    expect(out?.decidedAt).not.toBeNull();
  });
  it('gives the buyer a manage link with the request and keeps it on approval', async () => {
    const userId = await newUser();
    const v = await pending(userId, '2099-07-01T19:00:00Z');
    expect(v.buyerToken).toMatch(/^[a-f0-9]{32}$/);
    const out = await approveViewing(v.id, await resolveWorkspaceScope(userId));
    expect(out?.buyerToken).toBe(v.buyerToken);
  });
  it('decline reopens the slot (another hold can be placed)', async () => {
    const userId = await newUser();
    const v = await pending(userId, '2099-07-02T17:00:00Z');
    await declineViewing(v.id, await resolveWorkspaceScope(userId));
    const again = await pending(userId, '2099-07-02T17:00:00Z');
    expect(again.status).toBe('pending');
  });

  it('migrates a Personal viewing so its owner can approve it from the new Team', async () => {
    const userId = await newUser();
    const v = await pending(userId, '2099-07-04T17:00:00Z');
    const created = await createOrganization({
      ownerUserId: userId,
      name: `Team ${userId}`,
    });

    const out = await approveViewing(v.id, await resolveWorkspaceScope(userId));

    expect(out).toMatchObject({
      status: 'confirmed',
      orgId: created.org.id,
    });
    const [persisted] = await db
      .select()
      .from(viewings)
      .where(eq(viewings.id, v.id));
    expect(persisted).toMatchObject({
      status: 'confirmed',
      orgId: created.org.id,
    });
  });

  it('cannot decline a Team viewing after the actor switches to Personal', async () => {
    const userId = await newUser();
    await createOrganization({ ownerUserId: userId, name: `Team ${userId}` });
    const v = await pending(userId, '2099-07-05T17:00:00Z');
    await db
      .update(users)
      .set({ activeOrgId: null })
      .where(eq(users.id, userId));

    const out = await declineViewing(v.id, await resolveWorkspaceScope(userId));

    expect(out).toBeNull();
    const [unchanged] = await db
      .select()
      .from(viewings)
      .where(eq(viewings.id, v.id));
    expect(unchanged?.status).toBe('pending');
  });

  it('cannot cancel another assignee viewing inside the same Team', async () => {
    const ownerId = await newUser();
    const memberId = await newUser();
    const { org } = await createOrganization({
      ownerUserId: ownerId,
      name: `Team ${ownerId}`,
    });
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: memberId,
      role: 'agent',
      status: 'active',
    });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, memberId));
    const v = await pending(ownerId, '2099-07-06T17:00:00Z');

    const out = await cancelViewing(
      v.id,
      await resolveWorkspaceScope(memberId),
    );

    expect(out).toBeNull();
    const [unchanged] = await db
      .select()
      .from(viewings)
      .where(eq(viewings.id, v.id));
    expect(unchanged?.status).toBe('pending');
  });
  it('does not cancel a visit that already started', async () => {
    const userId = await newUser();
    const v = await pending(userId, '2099-07-06T17:00:00Z');
    const past = new Date(Date.now() - 3.6e6);
    await db
      .update(viewings)
      .set({ status: 'confirmed', startAt: past, endAt: new Date(past.getTime() + 1.8e6) })
      .where(eq(viewings.id, v.id));
    expect(await cancelViewing(v.id, await resolveWorkspaceScope(userId))).toBeNull();
  });
  it('ends a hold when the visit starts, however long the agent has to answer', async () => {
    const userId = await newUser();
    const start = new Date(Date.now() + 3 * 3.6e6);
    const v = await pending(userId, start.toISOString());
    expect(v.holdExpiresAt?.getTime()).toBe(start.getTime());
  });
  it('refuses to approve a visit whose time has passed', async () => {
    const userId = await newUser();
    const v = await pending(userId, '2099-07-07T17:00:00Z');
    await db
      .update(viewings)
      .set({
        startAt: new Date(Date.now() - 3.6e6),
        endAt: new Date(Date.now() - 1.8e6),
      })
      .where(eq(viewings.id, v.id));
    const scope = await resolveWorkspaceScope(userId);
    expect(await approveViewing(v.id, scope)).toBeNull();
    expect((await declineViewing(v.id, scope))?.status).toBe('declined');
  });
  it('expireHolds flips overdue pending holds to expired', async () => {
    const userId = await newUser();
    const v = await pending(userId, '2099-07-03T17:00:00Z');
    await db
      .update(viewings)
      .set({ holdExpiresAt: new Date('2000-01-01T00:00:00Z') })
      .where(eq(viewings.id, v.id));
    const expired = await expireHolds(new Date());
    expect(expired.map((e) => e.id)).toContain(v.id);
  });
});
