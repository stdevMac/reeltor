import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  createOrganization,
  db,
  organizations,
  orgInvitations,
  orgMembers,
  users,
  type User,
} from '@reeltor/db';

// Mutable session user, mirroring wa-send-route.test.ts. The org-context guards
// call ensureUser()/ensureUserCached() — both must return the same stub.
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

// Imported after the mock so the guards see the stubbed ensureUser.
const { getVisibleScope, requireManager, requireActiveMember, ForbiddenError } =
  await import('@/lib/org-context');

async function seedUser(): Promise<User> {
  const [u] = await db
    .insert(users)
    .values({ email: `${Math.random().toString(36).slice(2)}@test.local` })
    .returning();
  return u!;
}

describe('org-context authorization spine', () => {
  beforeEach(async () => {
    currentUser = null;
    await db.delete(orgInvitations);
    await db.update(users).set({ activeOrgId: null });
    await db.delete(orgMembers);
    await db.delete(organizations);
    await db.delete(users);
  });

  it('solo user: sees only self, cannot manage or act as a member', async () => {
    currentUser = await seedUser();
    const scope = await getVisibleScope();
    expect(scope.canSeeAll).toBe(false);
    expect(scope.scope).toEqual({ kind: 'personal', userId: currentUser.id });
    expect(scope.org).toBeNull();
    await expect(requireManager()).rejects.toBeInstanceOf(ForbiddenError);
    await expect(requireActiveMember()).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('manager: sees all members, can manage and act', async () => {
    const owner = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: owner.id,
      name: 'Team',
    });
    const agent = await seedUser();
    await db
      .insert(orgMembers)
      .values({ orgId: org.id, userId: agent.id, role: 'agent' });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, agent.id));

    currentUser = owner;
    const scope = await getVisibleScope();
    expect(scope.canSeeAll).toBe(true);
    expect(scope.scope).toEqual({
      kind: 'organization',
      orgId: org.id,
      actorUserId: owner.id,
      role: 'manager',
    });
    await expect(requireManager()).resolves.toBeTruthy();
    await expect(requireActiveMember()).resolves.toBeTruthy();
  });

  it('agent: sees only self, can act but cannot manage', async () => {
    const owner = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: owner.id,
      name: 'Team',
    });
    const agent = await seedUser();
    await db
      .insert(orgMembers)
      .values({ orgId: org.id, userId: agent.id, role: 'agent' });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, agent.id));

    currentUser = agent;
    const scope = await getVisibleScope();
    expect(scope.canSeeAll).toBe(false);
    expect(scope.scope).toEqual({
      kind: 'organization',
      orgId: org.id,
      actorUserId: agent.id,
      role: 'agent',
    });
    await expect(requireManager()).rejects.toBeInstanceOf(ForbiddenError);
    await expect(requireActiveMember()).resolves.toBeTruthy();
  });

  it('viewer: sees all members but is read-only (cannot act or manage)', async () => {
    const owner = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: owner.id,
      name: 'Team',
    });
    const viewer = await seedUser();
    await db
      .insert(orgMembers)
      .values({ orgId: org.id, userId: viewer.id, role: 'viewer' });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, viewer.id));

    currentUser = viewer;
    const scope = await getVisibleScope();
    expect(scope.canSeeAll).toBe(true);
    expect(scope.scope).toEqual({
      kind: 'organization',
      orgId: org.id,
      actorUserId: viewer.id,
      role: 'viewer',
    });
    await expect(requireManager()).rejects.toBeInstanceOf(ForbiddenError);
    await expect(requireActiveMember()).rejects.toBeInstanceOf(ForbiddenError);
  });
});
