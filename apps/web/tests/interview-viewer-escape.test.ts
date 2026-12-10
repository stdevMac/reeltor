import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  acceptInvitation,
  agentProfile,
  createOrganization,
  db,
  leads,
  inviteToOrganization,
  listingPhotos,
  listings,
  organizations,
  orgInvitations,
  orgMembers,
  users,
  videos,
  type User,
} from '@reeltor/db';

let currentUser: User | null = null;
vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => {
    if (!currentUser) throw new Error('test: no current user');
    return currentUser;
  },
  ensureUserCached: async () => {
    if (!currentUser) throw new Error('test: no current user');
    return currentUser;
  },
  UnauthenticatedError: class UnauthenticatedError extends Error {},
}));

import { runInterview } from '@/app/[locale]/app/onboarding/interview/_actions';
import { decideAppGate } from '@/lib/app-gate';
import { isProfileComplete } from '@/lib/profile-gate';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedUser(): Promise<User> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  return u!;
}

async function seedMemberOfTeam(role: 'viewer' | 'agent'): Promise<{
  member: User;
  orgId: string;
}> {
  const owner = await seedUser();
  const { org } = await createOrganization({
    ownerUserId: owner.id,
    name: `Interview escape ${rnd()}`,
  });
  const member = await seedUser();
  const invite = await inviteToOrganization({
    orgId: org.id,
    email: member.email,
    role,
    invitedByUserId: owner.id,
  });
  await acceptInvitation({ token: invite.token, userId: member.id });
  return { member, orgId: org.id };
}

const input = {
  displayName: 'Vera Viewer',
  focus: 'both' as const,
  city: 'Buenos Aires',
  languages: ['es-AR'],
  personalWhatsappE164: '+5491133334444',
  locale: 'es-AR',
};

describe('invited viewer escapes the interview (real profile write)', () => {
  beforeEach(async () => {
    currentUser = null;
    await db.delete(videos);
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.update(users).set({ activeOrgId: null });
    await db.delete(leads);
    await db.delete(orgInvitations);
    await db.delete(orgMembers);
    await db.delete(organizations);
    await db.delete(users);
  });

  it('writes the viewer their own profile and lets the gate through', async () => {
    const { member, orgId } = await seedMemberOfTeam('viewer');
    currentUser = member;

    expect(
      decideAppGate({
        stripped: '/app/listings',
        profileComplete: false,
      }),
    ).toEqual({ redirectTo: '/app/onboarding/interview' });

    await expect(runInterview(input)).resolves.toEqual({ ok: true });

    const [profile] = await db
      .select()
      .from(agentProfile)
      .where(eq(agentProfile.userId, member.id));
    expect(profile).toBeDefined();
    expect(isProfileComplete(profile)).toBe(true);

    await expect(
      db.select().from(listings).where(eq(listings.orgId, orgId)),
    ).resolves.toHaveLength(0);

    expect(
      decideAppGate({
        stripped: '/app/listings',
        profileComplete: isProfileComplete(profile),
      }),
    ).toEqual({ redirectTo: null });
  });

  it('still seeds the org-scoped sample for a member who may write', async () => {
    const { member, orgId } = await seedMemberOfTeam('agent');
    currentUser = member;

    await expect(runInterview(input)).resolves.toEqual({ ok: true });

    const seeded = await db
      .select({ orgId: listings.orgId, isSample: listings.isSample })
      .from(listings)
      .where(eq(listings.userId, member.id));
    expect(seeded).toEqual([{ orgId, isSample: true }]);
  });
});
