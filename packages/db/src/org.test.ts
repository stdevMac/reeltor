/**
 * Team RBAC invariants (pre-launch hardening task 2.3 / H2 + M1).
 *
 * setMemberCaps / changeMemberRole require actorUserId. Governance is enforced
 * in the db layer under the membership row lock — not only in the web action
 * layer. Callers that omit actorUserId are type errors; there is no fail-open
 * omit path.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './client';
import {
  dataCleanupJobs,
  notifications,
  organizations,
  orgInvitations,
  orgMembers,
  users,
  workspaceMutationFences,
} from './schema';
import {
  changeMemberRole,
  createOrganization,
  OrgError,
  setMemberCaps,
} from './org';

async function seedUser(emailPrefix = 'rbac'): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({
      email: `${emailPrefix}-${Date.now()}-${Math.random().toString(36).slice(2)}@test.local`,
    })
    .returning({ id: users.id });
  if (!u) throw new Error('seed user failed');
  return u.id;
}

async function seedTeamWithManagers(): Promise<{
  ownerId: string;
  managerId: string;
  peerManagerId: string;
  agentId: string;
  orgId: string;
}> {
  const ownerId = await seedUser('owner');
  const { org } = await createOrganization({
    ownerUserId: ownerId,
    name: 'RBAC Team',
  });
  const managerId = await seedUser('mgr');
  const peerManagerId = await seedUser('peer-mgr');
  const agentId = await seedUser('agent');
  await db.insert(orgMembers).values([
    {
      orgId: org.id,
      userId: managerId,
      role: 'manager',
      status: 'active',
    },
    {
      orgId: org.id,
      userId: peerManagerId,
      role: 'manager',
      status: 'active',
    },
    {
      orgId: org.id,
      userId: agentId,
      role: 'agent',
      status: 'active',
    },
  ]);
  return {
    ownerId,
    managerId,
    peerManagerId,
    agentId,
    orgId: org.id,
  };
}

/**
 * FK-safe cleanup for the org layer (mirrors packages/db/tests/org.test.ts).
 * Ledger first: credit_ledger.org_id is ON DELETE RESTRICT. Fences next:
 * workspace_mutation_fences.captured_org_id is also ON DELETE RESTRICT and is
 * written by createOrganization / changeMemberRole authority bumps.
 */
async function wipe(): Promise<void> {
  await db.delete(notifications);
  await db.delete(dataCleanupJobs);
  await db.delete(orgInvitations);
  await db.delete(workspaceMutationFences);
  await db.delete(orgMembers);
  await db.update(users).set({ activeOrgId: null });
  await db.delete(organizations);
  await db.delete(users);
}

beforeEach(wipe);

describe('setMemberCaps · cannot uncap self (H2)', () => {
  it('rejects a non-owner manager setting their own caps', async () => {
    const { managerId, orgId } = await seedTeamWithManagers();

    await expect(
      setMemberCaps({
        orgId,
        userId: managerId,
        actorUserId: managerId,
        caps: { video: null, message: null, touchup: null },
      }),
    ).rejects.toMatchObject({
      name: 'OrgError',
      code: 'cannot_cap_self',
    });

    const [row] = await db
      .select({
        video: orgMembers.monthlyVideoCap,
        message: orgMembers.monthlyMessageCap,
        touchup: orgMembers.monthlyTouchupCap,
      })
      .from(orgMembers)
      .where(eq(orgMembers.userId, managerId));
    expect(row?.video).toBeNull();
    expect(row?.message).toBeNull();
    expect(row?.touchup).toBeNull();
  });

  it('lets the owner set caps on a manager', async () => {
    const { ownerId, managerId, orgId } = await seedTeamWithManagers();

    await setMemberCaps({
      orgId,
      userId: managerId,
      actorUserId: ownerId,
      caps: { video: 3 },
    });

    const [row] = await db
      .select({ video: orgMembers.monthlyVideoCap })
      .from(orgMembers)
      .where(eq(orgMembers.userId, managerId));
    expect(row?.video).toBe(3);
  });
});

describe('changeMemberRole · cannot demote peer managers (M1)', () => {
  it('rejects a non-owner manager demoting a peer manager', async () => {
    const { managerId, peerManagerId, orgId } = await seedTeamWithManagers();

    await expect(
      changeMemberRole({
        orgId,
        userId: peerManagerId,
        role: 'agent',
        actorUserId: managerId,
      }),
    ).rejects.toMatchObject({
      name: 'OrgError',
      code: 'owner_only',
    });

    const [row] = await db
      .select({ role: orgMembers.role })
      .from(orgMembers)
      .where(eq(orgMembers.userId, peerManagerId));
    expect(row?.role).toBe('manager');
  });

  it('lets the owner demote a manager', async () => {
    const { ownerId, peerManagerId, orgId } = await seedTeamWithManagers();

    await changeMemberRole({
      orgId,
      userId: peerManagerId,
      role: 'agent',
      actorUserId: ownerId,
    });

    const [row] = await db
      .select({ role: orgMembers.role })
      .from(orgMembers)
      .where(eq(orgMembers.userId, peerManagerId));
    expect(row?.role).toBe('agent');
  });

  it('still lets a non-owner manager demote an agent to viewer', async () => {
    const { managerId, agentId, orgId } = await seedTeamWithManagers();

    await changeMemberRole({
      orgId,
      userId: agentId,
      role: 'viewer',
      actorUserId: managerId,
    });

    const [row] = await db
      .select({ role: orgMembers.role })
      .from(orgMembers)
      .where(eq(orgMembers.userId, agentId));
    expect(row?.role).toBe('viewer');
  });

  it('rejects a non-owner manager promoting to manager (defence in depth)', async () => {
    const { managerId, agentId, orgId } = await seedTeamWithManagers();

    await expect(
      changeMemberRole({
        orgId,
        userId: agentId,
        role: 'manager',
        actorUserId: managerId,
      }),
    ).rejects.toMatchObject({ code: 'owner_only' });
    expect(OrgError).toBeDefined();
  });
});
