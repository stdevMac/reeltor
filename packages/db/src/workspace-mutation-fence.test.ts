import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  abortKnownProviderFailure,
  abortWorkspaceMutationLease,
  acquireWorkspaceMutationLease,
  acquireWorkspaceProviderLease,
  beginProviderMutation,
  changeMemberRole,
  db,
  finalizeReconciledWorkspaceMutation,
  finalizeWorkspaceMutation,
  getWorkspaceMutationStatus,
  markProviderOutcomeUnknown,
  orgMembers,
  organizations,
  reconcileWorkspaceMutation,
  restoreWorkspaceMutationLease,
  setActiveOrg,
  users,
  workspaceMutationFences,
  WorkspaceMutationInProgressError,
  WorkspaceMutationLeaseLostError,
  WorkspaceMutationViewerError,
} from './index';

function unique(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

async function seedUser() {
  const [user] = await db.insert(users).values({
    email: `${unique('fence')}@test.local`,
  }).returning();
  if (!user) throw new Error('user seed failed');
  return user;
}

async function seedTeamMember(role: 'agent' | 'viewer') {
  const owner = await seedUser();
  const member = await seedUser();
  const [org] = await db.insert(organizations).values({
    name: 'Fence Team',
    slug: unique('fence-team'),
    ownerUserId: owner.id,
  }).returning();
  if (!org) throw new Error('org seed failed');
  await db.insert(orgMembers).values([
    { orgId: org.id, userId: owner.id, role: 'manager', status: 'active' },
    { orgId: org.id, userId: member.id, role, status: 'active' },
  ]);
  await db.update(users).set({ activeOrgId: org.id }).where(eq(users.id, member.id));
  return { owner, member, org };
}

describe('workspace mutation fence', () => {
  beforeEach(async () => {
    await db.delete(workspaceMutationFences);
    await db.update(users).set({ activeOrgId: null });
    await db.delete(orgMembers);
    await db.delete(organizations);
    await db.delete(users);
  });

  afterEach(async () => {
    await db.delete(workspaceMutationFences);
  });

  it('rejects a Viewer and leaves no lease', async () => {
    const { owner, member } = await seedTeamMember('viewer');
    await expect(acquireWorkspaceMutationLease(member.id, {
      kind: 'kapso',
      operationKey: unique('kapso'),
      reservedTtlMs: 30_000,
    })).rejects.toBeInstanceOf(WorkspaceMutationViewerError);
    const active = (await db.select().from(workspaceMutationFences))
      .filter((row) => row.phase !== null);
    expect(active).toEqual([]);
  });

  it('captures and returns the exact authoritative scope', async () => {
    const { owner, member, org } = await seedTeamMember('agent');
    const lease = await acquireWorkspaceMutationLease(member.id, {
      kind: 'kapso',
      operationKey: unique('kapso'),
      reservedTtlMs: 30_000,
    });
    expect(lease.scope).toEqual({
      kind: 'organization',
      orgId: org.id,
      actorUserId: member.id,
      role: 'agent',
    });
  });

  it('blocks workspace switching and role demotion until a reserved lease aborts', async () => {
    const { owner, member, org } = await seedTeamMember('agent');
    const lease = await acquireWorkspaceMutationLease(member.id, {
      kind: 'stripe',
      operationKey: unique('checkout'),
      reservedTtlMs: 30_000,
    });

    await expect(setActiveOrg({ userId: member.id, orgId: null }))
      .rejects.toBeInstanceOf(WorkspaceMutationInProgressError);
    await expect(changeMemberRole({ orgId: org.id, userId: member.id, role: 'viewer', actorUserId: owner.id }))
      .rejects.toBeInstanceOf(WorkspaceMutationInProgressError);

    await abortWorkspaceMutationLease(lease);
    await expect(changeMemberRole({ orgId: org.id, userId: member.id, role: 'viewer', actorUserId: owner.id }))
      .resolves.toBeUndefined();
  });

  it('reaps only an expired reserved lease and fences its stale token by epoch', async () => {
    const { owner, member } = await seedTeamMember('agent');
    const lease = await acquireWorkspaceMutationLease(member.id, {
      kind: 'stripe',
      operationKey: unique('checkout'),
      reservedTtlMs: 30_000,
    });
    await db.update(workspaceMutationFences).set({
      leaseExpiresAt: new Date(Date.now() - 1_000),
    }).where(eq(workspaceMutationFences.userId, member.id));

    await expect(setActiveOrg({ userId: member.id, orgId: null })).resolves.toBeUndefined();
    await expect(beginProviderMutation(lease, { providerTtlMs: 30_000 }))
      .rejects.toBeInstanceOf(WorkspaceMutationLeaseLostError);
  });

  it('promotes an expired provider call to resolution_required and keeps transitions blocked', async () => {
    const { owner, member } = await seedTeamMember('agent');
    const lease = await acquireWorkspaceMutationLease(member.id, {
      kind: 'kapso',
      operationKey: unique('kapso'),
      reservedTtlMs: 30_000,
    });
    await beginProviderMutation(lease, { providerTtlMs: 30_000 });
    await db.update(workspaceMutationFences).set({
      leaseExpiresAt: new Date(Date.now() - 1_000),
    }).where(eq(workspaceMutationFences.userId, member.id));

    await expect(setActiveOrg({ userId: member.id, orgId: null }))
      .rejects.toBeInstanceOf(WorkspaceMutationInProgressError);
    const [fence] = await db.select().from(workspaceMutationFences)
      .where(eq(workspaceMutationFences.userId, member.id));
    expect(fence?.phase).toBe('resolution_required');
  });

  it('finalizes domain writes and releases the fence atomically', async () => {
    const user = await seedUser();
    const lease = await acquireWorkspaceMutationLease(user.id, {
      kind: 'stripe',
      operationKey: unique('checkout'),
      reservedTtlMs: 30_000,
    });
    await beginProviderMutation(lease, { providerTtlMs: 30_000 });

    await finalizeWorkspaceMutation(lease, async (tx, scope) => {
      expect(scope).toBe(lease.scope);
      await tx.update(users).set({ brandName: 'Finalized' }).where(eq(users.id, user.id));
    });

    const [updated] = await db.select().from(users).where(eq(users.id, user.id));
    expect(updated?.brandName).toBe('Finalized');
    const [fence] = await db.select().from(workspaceMutationFences)
      .where(eq(workspaceMutationFences.userId, user.id));
    expect(fence?.leaseToken).toBeNull();
  });

  it('never lets stale token A clear a newer token B', async () => {
    const user = await seedUser();
    const first = await acquireWorkspaceMutationLease(user.id, {
      kind: 'stripe', operationKey: unique('a'), reservedTtlMs: 30_000,
    });
    await abortWorkspaceMutationLease(first);
    const second = await acquireWorkspaceMutationLease(user.id, {
      kind: 'stripe', operationKey: unique('b'), reservedTtlMs: 30_000,
    });

    await expect(abortWorkspaceMutationLease(first))
      .rejects.toBeInstanceOf(WorkspaceMutationLeaseLostError);
    const [fence] = await db.select().from(workspaceMutationFences)
      .where(eq(workspaceMutationFences.userId, user.id));
    expect(fence?.leaseToken).toBe(second.leaseToken);
  });

  it('returns an audit-safe status without exposing the raw lease token', async () => {
    const user = await seedUser();
    const lease = await acquireWorkspaceMutationLease(user.id, {
      kind: 'stripe_checkout',
      operationKey: unique('checkout'),
      reservedTtlMs: 30_000,
    });
    await beginProviderMutation(lease, { providerTtlMs: 30_000 });
    await db.update(workspaceMutationFences).set({
      leaseExpiresAt: new Date(Date.now() - 1_000),
    }).where(eq(workspaceMutationFences.userId, user.id));
    await expect(setActiveOrg({ userId: user.id, orgId: null }))
      .rejects.toBeInstanceOf(WorkspaceMutationInProgressError);

    const status = await getWorkspaceMutationStatus(user.id);
    expect(status).toMatchObject({
      state: 'active',
      phase: 'resolution_required',
      kind: 'stripe_checkout',
      authorityEpoch: lease.authorityEpoch.toString(),
      scope: { kind: 'personal' },
    });
    expect(status.state === 'active' && status.leaseReference).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(status)).not.toContain(lease.leaseToken);
  });

  it('requires the exact epoch and redacted lease reference to reconcile', async () => {
    const user = await seedUser();
    const lease = await acquireWorkspaceMutationLease(user.id, {
      kind: 'kapso_return', operationKey: unique('return'), reservedTtlMs: 30_000,
    });
    await beginProviderMutation(lease, { providerTtlMs: 30_000 });
    await db.update(workspaceMutationFences).set({ phase: 'resolution_required' })
      .where(eq(workspaceMutationFences.userId, user.id));
    const status = await getWorkspaceMutationStatus(user.id);
    if (status.state !== 'active') throw new Error('expected active status');

    await expect(reconcileWorkspaceMutation({
      userId: user.id,
      authorityEpoch: status.authorityEpoch,
      leaseReference: '0'.repeat(64),
      outcome: 'confirmed_failure',
      reason: 'Kapso confirms that no webhook was registered.',
    })).rejects.toBeInstanceOf(WorkspaceMutationLeaseLostError);
    await expect(reconcileWorkspaceMutation({
      userId: user.id,
      authorityEpoch: (lease.authorityEpoch + 1n).toString(),
      leaseReference: status.leaseReference,
      outcome: 'confirmed_failure',
      reason: 'Kapso confirms that no webhook was registered.',
    })).rejects.toBeInstanceOf(WorkspaceMutationLeaseLostError);
  });

  it('reconciles confirmed success atomically and confirmed failure clears only', async () => {
    const successUser = await seedUser();
    const successLease = await acquireWorkspaceMutationLease(successUser.id, {
      kind: 'kapso_return', operationKey: unique('return'), reservedTtlMs: 30_000,
    });
    await beginProviderMutation(successLease, { providerTtlMs: 30_000 });
    await db.update(workspaceMutationFences).set({ phase: 'resolution_required' })
      .where(eq(workspaceMutationFences.userId, successUser.id));
    const successStatus = await getWorkspaceMutationStatus(successUser.id);
    if (successStatus.state !== 'active') throw new Error('expected active status');
    await reconcileWorkspaceMutation({
      userId: successUser.id,
      authorityEpoch: successStatus.authorityEpoch,
      leaseReference: successStatus.leaseReference,
      outcome: 'confirmed_success',
      reason: 'Kapso operator verified the exact webhook registration.',
    }, async (tx, scope) => {
      expect(scope).toEqual(successLease.scope);
      await tx.update(users).set({ brandName: 'Reconciled' })
        .where(eq(users.id, successUser.id));
    });
    expect((await db.select().from(users).where(eq(users.id, successUser.id)))[0]?.brandName)
      .toBe('Reconciled');

    const failureUser = await seedUser();
    const failureLease = await acquireWorkspaceMutationLease(failureUser.id, {
      kind: 'stripe_checkout', operationKey: unique('checkout'), reservedTtlMs: 30_000,
    });
    await beginProviderMutation(failureLease, { providerTtlMs: 30_000 });
    await db.update(workspaceMutationFences).set({ phase: 'resolution_required' })
      .where(eq(workspaceMutationFences.userId, failureUser.id));
    const failureStatus = await getWorkspaceMutationStatus(failureUser.id);
    if (failureStatus.state !== 'active') throw new Error('expected active status');
    await reconcileWorkspaceMutation({
      userId: failureUser.id,
      authorityEpoch: failureStatus.authorityEpoch,
      leaseReference: failureStatus.leaseReference,
      outcome: 'confirmed_failure',
      reason: 'Stripe dashboard confirms that no Checkout session was created.',
    });
    expect((await getWorkspaceMutationStatus(failureUser.id)).state).toBe('idle');
  });

  it('rejects unsafe reconciliation reasons and ordinary resolution paths', async () => {
    const user = await seedUser();
    const lease = await acquireWorkspaceMutationLease(user.id, {
      kind: 'stripe_checkout', operationKey: unique('checkout'), reservedTtlMs: 30_000,
    });
    await beginProviderMutation(lease, { providerTtlMs: 30_000 });
    await db.update(workspaceMutationFences).set({ phase: 'resolution_required' })
      .where(eq(workspaceMutationFences.userId, user.id));
    const status = await getWorkspaceMutationStatus(user.id);
    if (status.state !== 'active') throw new Error('expected active status');

    await expect(reconcileWorkspaceMutation({
      userId: user.id,
      authorityEpoch: status.authorityEpoch,
      leaseReference: status.leaseReference,
      outcome: 'confirmed_failure',
      reason: 'ok',
    })).rejects.toThrow(/reason/i);
    await expect(abortKnownProviderFailure(lease))
      .rejects.toBeInstanceOf(WorkspaceMutationLeaseLostError);
    await expect(finalizeWorkspaceMutation(lease, async () => undefined))
      .rejects.toBeInstanceOf(WorkspaceMutationLeaseLostError);
  });

  it('acquireWorkspaceProviderLease binds exact token/epoch/opKey/kind and runs domain callback', async () => {
    const user = await seedUser();
    const operationKey = unique('ops-request');
    let callbackPhase: string | null = null;
    const lease = await acquireWorkspaceProviderLease(
      user.id,
      {
        kind: 'ops_assistant_request',
        operationKey,
        providerTtlMs: 30_000,
      },
      async (tx, acquired) => {
        const [fence] = await tx
          .select()
          .from(workspaceMutationFences)
          .where(eq(workspaceMutationFences.userId, user.id));
        callbackPhase = fence?.phase ?? null;
        expect(acquired.leaseToken).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
        );
        expect(acquired.operationKey).toBe(operationKey);
        expect(acquired.kind).toBe('ops_assistant_request');
        await tx
          .update(users)
          .set({ brandName: 'provider-bound' })
          .where(eq(users.id, user.id));
      },
    );

    expect(callbackPhase).toBe('provider_in_flight');
    expect(lease.operationKey).toBe(operationKey);
    expect(lease.kind).toBe('ops_assistant_request');
    const restored = await restoreWorkspaceMutationLease({
      userId: user.id,
      leaseToken: lease.leaseToken,
      authorityEpoch: lease.authorityEpoch,
      operationKey: lease.operationKey,
      kind: lease.kind,
    });
    expect(restored.leaseToken).toBe(lease.leaseToken);
    expect(restored.authorityEpoch).toBe(lease.authorityEpoch);
    await expect(
      restoreWorkspaceMutationLease({
        userId: user.id,
        leaseToken: lease.leaseToken,
        authorityEpoch: lease.authorityEpoch + 1n,
        operationKey: lease.operationKey,
        kind: lease.kind,
      }),
    ).rejects.toBeInstanceOf(WorkspaceMutationLeaseLostError);
    await expect(
      restoreWorkspaceMutationLease({
        userId: user.id,
        leaseToken: lease.leaseToken,
        authorityEpoch: lease.authorityEpoch,
        operationKey: 'wrong-op',
        kind: lease.kind,
      }),
    ).rejects.toBeInstanceOf(WorkspaceMutationLeaseLostError);
    await expect(
      restoreWorkspaceMutationLease({
        userId: user.id,
        leaseToken: lease.leaseToken,
        authorityEpoch: lease.authorityEpoch,
        operationKey: lease.operationKey,
        kind: 'wrong_kind',
      }),
    ).rejects.toBeInstanceOf(WorkspaceMutationLeaseLostError);
  });

  it('markProviderOutcomeUnknown dual-phase runs callback then leaves resolution_required', async () => {
    const user = await seedUser();
    const lease = await acquireWorkspaceProviderLease(
      user.id,
      {
        kind: 'ops_assistant_request',
        operationKey: unique('ops-request'),
        providerTtlMs: 30_000,
      },
      async () => undefined,
    );
    let seenPhase: string | null = null;
    await markProviderOutcomeUnknown(lease, async (tx) => {
      const [fence] = await tx
        .select()
        .from(workspaceMutationFences)
        .where(eq(workspaceMutationFences.userId, user.id));
      seenPhase = fence?.phase ?? null;
      await tx
        .update(users)
        .set({ brandName: 'quarantined' })
        .where(eq(users.id, user.id));
    });
    // Callback observes pre-update phase (provider_in_flight dual-phase).
    expect(seenPhase).toBe('provider_in_flight');
    const status = await getWorkspaceMutationStatus(user.id);
    expect(status).toMatchObject({
      state: 'active',
      phase: 'resolution_required',
    });
    expect(
      (await db.select().from(users).where(eq(users.id, user.id)))[0]
        ?.brandName,
    ).toBe('quarantined');
  });

  it('finalizeReconciledWorkspaceMutation clears exact resolution_required after callback', async () => {
    const user = await seedUser();
    const lease = await acquireWorkspaceProviderLease(
      user.id,
      {
        kind: 'ops_assistant_request',
        operationKey: unique('ops-request'),
        providerTtlMs: 30_000,
      },
      async () => undefined,
    );
    await markProviderOutcomeUnknown(lease);
    await finalizeReconciledWorkspaceMutation(lease, async (tx) => {
      await tx
        .update(users)
        .set({ brandName: 'reconciled-terminal' })
        .where(eq(users.id, user.id));
    });
    await expect(getWorkspaceMutationStatus(user.id)).resolves.toMatchObject({
      state: 'idle',
    });
    expect(
      (await db.select().from(users).where(eq(users.id, user.id)))[0]
        ?.brandName,
    ).toBe('reconciled-terminal');
  });

  it('bounds concurrent provider leases to a single in-flight fixture per actor', async () => {
    const user = await seedUser();
    const first = await acquireWorkspaceProviderLease(
      user.id,
      {
        kind: 'ops_assistant_request',
        operationKey: unique('ops-a'),
        providerTtlMs: 30_000,
      },
      async () => undefined,
    );
    await expect(
      acquireWorkspaceProviderLease(
        user.id,
        {
          kind: 'ops_assistant_request',
          operationKey: unique('ops-b'),
          providerTtlMs: 30_000,
        },
        async () => undefined,
      ),
    ).rejects.toBeInstanceOf(WorkspaceMutationInProgressError);
    const active = (await db.select().from(workspaceMutationFences)).filter(
      (row) => row.phase !== null && row.userId === user.id,
    );
    expect(active).toHaveLength(1);
    expect(active[0]?.leaseToken).toBe(first.leaseToken);
    expect(active[0]?.operationKey).toBe(first.operationKey);
  });
});
