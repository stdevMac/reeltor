import { beforeEach, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import {
  createOrganization,
  conversations,
  db,
  inviteToOrganization,
  leads,
  listings,
  listingImports,
  organizations,
  orgInvitations,
  orgMembers,
  users,
  viewings,
  type User,
} from '@reeltor/db';
import { getTeamOverview } from '@/lib/team';

async function seedUser(): Promise<User> {
  const [u] = await db
    .insert(users)
    .values({ email: `${Math.random().toString(36).slice(2)}@test.local` })
    .returning();
  return u!;
}

describe('getTeamOverview (real DB)', () => {
  beforeEach(async () => {
    await db.delete(orgInvitations);
    await db.delete(viewings);
    await db.delete(leads);
    await db.delete(conversations);
    await db.delete(listingImports);
    await db.delete(listings);
    await db.delete(orgMembers);
    await db.update(users).set({ activeOrgId: null });
    await db.delete(organizations);
    await db.delete(users);
  });

  it('hides expired invitations from the pending list (they keep status=pending by design)', async () => {
    const owner = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: owner.id,
      name: 'Overview Realty',
    });

    await inviteToOrganization({
      orgId: org.id,
      email: 'live@test.local',
      role: 'agent',
      invitedByUserId: owner.id,
    });
    const dead = await inviteToOrganization({
      orgId: org.id,
      email: 'dead@test.local',
      role: 'agent',
      invitedByUserId: owner.id,
    });
    // Expired invites are only flipped lazily on accept; the row keeps
    // status='pending'. The overview must still exclude it.
    await db
      .update(orgInvitations)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(orgInvitations.id, dead.id));

    const overview = await getTeamOverview(org.id, owner.id, owner.id);

    expect(overview.pendingInvites.map((i) => i.email)).toEqual([
      'live@test.local',
    ]);
    expect(overview.seats).toBe(1);
  });

  it('keeps Team activity assigned to a removed member visible and attributed', async () => {
    const owner = await seedUser();
    const former = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: owner.id,
      name: 'Historical Activity Realty',
    });
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: former.id,
      role: 'agent',
      status: 'active',
    });
    await db.insert(listings).values({
      userId: former.id,
      orgId: org.id,
      slug: 'former-listing',
      status: 'active',
      addressFull: 'History St',
    });
    await db.insert(leads).values({
      userId: former.id,
      orgId: org.id,
      buyerJid: '5491100000000@s.whatsapp.net',
      state: 'soft',
      preferences: {},
      lastUpdatedAt: new Date(),
    });
    // Historical rows can predate the atomic offboarding path. Seed that
    // impossible-today state with triggers disabled only for this transaction;
    // the current trigger correctly rejects a live active→removed transition.
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx
        .update(orgMembers)
        .set({ status: 'removed' })
        .where(
          and(
            eq(orgMembers.orgId, org.id),
            eq(orgMembers.userId, former.id),
          ),
        );
    });

    const overview = await getTeamOverview(org.id, owner.id, owner.id);

    expect(overview.members.map((m) => m.userId)).not.toContain(former.id);
    expect(overview.activityAssignees).toContainEqual(
      expect.objectContaining({
        userId: former.id,
        isActive: false,
        activity: { activeListings: 1, leads: 1 },
      }),
    );
  });
});
