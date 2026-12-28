import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray, like } from 'drizzle-orm';
import {
  agentProfile,
  changeMemberRole,
  createOrganization,
  dataCleanupJobs,
  db,
  jobOutbox,
  listingPhotos,
  listings,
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
const viewingIds: string[] = [];
const redirectMock = vi.hoisted(() =>
  vi.fn((path: string) => {
    throw new Error(`NEXT_REDIRECT:${path}`);
  }),
);

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => {
    if (!currentUser) throw new Error('missing test user');
    return currentUser;
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: redirectMock }));

import { deleteListingAction } from '../src/app/[locale]/app/listings/[id]/_actions';
import { __setBeforeDeleteListingIntentForTests } from '../src/app/[locale]/app/listings/[id]/_action-test-hooks';

async function seed(): Promise<{
  user: User;
  ownerUserId: string;
  orgId: string;
  listingId: string;
  viewingId: string;
}> {
  const [owner, user] = await db
    .insert(users)
    .values([
      { email: `delete-owner-${crypto.randomUUID()}@test.local` },
      { email: `delete-agent-${crypto.randomUUID()}@test.local` },
    ])
    .returning();
  userIds.push(owner!.id, user!.id);
  const { org } = await createOrganization({
    ownerUserId: owner!.id,
    name: `Delete transition ${crypto.randomUUID()}`,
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
  await db.insert(agentProfile).values({
    userId: user!.id,
    slug: `delete-agent-${crypto.randomUUID()}`,
    displayName: 'Delete Agent',
    personalWhatsappE164: '+5491155555555',
    languages: ['en'],
  });
  const [listing] = await db
    .insert(listings)
    .values({
      userId: user!.id,
      orgId: org.id,
      slug: `delete-${crypto.randomUUID()}`,
      addressFull: '123 Delete Street',
      status: 'active',
    })
    .returning();
  await db.insert(listingPhotos).values({
    listingId: listing!.id,
    r2Key: `uploads/${user!.id}/listing-photo.jpg`,
  });
  const startAt = new Date(Date.now() + 7 * 24 * 60 * 60_000);
  const [viewing] = await db
    .insert(viewings)
    .values({
      userId: user!.id,
      orgId: org.id,
      listingId: listing!.id,
      buyerJid: 'buyer@s.whatsapp.net',
      startAt,
      endAt: new Date(startAt.getTime() + 30 * 60_000),
      source: 'public_page',
      status: 'confirmed',
    })
    .returning();
  viewingIds.push(viewing!.id);
  return {
    user: user!,
    ownerUserId: owner!.id,
    orgId: org.id,
    listingId: listing!.id,
    viewingId: viewing!.id,
  };
}

async function cleanup(): Promise<void> {
  for (const viewingId of viewingIds) {
    await db
      .delete(jobOutbox)
      .where(like(jobOutbox.dedupeKey, `%${viewingId}%`));
  }
  if (userIds.length > 0) {
    await db
      .delete(dataCleanupJobs)
      .where(inArray(dataCleanupJobs.userIdSnapshot, userIds));
    await db.delete(viewings).where(inArray(viewings.userId, userIds));
    await db.delete(listings).where(inArray(listings.userId, userIds));
    await db.delete(agentProfile).where(inArray(agentProfile.userId, userIds));
    await db
      .update(users)
      .set({ activeOrgId: null })
      .where(inArray(users.id, userIds));
  }
  if (orgIds.length > 0) {
    await db.delete(organizations).where(inArray(organizations.id, orgIds));
  }
  if (userIds.length > 0)
    await db.delete(users).where(inArray(users.id, userIds));
  userIds.length = 0;
  orgIds.length = 0;
  viewingIds.length = 0;
}

describe('deleteListingAction transition fencing', () => {
  beforeEach(async () => {
    await cleanup();
    currentUser = null;
    redirectMock.mockClear();
    __setBeforeDeleteListingIntentForTests(null);
  });
  afterAll(async () => {
    __setBeforeDeleteListingIntentForTests(null);
    await cleanup();
  });

  it('demotion-before-intent leaves listing, viewing, and intents untouched', async () => {
    const seeded = await seed();
    currentUser = seeded.user;
    let reached!: () => void;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => (reached = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    __setBeforeDeleteListingIntentForTests(async () => {
      reached();
      await released;
    });
    const pending = deleteListingAction('en', seeded.listingId);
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
    await expect(pending).rejects.toThrow('viewer_read_only');

    expect(
      await db.select().from(listings).where(eq(listings.id, seeded.listingId)),
    ).toHaveLength(1);
    const [viewing] = await db
      .select({ status: viewings.status })
      .from(viewings)
      .where(eq(viewings.id, seeded.viewingId));
    expect(viewing?.status).toBe('confirmed');
    // Scope to this viewing: the shared test DB carries outbox rows from other
    // suites, and cleanup() only removes the ones this file seeded.
    const queued = await db
      .select({ key: jobOutbox.dedupeKey })
      .from(jobOutbox)
      .where(like(jobOutbox.dedupeKey, `%${seeded.viewingId}%`));
    // The hand-over moves the visit between calendars; the deletion adds nothing.
    expect(queued.map((row) => row.key)).toEqual([expect.stringContaining('_moved_')]);
    expect(
      await db
        .select()
        .from(dataCleanupJobs)
        .where(eq(dataCleanupJobs.userIdSnapshot, seeded.user.id)),
    ).toHaveLength(0);
  });

  it('atomically deletes, cancels, and creates notification/reminder/media intents', async () => {
    const seeded = await seed();
    currentUser = seeded.user;
    await expect(deleteListingAction('en', seeded.listingId)).rejects.toThrow(
      'NEXT_REDIRECT',
    );

    expect(
      await db.select().from(listings).where(eq(listings.id, seeded.listingId)),
    ).toHaveLength(0);
    const [viewing] = await db
      .select({ status: viewings.status, listingId: viewings.listingId })
      .from(viewings)
      .where(eq(viewings.id, seeded.viewingId));
    expect(viewing).toMatchObject({ status: 'cancelled', listingId: null });
    const outbox = await db
      .select({ topic: jobOutbox.topic })
      .from(jobOutbox)
      .where(like(jobOutbox.dedupeKey, `%${seeded.viewingId}%`));
    expect(outbox.map((row) => row.topic).sort()).toEqual([
      'calendar-event-sync',
      'viewing-notification',
      'viewing-reminder-cancel',
    ]);
    const cleanupJobs = await db
      .select()
      .from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.userIdSnapshot, seeded.user.id));
    expect(cleanupJobs).toHaveLength(1);
    expect(cleanupJobs[0]?.payload).toMatchObject({
      keys: [`uploads/${seeded.user.id}/listing-photo.jpg`],
    });
  });
});
