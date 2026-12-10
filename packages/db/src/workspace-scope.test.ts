import { afterEach, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db } from './client';
import { listings, organizations, orgMembers, users } from './schema';
import {
  actorRecordPredicate,
  aggregateRecordPredicate,
  resolveWorkspaceScope,
  WorkspaceScopeUnavailableError,
  workspaceOrgId,
} from './workspace-scope';

let sequence = 0;
const createdUserIds: string[] = [];
const createdOrgIds: string[] = [];

afterEach(async () => {
  if (createdUserIds.length > 0) {
    await db.delete(listings).where(inArray(listings.userId, createdUserIds));
  }
  if (createdOrgIds.length > 0) {
    await db.delete(organizations).where(inArray(organizations.id, createdOrgIds));
  }
  if (createdUserIds.length > 0) {
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
  createdUserIds.length = 0;
  createdOrgIds.length = 0;
});

async function seedUser(label: string) {
  sequence += 1;
  const [user] = await db
    .insert(users)
    .values({
      email: `workspace-scope-${label}-${Date.now()}-${sequence}@test.local`,
    })
    .returning();
  createdUserIds.push(user!.id);
  return user!;
}

async function seedOrganization(ownerUserId: string) {
  const [organization] = await db
    .insert(organizations)
    .values({
      name: 'Workspace Scope Test',
      slug: `workspace-scope-${Date.now()}-${sequence}`,
      ownerUserId,
    })
    .returning();
  createdOrgIds.push(organization!.id);
  return organization!;
}

async function setActiveMembership(args: {
  userId: string;
  orgId: string;
  role: 'manager' | 'agent' | 'viewer';
}) {
  await db.insert(orgMembers).values({
    userId: args.userId,
    orgId: args.orgId,
    role: args.role,
    status: 'active',
  });
  await db
    .update(users)
    .set({ activeOrgId: args.orgId })
    .where(eq(users.id, args.userId));
}

describe('resolveWorkspaceScope', () => {
  it('resolves Personal only for an actor with no active organization', async () => {
    const user = await seedUser('personal');

    await expect(resolveWorkspaceScope(user.id, db)).resolves.toEqual({
      kind: 'personal',
      userId: user.id,
    });
  });

  it('resolves Team only from the actor active organization and an active membership', async () => {
    const owner = await seedUser('owner');
    const member = await seedUser('member');
    const organization = await seedOrganization(owner.id);
    await setActiveMembership({
      userId: owner.id,
      orgId: organization.id,
      role: 'manager',
    });
    await setActiveMembership({
      userId: member.id,
      orgId: organization.id,
      role: 'agent',
    });

    await expect(resolveWorkspaceScope(member.id, db)).resolves.toEqual({
      kind: 'organization',
      orgId: organization.id,
      actorUserId: member.id,
      role: 'agent',
    });
  });

  it('returns a typed unavailable-Team error when active_org_id has no membership', async () => {
    const owner = await seedUser('dangling-owner');
    const actor = await seedUser('dangling-actor');
    const organization = await seedOrganization(owner.id);
    await db
      .update(users)
      .set({ activeOrgId: organization.id })
      .where(eq(users.id, actor.id));

    const resolution = resolveWorkspaceScope(actor.id, db);
    await expect(resolution).rejects.toBeInstanceOf(WorkspaceScopeUnavailableError);
    await expect(resolution).rejects.toMatchObject({
      code: 'WORKSPACE_SCOPE_UNAVAILABLE',
      actorUserId: actor.id,
      requestedOrgId: organization.id,
      reason: 'membership-missing',
    });
  });

  it('returns a typed unavailable-Team error for an inactive selected membership', async () => {
    const owner = await seedUser('inactive-owner');
    const actor = await seedUser('inactive-actor');
    const organization = await seedOrganization(owner.id);
    await db.insert(orgMembers).values({
      userId: actor.id,
      orgId: organization.id,
      role: 'agent',
      status: 'removed',
    });
    await db
      .update(users)
      .set({ activeOrgId: organization.id })
      .where(eq(users.id, actor.id));

    await expect(resolveWorkspaceScope(actor.id, db)).rejects.toMatchObject({
      code: 'WORKSPACE_SCOPE_UNAVAILABLE',
      actorUserId: actor.id,
      requestedOrgId: organization.id,
      reason: 'membership-inactive',
    });
  });
});

describe('workspace predicates', () => {
  it('stamps Personal as null and Team as its immutable organization id', () => {
    expect(workspaceOrgId({ kind: 'personal', userId: 'user-1' })).toBeNull();
    expect(workspaceOrgId({
      kind: 'organization',
      orgId: 'org-1',
      actorUserId: 'user-1',
      role: 'viewer',
    })).toBe('org-1');
  });

  it('keeps actor views assigned to the actor while Manager aggregate views span the Team', async () => {
    const owner = await seedUser('predicate-owner');
    const member = await seedUser('predicate-member');
    const organization = await seedOrganization(owner.id);
    await setActiveMembership({
      userId: owner.id,
      orgId: organization.id,
      role: 'manager',
    });
    await setActiveMembership({
      userId: member.id,
      orgId: organization.id,
      role: 'agent',
    });

    const [ownerListing, memberListing, personalListing] = await db
      .insert(listings)
      .values([
        {
          userId: owner.id,
          orgId: organization.id,
          slug: `owner-${sequence}`,
          addressFull: 'Owner Team Listing',
        },
        {
          userId: member.id,
          orgId: organization.id,
          slug: `member-${sequence}`,
          addressFull: 'Member Team Listing',
        },
        {
          userId: member.id,
          orgId: null,
          slug: `personal-${sequence}`,
          addressFull: 'Member Personal Listing',
        },
      ])
      .returning();

    const managerScope = {
      kind: 'organization' as const,
      orgId: organization.id,
      actorUserId: owner.id,
      role: 'manager' as const,
    };
    const agentScope = {
      kind: 'organization' as const,
      orgId: organization.id,
      actorUserId: member.id,
      role: 'agent' as const,
    };
    const viewerScope = {
      kind: 'organization' as const,
      orgId: organization.id,
      actorUserId: member.id,
      role: 'viewer' as const,
    };
    const personalScope = {
      kind: 'personal' as const,
      userId: member.id,
    };

    const actorRows = await db
      .select({ id: listings.id })
      .from(listings)
      .where(actorRecordPredicate(agentScope, listings));
    expect(actorRows.map((row) => row.id)).toContain(memberListing!.id);
    expect(actorRows.map((row) => row.id)).not.toContain(ownerListing!.id);
    expect(actorRows.map((row) => row.id)).not.toContain(personalListing!.id);

    const managerRows = await db
      .select({ id: listings.id })
      .from(listings)
      .where(aggregateRecordPredicate(managerScope, listings));
    expect(managerRows.map((row) => row.id)).toEqual(
      expect.arrayContaining([ownerListing!.id, memberListing!.id]),
    );
    expect(managerRows.map((row) => row.id)).not.toContain(personalListing!.id);

    const agentRows = await db
      .select({ id: listings.id })
      .from(listings)
      .where(aggregateRecordPredicate(agentScope, listings));
    expect(agentRows.map((row) => row.id)).toContain(memberListing!.id);
    expect(agentRows.map((row) => row.id)).not.toContain(ownerListing!.id);

    const viewerRows = await db
      .select({ id: listings.id })
      .from(listings)
      .where(aggregateRecordPredicate(viewerScope, listings));
    expect(viewerRows.map((row) => row.id)).toEqual(
      expect.arrayContaining([ownerListing!.id, memberListing!.id]),
    );
    expect(viewerRows.map((row) => row.id)).not.toContain(personalListing!.id);

    const personalRows = await db
      .select({ id: listings.id })
      .from(listings)
      .where(aggregateRecordPredicate(personalScope, listings));
    expect(personalRows.map((row) => row.id)).toEqual([personalListing!.id]);
  });
});
