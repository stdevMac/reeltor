import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import {
  db,
  listings,
  orgMembers,
  organizations,
  users,
  lockWorkspaceTransition,
  WorkspaceMutationViewerError,
} from '@reeltor/db';
import {
  createListing,
  renewPublicSlug,
  setFieldVisibility,
  updateListing,
} from './services';

async function seedViewer() {
  const [owner] = await db.insert(users).values({
    email: `listing-owner-${crypto.randomUUID()}@test.local`,
  }).returning();
  const [viewer] = await db.insert(users).values({
    email: `listing-viewer-${crypto.randomUUID()}@test.local`,
  }).returning();
  if (!owner || !viewer) throw new Error('user seed failed');
  const [org] = await db.insert(organizations).values({
    name: 'Listing Viewer Team',
    slug: `listing-viewer-${crypto.randomUUID()}`,
    ownerUserId: owner.id,
  }).returning();
  if (!org) throw new Error('org seed failed');
  await db.insert(orgMembers).values([
    { orgId: org.id, userId: owner.id, role: 'manager', status: 'active' },
    { orgId: org.id, userId: viewer.id, role: 'viewer', status: 'active' },
  ]);
  await db.update(users).set({ activeOrgId: org.id }).where(eq(users.id, viewer.id));
  return { viewer, owner, org };
}

describe('createListing authoritative Viewer guard', () => {
  beforeEach(async () => {
    await db.delete(listings);
    await db.update(users).set({ activeOrgId: null });
    await db.delete(organizations);
    await db.delete(orgMembers);
    await db.delete(users);
  });

  afterEach(async () => {
    await db.delete(listings);
    await db.update(users).set({ activeOrgId: null });
    await db.delete(organizations);
    await db.delete(orgMembers);
    await db.delete(users);
  });

  it('denies a Viewer inside the transition-locked service transaction', async () => {
    const { viewer } = await seedViewer();

    await expect(createListing(viewer.id, {
      title: 'Forbidden listing',
      addressFull: '123 No Write St',
    })).rejects.toBeInstanceOf(WorkspaceMutationViewerError);

    expect(await db.select().from(listings)
      .where(eq(listings.userId, viewer.id))).toEqual([]);
  });

  it('denies Viewer updates and field-visibility writes at the service boundary', async () => {
    const { viewer, owner, org } = await seedViewer();
    const [listing] = await db.insert(listings).values({
      userId: owner.id,
      orgId: org.id,
      slug: `viewer-guard-${crypto.randomUUID()}`,
      publicSlug: `viewer-guard-public-${crypto.randomUUID()}`,
      addressFull: 'Before Viewer Write',
      fieldVisibility: { priceCents: 'public' },
    }).returning();
    if (!listing) throw new Error('listing seed failed');

    await expect(updateListing(viewer.id, listing.id, {
      addressFull: 'Forbidden Viewer Write',
    })).rejects.toBeInstanceOf(WorkspaceMutationViewerError);
    await expect(renewPublicSlug(viewer.id, listing.id))
      .rejects.toBeInstanceOf(WorkspaceMutationViewerError);
    await expect(setFieldVisibility(
      viewer.id,
      listing.id,
      'priceCents',
      'private',
    )).rejects.toBeInstanceOf(WorkspaceMutationViewerError);

    const [stored] = await db.select().from(listings)
      .where(eq(listings.id, listing.id));
    expect(stored?.addressFull).toBe('Before Viewer Write');
    expect(stored?.fieldVisibility).toEqual({ priceCents: 'public' });
  });

  it('rechecks Viewer authority after a concurrent demotion commits first', async () => {
    const { viewer: member, owner, org } = await seedViewer();
    await db.update(orgMembers).set({ role: 'agent' }).where(and(
      eq(orgMembers.orgId, org.id),
      eq(orgMembers.userId, member.id),
    ));
    const [listing] = await db.insert(listings).values({
      userId: owner.id,
      orgId: org.id,
      slug: `demotion-guard-${crypto.randomUUID()}`,
      publicSlug: `demotion-guard-public-${crypto.randomUUID()}`,
      addressFull: 'Before Demotion',
    }).returning();
    if (!listing) throw new Error('listing seed failed');

    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let signalPid!: (pid: number) => void;
    const blockerPid = new Promise<number>((resolve) => { signalPid = resolve; });
    const demotion = db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, member.id);
      const [session] = await tx.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`,
      );
      await tx.update(orgMembers).set({ role: 'viewer' }).where(and(
        eq(orgMembers.orgId, org.id),
        eq(orgMembers.userId, member.id),
      ));
      signalPid(session!.pid);
      await released;
    });

    const pid = await blockerPid;
    const writing = updateListing(member.id, listing.id, {
      addressFull: 'Forbidden After Demotion',
    });
    void writing.catch(() => undefined);
    const deadline = Date.now() + 5_000;
    let sawBlockedWriter = false;
    while (Date.now() < deadline) {
      const blocked = await db.execute<{ pid: number }>(sql`
        SELECT pid FROM pg_stat_activity
        WHERE ${pid} = ANY(pg_blocking_pids(pid))
      `);
      if (blocked.length > 0) {
        sawBlockedWriter = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    release();
    await demotion;

    expect(sawBlockedWriter).toBe(true);
    await expect(writing).rejects.toBeInstanceOf(WorkspaceMutationViewerError);
    const [stored] = await db.select().from(listings)
      .where(eq(listings.id, listing.id));
    expect(stored?.addressFull).toBe('Before Demotion');
  });
});
