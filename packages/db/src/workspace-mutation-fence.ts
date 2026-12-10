import { createHash, randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { db } from './client';
import { recordAdminAction, type AdminActionInput } from './admin-audit';
import {
  adminAuditLog,
  workspaceMutationFences,
  workspaceMutationReconciliationReceipts,
  type WorkspaceMutationFence,
} from './schema';
import {
  lockWorkspaceTransition,
  resolveWorkspaceScope,
  type WorkspaceScope,
} from './workspace-scope';
import { quarantineIssuedWorkspaceUploadIntents } from './workspace-upload-intents';

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class WorkspaceMutationViewerError extends Error {
  readonly code = 'viewer_read_only' as const;
  constructor() {
    super('viewer role is read-only');
    this.name = 'WorkspaceMutationViewerError';
  }
}

export class WorkspaceMutationInProgressError extends Error {
  readonly code = 'workspace_mutation_in_progress' as const;
  constructor(readonly phase: WorkspaceMutationFence['phase']) {
    super(`workspace mutation is ${phase ?? 'active'}`);
    this.name = 'WorkspaceMutationInProgressError';
  }
}

export class WorkspaceMutationLeaseLostError extends Error {
  readonly code = 'workspace_mutation_lease_lost' as const;
  constructor() {
    super('workspace mutation lease is stale or no longer owned');
    this.name = 'WorkspaceMutationLeaseLostError';
  }
}

export interface WorkspaceMutationLease {
  userId: string;
  leaseToken: string;
  authorityEpoch: bigint;
  operationKey: string;
  kind: string;
  scope: WorkspaceScope;
}

export type WorkspaceMutationStatus =
  | { state: 'idle'; authorityEpoch: string }
  | {
      state: 'active';
      authorityEpoch: string;
      leaseReference: string;
      operationKey: string;
      kind: string;
      phase: NonNullable<WorkspaceMutationFence['phase']>;
      scope:
        | { kind: 'personal' }
        | { kind: 'organization'; orgId: string; role: NonNullable<WorkspaceMutationFence['capturedRole']> };
      leaseExpiresAt: Date;
      startedAt: Date;
    };

const idlePatch = {
  leaseToken: null,
  operationKey: null,
  kind: null,
  phase: null,
  capturedScopeKind: null,
  capturedOrgId: null,
  capturedRole: null,
  leaseExpiresAt: null,
  heartbeatAt: null,
  startedAt: null,
} as const;

async function databaseNow(tx: Transaction): Promise<Date> {
  const rows = await tx.execute<{ now: Date }>(
    sql`SELECT clock_timestamp() AS now`,
  );
  const value = rows[0]?.now;
  return value instanceof Date ? value : new Date(String(value));
}

async function lockedFence(
  tx: Transaction,
  userId: string,
): Promise<WorkspaceMutationFence> {
  await tx
    .insert(workspaceMutationFences)
    .values({ userId })
    .onConflictDoNothing({ target: workspaceMutationFences.userId });
  const [fence] = await tx
    .select()
    .from(workspaceMutationFences)
    .where(eq(workspaceMutationFences.userId, userId))
    .for('update');
  if (!fence) throw new Error(`workspace mutation fence missing: ${userId}`);
  return fence;
}

async function normalizeExpiredFence(
  tx: Transaction,
  fence: WorkspaceMutationFence,
): Promise<WorkspaceMutationFence> {
  if (!fence.phase || !fence.leaseExpiresAt) return fence;
  const now = await databaseNow(tx);
  if (fence.leaseExpiresAt.getTime() > now.getTime()) return fence;

  if (fence.phase === 'reserved') {
    const [cleared] = await tx
      .update(workspaceMutationFences)
      .set({ ...idlePatch, updatedAt: now })
      .where(
        and(
          eq(workspaceMutationFences.userId, fence.userId),
          eq(workspaceMutationFences.leaseToken, fence.leaseToken!),
          eq(workspaceMutationFences.phase, 'reserved'),
        ),
      )
      .returning();
    return cleared ?? fence;
  }

  if (fence.phase === 'provider_in_flight') {
    const [ambiguous] = await tx
      .update(workspaceMutationFences)
      .set({ phase: 'resolution_required', updatedAt: now })
      .where(
        and(
          eq(workspaceMutationFences.userId, fence.userId),
          eq(workspaceMutationFences.leaseToken, fence.leaseToken!),
          eq(workspaceMutationFences.phase, 'provider_in_flight'),
        ),
      )
      .returning();
    return ambiguous ?? fence;
  }

  return fence;
}

function capturedScope(fence: WorkspaceMutationFence): WorkspaceScope {
  if (fence.capturedScopeKind === 'personal') {
    return { kind: 'personal', userId: fence.userId };
  }
  if (
    fence.capturedScopeKind === 'organization' &&
    fence.capturedOrgId &&
    fence.capturedRole
  ) {
    return {
      kind: 'organization',
      orgId: fence.capturedOrgId,
      actorUserId: fence.userId,
      role: fence.capturedRole,
    };
  }
  throw new WorkspaceMutationLeaseLostError();
}

function sameScope(left: WorkspaceScope, right: WorkspaceScope): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'personal' && right.kind === 'personal') {
    return left.userId === right.userId;
  }
  return (
    left.kind === 'organization' &&
    right.kind === 'organization' &&
    left.orgId === right.orgId &&
    left.actorUserId === right.actorUserId &&
    left.role === right.role
  );
}

function leaseReference(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

async function validateOwnedLease(
  tx: Transaction,
  lease: WorkspaceMutationLease,
  allowedPhases: Array<NonNullable<WorkspaceMutationFence['phase']>>,
): Promise<WorkspaceMutationFence> {
  let fence = await lockedFence(tx, lease.userId);
  fence = await normalizeExpiredFence(tx, fence);
  if (
    fence.leaseToken !== lease.leaseToken ||
    fence.authorityEpoch !== lease.authorityEpoch ||
    fence.operationKey !== lease.operationKey ||
    fence.kind !== lease.kind ||
    !fence.phase ||
    !allowedPhases.includes(fence.phase)
  ) {
    throw new WorkspaceMutationLeaseLostError();
  }
  const liveScope = await resolveWorkspaceScope(lease.userId, tx);
  if (
    (liveScope.kind === 'organization' && liveScope.role === 'viewer') ||
    !sameScope(liveScope, capturedScope(fence))
  ) {
    throw new WorkspaceMutationLeaseLostError();
  }
  return fence;
}

/**
 * Atomically wins live workspace authority at the first provider boundary and
 * persists the caller's domain transition in the same transaction. There is
 * no pre-provider reserved window: the transition lock decides whether this
 * provider call or an authority change wins.
 */
export async function acquireWorkspaceProviderLease(
  userId: string,
  input: { operationKey: string; kind: string; providerTtlMs: number },
  callback: (
    tx: Transaction,
    lease: WorkspaceMutationLease,
    scope: WorkspaceScope,
  ) => Promise<void>,
): Promise<WorkspaceMutationLease> {
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, userId);
    let fence = await lockedFence(tx, userId);
    fence = await normalizeExpiredFence(tx, fence);
    if (fence.phase) throw new WorkspaceMutationInProgressError(fence.phase);

    const scope = await resolveWorkspaceScope(userId, tx);
    if (scope.kind === 'organization' && scope.role === 'viewer') {
      throw new WorkspaceMutationViewerError();
    }
    const now = await databaseNow(tx);
    const lease: WorkspaceMutationLease = {
      userId,
      leaseToken: randomUUID(),
      authorityEpoch: fence.authorityEpoch,
      operationKey: input.operationKey,
      kind: input.kind,
      scope,
    };
    const updated = await tx
      .update(workspaceMutationFences)
      .set({
        leaseToken: lease.leaseToken,
        operationKey: lease.operationKey,
        kind: lease.kind,
        phase: 'provider_in_flight',
        capturedScopeKind: scope.kind,
        capturedOrgId: scope.kind === 'organization' ? scope.orgId : null,
        capturedRole: scope.kind === 'organization' ? scope.role : null,
        leaseExpiresAt: new Date(now.getTime() + input.providerTtlMs),
        heartbeatAt: now,
        startedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(workspaceMutationFences.userId, userId),
          sql`${workspaceMutationFences.phase} IS NULL`,
        ),
      )
      .returning({ userId: workspaceMutationFences.userId });
    if (updated.length !== 1) {
      throw new WorkspaceMutationInProgressError(fence.phase);
    }
    await callback(tx, lease, scope);
    return lease;
  });
}

/** Restore an exact private lease binding from durable domain metadata. */
export async function restoreWorkspaceMutationLease(input: {
  userId: string;
  leaseToken: string;
  authorityEpoch: bigint;
  operationKey: string;
  kind: string;
}): Promise<WorkspaceMutationLease> {
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, input.userId);
    let fence = await lockedFence(tx, input.userId);
    fence = await normalizeExpiredFence(tx, fence);
    const lease: WorkspaceMutationLease = {
      ...input,
      scope: capturedScope(fence),
    };
    await validateOwnedLease(tx, lease, [
      'provider_in_flight',
      'resolution_required',
    ]);
    return lease;
  });
}

export async function acquireWorkspaceMutationLease(
  userId: string,
  input: { operationKey: string; kind: string; reservedTtlMs: number },
): Promise<WorkspaceMutationLease> {
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, userId);
    let fence = await lockedFence(tx, userId);
    fence = await normalizeExpiredFence(tx, fence);
    if (fence.phase) throw new WorkspaceMutationInProgressError(fence.phase);

    const scope = await resolveWorkspaceScope(userId, tx);
    if (scope.kind === 'organization' && scope.role === 'viewer') {
      throw new WorkspaceMutationViewerError();
    }
    const now = await databaseNow(tx);
    const leaseToken = randomUUID();
    const expires = new Date(now.getTime() + input.reservedTtlMs);
    await tx
      .update(workspaceMutationFences)
      .set({
        leaseToken,
        operationKey: input.operationKey,
        kind: input.kind,
        phase: 'reserved',
        capturedScopeKind: scope.kind,
        capturedOrgId: scope.kind === 'organization' ? scope.orgId : null,
        capturedRole: scope.kind === 'organization' ? scope.role : null,
        leaseExpiresAt: expires,
        heartbeatAt: now,
        startedAt: now,
        updatedAt: now,
      })
      .where(eq(workspaceMutationFences.userId, userId));
    return {
      userId,
      leaseToken,
      authorityEpoch: fence.authorityEpoch,
      operationKey: input.operationKey,
      kind: input.kind,
      scope,
    };
  });
}

export function beginProviderMutation(
  lease: WorkspaceMutationLease,
  input: { providerTtlMs: number },
): Promise<void>;
export function beginProviderMutation<T>(
  lease: WorkspaceMutationLease,
  input: { providerTtlMs: number },
  callback: (tx: Transaction, scope: WorkspaceScope) => Promise<T>,
): Promise<T>;
export async function beginProviderMutation<T>(
  lease: WorkspaceMutationLease,
  input: { providerTtlMs: number },
  callback?: (tx: Transaction, scope: WorkspaceScope) => Promise<T>,
): Promise<T | void> {
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, lease.userId);
    await validateOwnedLease(tx, lease, ['reserved']);
    const now = await databaseNow(tx);
    const updated = await tx
      .update(workspaceMutationFences)
      .set({
        phase: 'provider_in_flight',
        heartbeatAt: now,
        leaseExpiresAt: new Date(now.getTime() + input.providerTtlMs),
        updatedAt: now,
      })
      .where(
        and(
          eq(workspaceMutationFences.userId, lease.userId),
          eq(workspaceMutationFences.leaseToken, lease.leaseToken),
          eq(workspaceMutationFences.phase, 'reserved'),
        ),
      )
      .returning({ userId: workspaceMutationFences.userId });
    if (updated.length !== 1) throw new WorkspaceMutationLeaseLostError();
    return callback?.(tx, lease.scope);
  });
}

export async function updateProviderMutation<T>(
  lease: WorkspaceMutationLease,
  callback: (tx: Transaction, scope: WorkspaceScope) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, lease.userId);
    await validateOwnedLease(tx, lease, ['provider_in_flight']);
    return callback(tx, lease.scope);
  });
}

export async function heartbeatWorkspaceMutationLease(
  lease: WorkspaceMutationLease,
  ttlMs: number,
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, lease.userId);
    await validateOwnedLease(tx, lease, ['provider_in_flight']);
    const now = await databaseNow(tx);
    await tx.update(workspaceMutationFences).set({
      heartbeatAt: now,
      leaseExpiresAt: new Date(now.getTime() + ttlMs),
      updatedAt: now,
    }).where(and(
      eq(workspaceMutationFences.userId, lease.userId),
      eq(workspaceMutationFences.leaseToken, lease.leaseToken),
    ));
  });
}

export async function finalizeWorkspaceMutation<T>(
  lease: WorkspaceMutationLease,
  callback: (tx: Transaction, scope: WorkspaceScope) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, lease.userId);
    await validateOwnedLease(tx, lease, ['reserved', 'provider_in_flight']);
    const result = await callback(tx, lease.scope);
    const now = await databaseNow(tx);
    const cleared = await tx
      .update(workspaceMutationFences)
      .set({ ...idlePatch, updatedAt: now })
      .where(and(
        eq(workspaceMutationFences.userId, lease.userId),
        eq(workspaceMutationFences.leaseToken, lease.leaseToken),
        eq(workspaceMutationFences.authorityEpoch, lease.authorityEpoch),
      ))
      .returning({ userId: workspaceMutationFences.userId });
    if (cleared.length !== 1) throw new WorkspaceMutationLeaseLostError();
    return result;
  });
}

/**
 * Clear an exact resolution_required lease after the operator boundary has
 * authenticated the actor and durably recorded its evidence. The callback is
 * restricted by convention to terminal domain bookkeeping/recovered output.
 */
export async function finalizeReconciledWorkspaceMutation<T>(
  lease: WorkspaceMutationLease,
  callback: (tx: Transaction, scope: WorkspaceScope) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, lease.userId);
    await validateOwnedLease(tx, lease, ['resolution_required']);
    const result = await callback(tx, lease.scope);
    const now = await databaseNow(tx);
    const cleared = await tx
      .update(workspaceMutationFences)
      .set({ ...idlePatch, updatedAt: now })
      .where(
        and(
          eq(workspaceMutationFences.userId, lease.userId),
          eq(workspaceMutationFences.leaseToken, lease.leaseToken),
          eq(workspaceMutationFences.authorityEpoch, lease.authorityEpoch),
          eq(workspaceMutationFences.phase, 'resolution_required'),
        ),
      )
      .returning({ userId: workspaceMutationFences.userId });
    if (cleared.length !== 1) throw new WorkspaceMutationLeaseLostError();
    return result;
  });
}

export async function abortWorkspaceMutationLease(
  lease: WorkspaceMutationLease,
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, lease.userId);
    const fence = await lockedFence(tx, lease.userId);
    if (
      fence.leaseToken !== lease.leaseToken ||
      fence.authorityEpoch !== lease.authorityEpoch ||
      fence.phase !== 'reserved'
    ) {
      throw new WorkspaceMutationLeaseLostError();
    }
    const now = await databaseNow(tx);
    await tx.update(workspaceMutationFences).set({
      ...idlePatch,
      updatedAt: now,
    }).where(and(
      eq(workspaceMutationFences.userId, lease.userId),
      eq(workspaceMutationFences.leaseToken, lease.leaseToken),
    ));
  });
}

export async function abortKnownProviderFailure(
  lease: WorkspaceMutationLease,
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, lease.userId);
    await validateOwnedLease(tx, lease, ['provider_in_flight']);
    const now = await databaseNow(tx);
    await tx.update(workspaceMutationFences).set({ ...idlePatch, updatedAt: now })
      .where(and(
        eq(workspaceMutationFences.userId, lease.userId),
        eq(workspaceMutationFences.leaseToken, lease.leaseToken),
      ));
  });
}

export async function markProviderOutcomeUnknown<T = void>(
  lease: WorkspaceMutationLease,
  callback?: (tx: Transaction, scope: WorkspaceScope) => Promise<T>,
): Promise<T | undefined> {
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, lease.userId);
    await validateOwnedLease(tx, lease, [
      'provider_in_flight',
      'resolution_required',
    ]);
    const result = callback ? await callback(tx, lease.scope) : undefined;
    const now = await databaseNow(tx);
    const updated = await tx
      .update(workspaceMutationFences)
      .set({
        phase: 'resolution_required',
        updatedAt: now,
      })
      .where(
        and(
          eq(workspaceMutationFences.userId, lease.userId),
          eq(workspaceMutationFences.leaseToken, lease.leaseToken),
          eq(workspaceMutationFences.authorityEpoch, lease.authorityEpoch),
        ),
      )
      .returning({ userId: workspaceMutationFences.userId });
    if (updated.length !== 1) throw new WorkspaceMutationLeaseLostError();
    return result;
  });
}

/**
 * Audit-safe operator status under an already-open transition transaction.
 * Caller must hold `lockWorkspaceTransition` for this user. Normalizes
 * expired reserved/provider phases before returning. The raw lease token is
 * never returned.
 */
export async function getWorkspaceMutationStatusInTx(
  tx: Transaction,
  userId: string,
): Promise<WorkspaceMutationStatus> {
  let fence = await lockedFence(tx, userId);
  fence = await normalizeExpiredFence(tx, fence);
  if (!fence.phase) {
    return { state: 'idle', authorityEpoch: fence.authorityEpoch.toString() };
  }
  if (
    !fence.leaseToken ||
    !fence.operationKey ||
    !fence.kind ||
    !fence.leaseExpiresAt ||
    !fence.startedAt
  ) {
    throw new WorkspaceMutationLeaseLostError();
  }
  const scope = capturedScope(fence);
  return {
    state: 'active',
    authorityEpoch: fence.authorityEpoch.toString(),
    leaseReference: leaseReference(fence.leaseToken),
    operationKey: fence.operationKey,
    kind: fence.kind,
    phase: fence.phase,
    scope:
      scope.kind === 'personal'
        ? { kind: 'personal' }
        : { kind: 'organization', orgId: scope.orgId, role: scope.role },
    leaseExpiresAt: fence.leaseExpiresAt,
    startedAt: fence.startedAt,
  };
}

/**
 * Audit-safe operator status. The raw bearer-like lease token is never
 * returned; reconciliation uses its SHA-256 reference plus the exact epoch.
 */
export async function getWorkspaceMutationStatus(
  userId: string,
): Promise<WorkspaceMutationStatus> {
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, userId);
    return getWorkspaceMutationStatusInTx(tx, userId);
  });
}

export interface WorkspaceMutationReconciliation {
  userId: string;
  authorityEpoch: string;
  leaseReference: string;
  outcome: 'confirmed_failure' | 'confirmed_success';
  /** Human operator evidence for the audit record; never provider secrets. */
  reason: string;
  /** Completion evidence written in the same transaction as the fence clear. */
  completionAudit?: {
    actorUserId: string | null;
    actorEmail: string;
    kind?: string | null;
  };
}

type WorkspaceReconciliationDeps = {
  recordCompletionAudit?: (input: AdminActionInput) => Promise<void>;
};

async function findWorkspaceReconciliationReceipt(
  tx: Transaction,
  input: Pick<WorkspaceMutationReconciliation,
    'userId' | 'authorityEpoch' | 'leaseReference'>,
): Promise<{ outcome: 'confirmed_success' | 'confirmed_failure'; kind: string } | undefined> {
  let authorityEpoch: bigint;
  try {
    authorityEpoch = BigInt(input.authorityEpoch);
  } catch {
    return undefined;
  }
  const [receipt] = await tx
    .select({
      outcome: workspaceMutationReconciliationReceipts.outcome,
      kind: workspaceMutationReconciliationReceipts.kind,
    })
    .from(workspaceMutationReconciliationReceipts)
    .where(
      and(
        eq(workspaceMutationReconciliationReceipts.userId, input.userId),
        eq(workspaceMutationReconciliationReceipts.authorityEpoch, authorityEpoch),
        eq(workspaceMutationReconciliationReceipts.leaseReference, input.leaseReference),
      ),
    )
    .limit(1);
  return receipt;
}

async function recordWorkspaceReconciliationReceipt(
  tx: Transaction,
  input: WorkspaceMutationReconciliation,
  persistedKind: string,
  reconciledAt: Date,
): Promise<void> {
  await tx.insert(workspaceMutationReconciliationReceipts).values({
    userId: input.userId,
    authorityEpoch: BigInt(input.authorityEpoch),
    leaseReference: input.leaseReference,
    outcome: input.outcome,
    kind: persistedKind,
    reconciledAt,
  });
}

async function findWorkspaceCompletionAudit(
  tx: Transaction,
  input: Pick<WorkspaceMutationReconciliation,
    'userId' | 'authorityEpoch' | 'leaseReference' | 'outcome'>,
): Promise<{ id: string } | undefined> {
  const [existing] = await tx
    .select({ id: adminAuditLog.id })
    .from(adminAuditLog)
    .where(
      and(
        eq(adminAuditLog.action, 'workspace_mutation.reconciled'),
        eq(adminAuditLog.targetType, 'user'),
        eq(adminAuditLog.targetId, input.userId),
        sql`${adminAuditLog.metadata}->>'authorityEpoch' = ${input.authorityEpoch}`,
        sql`${adminAuditLog.metadata}->>'leaseReference' = ${input.leaseReference}`,
        sql`${adminAuditLog.metadata}->>'outcome' = ${input.outcome}`,
      ),
    )
    .limit(1);
  return existing;
}

async function ensureWorkspaceCompletionAudit(
  tx: Transaction,
  input: WorkspaceMutationReconciliation & {
    completionAudit: NonNullable<WorkspaceMutationReconciliation['completionAudit']>;
    persistedKind: string | null;
  },
  recorder: (input: AdminActionInput) => Promise<void>,
): Promise<void> {
  if (await findWorkspaceCompletionAudit(tx, input)) return;
  await recorder({
    actorUserId: input.completionAudit.actorUserId,
    actorEmail: input.completionAudit.actorEmail,
    action: 'workspace_mutation.reconciled',
    targetType: 'user',
    targetId: input.userId,
    metadata: {
      kind: input.persistedKind ?? input.completionAudit.kind ?? null,
      outcome: input.outcome,
      leaseReference: input.leaseReference,
      authorityEpoch: input.authorityEpoch,
    },
    tx,
  });
}

/**
 * Operator-only recovery primitive. The HTTP/operator boundary must authorize
 * the caller and persist `reason` in its audit log before exposing this API.
 * Ordinary finalize/abort paths intentionally cannot clear this phase.
 */
export async function reconcileWorkspaceMutation<T = void>(
  input: WorkspaceMutationReconciliation,
  callback?: (tx: Transaction, scope: WorkspaceScope) => Promise<T>,
  deps: WorkspaceReconciliationDeps = {},
): Promise<
  | { status: 'applied'; result: T | undefined }
  | { status: 'already_reconciled'; result: undefined }
> {
  const reason = input.reason.trim();
  if (reason.length < 12 || reason.length > 500 || /[\r\n\0]/.test(reason)) {
    throw new Error('reconciliation reason must be 12-500 single-line characters');
  }
  if (input.outcome === 'confirmed_failure' && callback) {
    throw new Error('confirmed failure reconciliation cannot apply domain writes');
  }
  let expectedEpoch: bigint;
  try {
    expectedEpoch = BigInt(input.authorityEpoch);
  } catch {
    throw new WorkspaceMutationLeaseLostError();
  }

  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, input.userId);
    const fence = await lockedFence(tx, input.userId);
    const leaseToken = fence.leaseToken;
    const persistedKind = fence.kind;
    const leaseDoesNotMatch =
      fence.phase !== 'resolution_required' ||
      !leaseToken ||
      !persistedKind ||
      fence.authorityEpoch !== expectedEpoch ||
      leaseReference(leaseToken) !== input.leaseReference;
    if (leaseDoesNotMatch) {
      const receipt = await findWorkspaceReconciliationReceipt(tx, input);
      if (receipt) {
        if (receipt.outcome !== input.outcome) {
          throw new WorkspaceMutationLeaseLostError();
        }
        if (input.completionAudit) {
          await ensureWorkspaceCompletionAudit(
            tx,
            {
              ...input,
              completionAudit: input.completionAudit,
              persistedKind: receipt.kind,
            },
            deps.recordCompletionAudit ?? recordAdminAction,
          );
        }
        return { status: 'already_reconciled' as const, result: undefined };
      }
      if (
        input.completionAudit &&
        await findWorkspaceCompletionAudit(tx, input)
      ) {
        return { status: 'already_reconciled' as const, result: undefined };
      }
      throw new WorkspaceMutationLeaseLostError();
    }
    if (!leaseToken || !persistedKind) {
      throw new WorkspaceMutationLeaseLostError();
    }
    if (input.outcome === 'confirmed_success' && !callback) {
      throw new Error('confirmed success reconciliation requires a domain callback');
    }
    const scope = capturedScope(fence);
    const liveScope = await resolveWorkspaceScope(input.userId, tx);
    if (!sameScope(liveScope, scope)) {
      throw new WorkspaceMutationLeaseLostError();
    }

    const result = callback ? await callback(tx, scope) : undefined;
    const now = await databaseNow(tx);
    const cleared = await tx
      .update(workspaceMutationFences)
      .set({ ...idlePatch, updatedAt: now })
      .where(
        and(
          eq(workspaceMutationFences.userId, input.userId),
          eq(workspaceMutationFences.leaseToken, leaseToken),
          eq(workspaceMutationFences.authorityEpoch, expectedEpoch),
          eq(workspaceMutationFences.phase, 'resolution_required'),
        ),
      )
      .returning({ userId: workspaceMutationFences.userId });
    if (cleared.length !== 1) throw new WorkspaceMutationLeaseLostError();
    await recordWorkspaceReconciliationReceipt(
      tx,
      input,
      persistedKind,
      now,
    );
    if (input.completionAudit) {
      await ensureWorkspaceCompletionAudit(
        tx,
        {
          ...input,
          completionAudit: input.completionAudit,
          persistedKind,
        },
        deps.recordCompletionAudit ?? recordAdminAction,
      );
    }
    return { status: 'applied' as const, result };
  });
}

/** Call only after taking lockWorkspaceTransition for this actor. */
export async function assertNoOpenWorkspaceMutation(
  tx: Transaction,
  userId: string,
): Promise<void> {
  let fence = await lockedFence(tx, userId);
  fence = await normalizeExpiredFence(tx, fence);
  if (fence.phase) throw new WorkspaceMutationInProgressError(fence.phase);
}

/**
 * Persist the conservative provider_in_flight -> resolution_required expiry
 * transition in its own transaction. Lifecycle callers invoke this before
 * their mutation transaction so the promotion survives the typed rejection.
 */
export async function reapWorkspaceMutationFence(userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, userId);
    const fence = await lockedFence(tx, userId);
    await normalizeExpiredFence(tx, fence);
  });
}

/** Call in the same transition transaction, after assertNoOpenWorkspaceMutation. */
export async function bumpWorkspaceAuthorityEpoch(
  tx: Transaction,
  userId: string,
): Promise<bigint> {
  await quarantineIssuedWorkspaceUploadIntents(tx, userId);
  const [row] = await tx
    .update(workspaceMutationFences)
    .set({
      authorityEpoch: sql`${workspaceMutationFences.authorityEpoch} + 1`,
      updatedAt: sql`clock_timestamp()`,
    })
    .where(eq(workspaceMutationFences.userId, userId))
    .returning({ authorityEpoch: workspaceMutationFences.authorityEpoch });
  if (!row) throw new Error(`workspace mutation fence missing: ${userId}`);
  return row.authorityEpoch;
}

export async function deleteIdleWorkspaceMutationFence(
  tx: Transaction,
  userId: string,
): Promise<void> {
  await assertNoOpenWorkspaceMutation(tx, userId);
  await tx.delete(workspaceMutationFences).where(and(
    eq(workspaceMutationFences.userId, userId),
    sql`${workspaceMutationFences.leaseToken} IS NULL`,
  ));
}
