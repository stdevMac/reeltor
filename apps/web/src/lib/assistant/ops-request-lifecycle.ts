import { createHash, randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import {
  acquireWorkspaceProviderLease,
  adminAuditLog,
  assertNoOpenWorkspaceMutation,
  db,
  finalizeReconciledWorkspaceMutation,
  finalizeWorkspaceMutation,
  getWorkspaceMutationStatusInTx,
  heartbeatWorkspaceMutationLease,
  lockWorkspaceTransition,
  markProviderOutcomeUnknown,
  opsAssistantMessages,
  opsAssistantThreads,
  opsAssistantToolCalls,
  recordAdminAction,
  resolveWorkspaceScope,
  restoreWorkspaceMutationLease,
  WorkspaceMutationLeaseLostError,
  WorkspaceMutationViewerError,
  type WorkspaceMutationLease,
  type WorkspaceScope,
  type AdminActionInput,
  type Tx,
} from '@reeltor/db';

export const OPS_REQUEST_RESERVED_TTL_MS = 30_000;
export const OPS_REQUEST_PROVIDER_TTL_MS = 120_000;

export type OpsRequestState =
  | 'reserved'
  | 'provider_in_flight'
  | 'complete'
  | 'failed'
  | 'resolution_required';

export interface OpsRequestMetadata {
  kind: 'ops-assistant-request';
  state: OpsRequestState;
  assistantMessageId: string;
  token: string;
  reservedAt: string;
  leaseExpiresAt: string;
  providerStartedAt?: string;
  completedAt?: string;
  failedAt?: string;
  resolutionRequiredAt?: string;
  errorCode?: string;
  recoveryResult?: OpsRequestResult;
  activePage?: string;
  /** Private common-fence binding. Never expose either raw value to clients. */
  workspaceLeaseToken?: string;
  workspaceAuthorityEpoch?: string;
}

export interface LegacyOpsRequestMetadata {
  kind: 'ops-assistant-request';
  state: 'processing' | 'complete' | 'failed';
  assistantMessageId: string;
}

export class OpsRequestTokenLostError extends Error {
  constructor(readonly requestId: string) {
    super(`ops assistant request token lost: ${requestId}`);
    this.name = 'OpsRequestTokenLostError';
  }
}

type DatabaseClockRow = { now: Date | string };

export async function opsDatabaseNow(tx: Tx): Promise<Date> {
  const [row] = await tx.execute<DatabaseClockRow>(
    sql`SELECT clock_timestamp() AS now`,
  );
  if (!row?.now) throw new Error('database clock unavailable');
  return row.now instanceof Date ? row.now : new Date(row.now);
}

function validDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(new Date(value).getTime());
}

export function parseOpsRequestMetadata(
  value: unknown,
): OpsRequestMetadata | LegacyOpsRequestMetadata | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    record.kind !== 'ops-assistant-request' ||
    typeof record.assistantMessageId !== 'string'
  ) {
    return null;
  }
  if (
    (record.state === 'processing' ||
      record.state === 'complete' ||
      record.state === 'failed') &&
    typeof record.token !== 'string'
  ) {
    return {
      kind: 'ops-assistant-request',
      state: record.state,
      assistantMessageId: record.assistantMessageId,
    };
  }
  if (
    (record.state !== 'reserved' &&
      record.state !== 'provider_in_flight' &&
      record.state !== 'complete' &&
      record.state !== 'failed' &&
      record.state !== 'resolution_required') ||
    typeof record.token !== 'string' ||
    record.token.length < 16 ||
    !validDate(record.reservedAt) ||
    !validDate(record.leaseExpiresAt)
  ) {
    return null;
  }
  const hasWorkspaceToken = typeof record.workspaceLeaseToken === 'string';
  const hasWorkspaceEpoch = typeof record.workspaceAuthorityEpoch === 'string';
  if (
    hasWorkspaceToken !== hasWorkspaceEpoch ||
    (hasWorkspaceToken &&
      (!/^[0-9a-f-]{36}$/.test(record.workspaceLeaseToken as string) ||
        !/^\d+$/.test(record.workspaceAuthorityEpoch as string)))
  ) {
    return null;
  }
  return record as unknown as OpsRequestMetadata;
}

export function newOpsRequestReservation(
  assistantMessageId: string,
  now: Date,
): OpsRequestMetadata {
  return {
    kind: 'ops-assistant-request',
    state: 'reserved',
    assistantMessageId,
    token: randomUUID(),
    reservedAt: now.toISOString(),
    leaseExpiresAt: new Date(
      now.getTime() + OPS_REQUEST_RESERVED_TTL_MS,
    ).toISOString(),
  };
}

export function renewOpsRequestReservation(
  metadata: OpsRequestMetadata,
  now: Date,
): OpsRequestMetadata {
  return {
    kind: 'ops-assistant-request',
    state: 'reserved',
    assistantMessageId: metadata.assistantMessageId,
    token: randomUUID(),
    reservedAt: now.toISOString(),
    leaseExpiresAt: new Date(
      now.getTime() + OPS_REQUEST_RESERVED_TTL_MS,
    ).toISOString(),
  };
}

export function opsRequestLeaseExpired(
  metadata: OpsRequestMetadata,
  now: Date,
): boolean {
  return new Date(metadata.leaseExpiresAt).getTime() <= now.getTime();
}

const OPS_WORKSPACE_MUTATION_KIND = 'ops_assistant_request';

function opsWorkspaceOperationKey(requestId: string): string {
  return `ops-request:${tokenReference(requestId)}`;
}

function workspaceBinding(metadata: OpsRequestMetadata): {
  leaseToken: string;
  authorityEpoch: bigint;
} | null {
  if (!metadata.workspaceLeaseToken || !metadata.workspaceAuthorityEpoch) {
    return null;
  }
  try {
    return {
      leaseToken: metadata.workspaceLeaseToken,
      authorityEpoch: BigInt(metadata.workspaceAuthorityEpoch),
    };
  } catch {
    return null;
  }
}

function assertScopeActor(scope: WorkspaceScope, userId: string): void {
  const actorUserId =
    scope.kind === 'personal' ? scope.userId : scope.actorUserId;
  if (actorUserId !== userId) throw new WorkspaceMutationLeaseLostError();
}

async function loadOpsWorkspaceLease(input: {
  requestId: string;
  userId: string;
  token: string;
}): Promise<WorkspaceMutationLease> {
  const [row] = await db
    .select({ responseJson: opsAssistantMessages.responseJson })
    .from(opsAssistantMessages)
    .where(
      and(
        eq(opsAssistantMessages.id, input.requestId),
        eq(opsAssistantMessages.userId, input.userId),
      ),
    )
    .limit(1);
  const metadata = parseOpsRequestMetadata(row?.responseJson);
  if (
    !metadata ||
    !('token' in metadata) ||
    metadata.token !== input.token
  ) {
    throw new OpsRequestTokenLostError(input.requestId);
  }
  const binding = workspaceBinding(metadata);
  if (!binding) throw new WorkspaceMutationLeaseLostError();
  return restoreWorkspaceMutationLease({
    userId: input.userId,
    leaseToken: binding.leaseToken,
    authorityEpoch: binding.authorityEpoch,
    operationKey: opsWorkspaceOperationKey(input.requestId),
    kind: OPS_WORKSPACE_MUTATION_KIND,
  });
}

export async function beginOpsRequestProvider(input: {
  requestId: string;
  userId: string;
  token: string;
}): Promise<void> {
  await acquireWorkspaceProviderLease(
    input.userId,
    {
      kind: OPS_WORKSPACE_MUTATION_KIND,
      operationKey: opsWorkspaceOperationKey(input.requestId),
      providerTtlMs: OPS_REQUEST_PROVIDER_TTL_MS,
    },
    async (tx, lease) => {
      const now = await opsDatabaseNow(tx);
      const patch = {
        state: 'provider_in_flight',
        providerStartedAt: now.toISOString(),
        leaseExpiresAt: new Date(
          now.getTime() + OPS_REQUEST_PROVIDER_TTL_MS,
        ).toISOString(),
        workspaceLeaseToken: lease.leaseToken,
        workspaceAuthorityEpoch: lease.authorityEpoch.toString(),
      };
      const [updated] = await tx
        .update(opsAssistantMessages)
        .set({
          responseJson: sql`COALESCE(${opsAssistantMessages.responseJson}, '{}'::jsonb) || ${JSON.stringify(
            patch,
          )}::jsonb`,
        })
        .where(
          and(
            eq(opsAssistantMessages.id, input.requestId),
            eq(opsAssistantMessages.userId, input.userId),
            sql`${opsAssistantMessages.responseJson}->>'state' = 'reserved'`,
            sql`${opsAssistantMessages.responseJson}->>'token' = ${input.token}`,
            sql`(${opsAssistantMessages.responseJson}->>'leaseExpiresAt')::timestamptz > clock_timestamp()`,
          ),
        )
        .returning({ id: opsAssistantMessages.id });
      if (!updated) throw new OpsRequestTokenLostError(input.requestId);
    },
  );
}

async function transitionOpsRequest(input: {
  requestId: string;
  userId: string;
  token: string;
  from: 'provider_in_flight' | 'resolution_required' | Array<
    'provider_in_flight' | 'resolution_required'
  >;
  patch: Record<string, unknown>;
  tx?: Tx;
}): Promise<void> {
  const fromStates = Array.isArray(input.from) ? input.from : [input.from];
  const execute = async (tx: Tx): Promise<void> => {
    const [updated] = await tx
      .update(opsAssistantMessages)
      .set({
        responseJson: sql`COALESCE(${opsAssistantMessages.responseJson}, '{}'::jsonb) || ${JSON.stringify(
          input.patch,
        )}::jsonb`,
      })
      .where(
        and(
          eq(opsAssistantMessages.id, input.requestId),
          eq(opsAssistantMessages.userId, input.userId),
          sql`${opsAssistantMessages.responseJson}->>'state' IN (${sql.join(
            fromStates.map((state) => sql`${state}`),
            sql`, `,
          )})`,
          sql`${opsAssistantMessages.responseJson}->>'token' = ${input.token}`,
        ),
      )
      .returning({ id: opsAssistantMessages.id });
    if (!updated) throw new OpsRequestTokenLostError(input.requestId);
  };
  if (input.tx) await execute(input.tx);
  else await db.transaction(execute);
}

async function loadOwnedOpsMetadata(input: {
  requestId: string;
  userId: string;
  token: string;
}): Promise<OpsRequestMetadata> {
  const [row] = await db
    .select({ responseJson: opsAssistantMessages.responseJson })
    .from(opsAssistantMessages)
    .where(
      and(
        eq(opsAssistantMessages.id, input.requestId),
        eq(opsAssistantMessages.userId, input.userId),
      ),
    )
    .limit(1);
  const metadata = parseOpsRequestMetadata(row?.responseJson);
  if (
    !metadata ||
    !('token' in metadata) ||
    metadata.token !== input.token
  ) {
    throw new OpsRequestTokenLostError(input.requestId);
  }
  return metadata;
}

async function settleLegacyLiveMutation(
  userId: string,
  callback: (tx: Tx, liveScope: WorkspaceScope) => Promise<void>,
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, userId);
    await assertNoOpenWorkspaceMutation(tx, userId);
    const liveScope = await resolveWorkspaceScope(userId, tx);
    if (liveScope.kind === 'organization' && liveScope.role === 'viewer') {
      throw new WorkspaceMutationViewerError();
    }
    assertScopeActor(liveScope, userId);
    await callback(tx, liveScope);
  });
}

function resolutionRequiredPatch(
  now: Date,
  input: {
    errorCode: string;
    recoveryResult?: OpsRequestResult;
    activePage?: string;
  },
): Record<string, unknown> {
  return {
    state: 'resolution_required',
    resolutionRequiredAt: now.toISOString(),
    errorCode: input.errorCode.slice(0, 255),
    ...(input.recoveryResult ? { recoveryResult: input.recoveryResult } : {}),
    ...(input.activePage ? { activePage: input.activePage } : {}),
  };
}

function failedPatch(now: Date, errorCode: string): Record<string, unknown> {
  return {
    state: 'failed',
    failedAt: now.toISOString(),
    errorCode: errorCode.slice(0, 255),
  };
}

export async function markOpsRequestResolutionRequired(input: {
  requestId: string;
  userId: string;
  token: string;
  errorCode: string;
  recoveryResult?: OpsRequestResult;
  activePage?: string;
}): Promise<void> {
  const metadata = await loadOwnedOpsMetadata(input);
  const binding = workspaceBinding(metadata);
  if (!binding) {
    await settleLegacyLiveMutation(input.userId, async (tx) => {
      const now = await opsDatabaseNow(tx);
      await transitionOpsRequest({
        ...input,
        from: ['provider_in_flight', 'resolution_required'],
        patch: resolutionRequiredPatch(now, input),
        tx,
      });
    });
    return;
  }

  try {
    const lease = await loadOpsWorkspaceLease(input);
    await markProviderOutcomeUnknown(lease, async (tx, liveScope) => {
      assertScopeActor(liveScope, input.userId);
      const now = await opsDatabaseNow(tx);
      await transitionOpsRequest({
        ...input,
        // Dual-phase: domain may still be provider_in_flight while the common
        // fence was already normalized to resolution_required by TTL.
        from: ['provider_in_flight', 'resolution_required'],
        patch: resolutionRequiredPatch(now, input),
        tx,
      });
    });
  } catch (error) {
    if (!(error instanceof WorkspaceMutationLeaseLostError)) throw error;
    // Binding existed but the exact common lease is gone. Still promote the
    // domain row under the transition lock when no newer fence is open.
    await settleLegacyLiveMutation(input.userId, async (tx) => {
      const now = await opsDatabaseNow(tx);
      await transitionOpsRequest({
        ...input,
        from: ['provider_in_flight', 'resolution_required'],
        patch: resolutionRequiredPatch(now, input),
        tx,
      });
    });
  }
}

export type OpsRequestFailureSettlement = 'failed' | 'resolution_required';

/**
 * Settle a known provider rejection. After common-fence TTL normalization the
 * lease may already be resolution_required; known 4xx evidence still allows an
 * exact terminal failure. Legacy rows without workspace binding settle under
 * the transition lock only while no newer fence is open.
 *
 * Returns whether the domain was terminal-failed or only quarantined so HTTP
 * status can stay truthful (503 only for terminal failure).
 */
export async function failOpsRequest(input: {
  requestId: string;
  userId: string;
  token: string;
  errorCode: string;
}): Promise<OpsRequestFailureSettlement> {
  const metadata = await loadOwnedOpsMetadata(input);
  const binding = workspaceBinding(metadata);
  if (!binding) {
    await settleLegacyLiveMutation(input.userId, async (tx) => {
      const now = await opsDatabaseNow(tx);
      await transitionOpsRequest({
        ...input,
        from: ['provider_in_flight', 'resolution_required'],
        patch: failedPatch(now, input.errorCode),
        tx,
      });
    });
    return 'failed';
  }

  const lease = await loadOpsWorkspaceLease(input);
  const settleFailed = async (
    tx: Tx,
    liveScope: WorkspaceScope,
  ): Promise<void> => {
    assertScopeActor(liveScope, input.userId);
    const now = await opsDatabaseNow(tx);
    await transitionOpsRequest({
      ...input,
      from: ['provider_in_flight', 'resolution_required'],
      patch: failedPatch(now, input.errorCode),
      tx,
    });
  };

  try {
    await finalizeWorkspaceMutation(lease, settleFailed);
    return 'failed';
  } catch (error) {
    if (!(error instanceof WorkspaceMutationLeaseLostError)) throw error;
  }

  // Common fence TTL/normalization moved authority to resolution_required.
  // Known provider rejection is durable evidence for an exact terminal failure.
  try {
    await finalizeReconciledWorkspaceMutation(lease, settleFailed);
    return 'failed';
  } catch (error) {
    if (!(error instanceof WorkspaceMutationLeaseLostError)) throw error;
  }

  // Last truthful option: quarantine rather than claim a terminal HTTP failure
  // while domain state remains provider_in_flight.
  await markOpsRequestResolutionRequired({
    ...input,
    errorCode: input.errorCode,
  });
  return 'resolution_required';
}

/** Extend both domain and common-fence TTLs while a live provider call runs. */
export async function heartbeatOpsRequestProvider(input: {
  requestId: string;
  userId: string;
  token: string;
}): Promise<void> {
  const lease = await loadOpsWorkspaceLease(input);
  await heartbeatWorkspaceMutationLease(lease, OPS_REQUEST_PROVIDER_TTL_MS);
  await db.transaction(async (tx) => {
    const now = await opsDatabaseNow(tx);
    const [updated] = await tx
      .update(opsAssistantMessages)
      .set({
        responseJson: sql`COALESCE(${opsAssistantMessages.responseJson}, '{}'::jsonb) || ${JSON.stringify(
          {
            leaseExpiresAt: new Date(
              now.getTime() + OPS_REQUEST_PROVIDER_TTL_MS,
            ).toISOString(),
          },
        )}::jsonb`,
      })
      .where(
        and(
          eq(opsAssistantMessages.id, input.requestId),
          eq(opsAssistantMessages.userId, input.userId),
          sql`${opsAssistantMessages.responseJson}->>'state' = 'provider_in_flight'`,
          sql`${opsAssistantMessages.responseJson}->>'token' = ${input.token}`,
        ),
      )
      .returning({ id: opsAssistantMessages.id });
    if (!updated) throw new OpsRequestTokenLostError(input.requestId);
  });
}

export interface OpsRequestResult {
  response: unknown;
  model: string;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  toolCalls: Array<{
    name: string;
    arguments: unknown;
    summary: string;
    status: string;
  }>;
}

type CompleteOpsRequestInput = {
  requestId: string;
  userId: string;
  threadId: string;
  assistantMessageId: string;
  token: string;
  activePage?: string;
  result: OpsRequestResult;
  from?: 'provider_in_flight' | 'resolution_required';
  reconciliationReason?: string;
};

async function completeOpsRequestInTransaction(
  tx: Tx,
  liveScope: WorkspaceScope,
  input: CompleteOpsRequestInput,
): Promise<void> {
  assertScopeActor(liveScope, input.userId);
  const now = await opsDatabaseNow(tx);
  await transitionOpsRequest({
    requestId: input.requestId,
    userId: input.userId,
    token: input.token,
    from: input.from ?? 'provider_in_flight',
    patch: {
      state: 'complete',
      completedAt: now.toISOString(),
      recoveryResult: null,
      ...(input.reconciliationReason
        ? { reconciliationReason: input.reconciliationReason }
        : {}),
    },
    tx,
  });
  await tx.insert(opsAssistantMessages).values({
    id: input.assistantMessageId,
    threadId: input.threadId,
    userId: input.userId,
    role: 'assistant',
    body: (input.result.response as { answer?: string })?.answer ?? '',
    responseJson: input.result.response,
    model: input.result.model,
    latencyMs: input.result.latencyMs,
    promptTokens: input.result.promptTokens,
    completionTokens: input.result.completionTokens,
    costUsd: String(input.result.costUsd),
  });
  if (input.result.toolCalls.length > 0) {
    await tx.insert(opsAssistantToolCalls).values(
      input.result.toolCalls.map((toolCall) => ({
        messageId: input.assistantMessageId,
        userId: input.userId,
        toolName: toolCall.name,
        argumentsJson: toolCall.arguments,
        resultSummary: toolCall.summary,
        status: toolCall.status,
      })),
    );
  }
  await tx
    .update(opsAssistantThreads)
    .set({ updatedAt: now, activePage: input.activePage ?? undefined })
    .where(eq(opsAssistantThreads.id, input.threadId));
}

export async function completeOpsRequest(
  input: CompleteOpsRequestInput,
): Promise<void> {
  const metadata = await loadOwnedOpsMetadata(input);
  const binding = workspaceBinding(metadata);
  if (!binding) {
    // Rolling-deploy legacy provider_in_flight rows had no workspace binding.
    // Live success may settle only while the transition lock proves no newer
    // common fence is open.
    await settleLegacyLiveMutation(input.userId, async (tx, liveScope) => {
      await completeOpsRequestInTransaction(tx, liveScope, {
        ...input,
        from: input.from ?? 'provider_in_flight',
      });
    });
    return;
  }

  const lease = await loadOpsWorkspaceLease(input);
  if (input.from === 'resolution_required') {
    await finalizeReconciledWorkspaceMutation(lease, (tx, liveScope) =>
      completeOpsRequestInTransaction(tx, liveScope, input),
    );
    return;
  }
  try {
    await finalizeWorkspaceMutation(lease, (tx, liveScope) =>
      completeOpsRequestInTransaction(tx, liveScope, input),
    );
  } catch (error) {
    if (!(error instanceof WorkspaceMutationLeaseLostError)) throw error;
    // TTL normalized the common fence; keep local success evidence for
    // operator recovery instead of claiming an unfenced terminal complete.
    throw error;
  }
}

function tokenReference(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export type OpsRequestOperatorStatus =
  | { state: 'not_found' }
  | {
      state: OpsRequestState | 'legacy';
      requestId: string;
      userId: string;
      threadId: string;
      assistantMessageId: string;
      leaseReference: string | null;
      workspaceAuthorityEpoch: string | null;
      workspaceLeaseReference: string | null;
      reservedAt: string | null;
      providerStartedAt: string | null;
      completedAt: string | null;
      failedAt: string | null;
      resolutionRequiredAt: string | null;
      errorCode: string | null;
    };

export async function getOpsRequestOperatorStatus(
  requestId: string,
): Promise<OpsRequestOperatorStatus> {
  // Snapshot + domain promotion run under one transition lock so fence TTL
  // normalization and message state cannot diverge mid-read.
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        id: opsAssistantMessages.id,
        userId: opsAssistantMessages.userId,
        threadId: opsAssistantMessages.threadId,
        responseJson: opsAssistantMessages.responseJson,
      })
      .from(opsAssistantMessages)
      .where(eq(opsAssistantMessages.id, requestId))
      .for('update')
      .limit(1);
    if (!row) return { state: 'not_found' };
    let metadata = parseOpsRequestMetadata(row.responseJson);
    if (!metadata) {
      return {
        state: 'legacy',
        requestId,
        userId: row.userId,
        threadId: row.threadId,
        assistantMessageId: '',
        leaseReference: null,
        workspaceAuthorityEpoch: null,
        workspaceLeaseReference: null,
        reservedAt: null,
        providerStartedAt: null,
        completedAt: null,
        failedAt: null,
        resolutionRequiredAt: null,
        errorCode: null,
      };
    }
    if (!('token' in metadata)) {
      return {
        state: 'legacy',
        requestId,
        userId: row.userId,
        threadId: row.threadId,
        assistantMessageId: metadata.assistantMessageId,
        leaseReference: null,
        workspaceAuthorityEpoch: null,
        workspaceLeaseReference: null,
        reservedAt: null,
        providerStartedAt: null,
        completedAt: null,
        failedAt: null,
        resolutionRequiredAt: null,
        errorCode: null,
      };
    }

    await lockWorkspaceTransition(tx, row.userId);
    const workspaceStatus = await getWorkspaceMutationStatusInTx(tx, row.userId);
    const binding = workspaceBinding(metadata);
    const exactWorkspaceStatus = Boolean(
      binding &&
        workspaceStatus.state === 'active' &&
        workspaceStatus.authorityEpoch === binding.authorityEpoch.toString() &&
        workspaceStatus.leaseReference === tokenReference(binding.leaseToken) &&
        workspaceStatus.operationKey === opsWorkspaceOperationKey(requestId) &&
        workspaceStatus.kind === OPS_WORKSPACE_MUTATION_KIND,
    );

    if (metadata.state === 'provider_in_flight') {
      const now = await opsDatabaseNow(tx);
      const domainExpired = opsRequestLeaseExpired(metadata, now);
      const workspaceRequiresResolution = Boolean(
        binding &&
          (!exactWorkspaceStatus ||
            (workspaceStatus.state === 'active' &&
              workspaceStatus.phase === 'resolution_required')),
      );
      // Legacy (no binding): only domain TTL can promote. Bound rows also
      // promote when the exact common fence is missing or already ambiguous.
      if (domainExpired || workspaceRequiresResolution) {
        metadata = {
          ...metadata,
          state: 'resolution_required',
          resolutionRequiredAt: now.toISOString(),
          errorCode: domainExpired
            ? 'provider_lease_expired'
            : 'workspace_lease_requires_resolution',
        };
        await tx
          .update(opsAssistantMessages)
          .set({ responseJson: metadata })
          .where(
            and(
              eq(opsAssistantMessages.id, requestId),
              sql`${opsAssistantMessages.responseJson}->>'token' = ${metadata.token}`,
              sql`${opsAssistantMessages.responseJson}->>'state' = 'provider_in_flight'`,
            ),
          );
      }
    }

    return {
      state: metadata.state,
      requestId,
      userId: row.userId,
      threadId: row.threadId,
      assistantMessageId: metadata.assistantMessageId,
      leaseReference: tokenReference(metadata.token),
      workspaceAuthorityEpoch: binding?.authorityEpoch.toString() ?? null,
      workspaceLeaseReference: binding
        ? tokenReference(binding.leaseToken)
        : null,
      reservedAt: metadata.reservedAt,
      providerStartedAt: metadata.providerStartedAt ?? null,
      completedAt: metadata.completedAt ?? null,
      failedAt: metadata.failedAt ?? null,
      resolutionRequiredAt: metadata.resolutionRequiredAt ?? null,
      errorCode: metadata.errorCode ?? null,
    };
  });
}

export type OpsReconciliationCompletionAudit = {
  actorUserId: string | null;
  actorEmail: string;
};

type OpsReconciliationDeps = {
  recordCompletionAudit?: (input: AdminActionInput) => Promise<void>;
};

async function findOpsCompletionAudit(
  tx: Tx,
  input: {
    requestId: string;
    leaseReference: string;
    outcome: 'confirmed_success' | 'confirmed_failure';
  },
): Promise<{ id: string } | undefined> {
  const [existing] = await tx
    .select({ id: adminAuditLog.id })
    .from(adminAuditLog)
    .where(
      and(
        eq(adminAuditLog.action, 'ops_request.reconciled'),
        eq(adminAuditLog.targetType, 'ops_request'),
        eq(adminAuditLog.targetId, input.requestId),
        sql`${adminAuditLog.metadata}->>'leaseReference' = ${input.leaseReference}`,
        sql`${adminAuditLog.metadata}->>'outcome' = ${input.outcome}`,
      ),
    )
    .limit(1);
  return existing;
}

async function ensureOpsCompletionAudit(
  tx: Tx,
  input: {
    requestId: string;
    leaseReference: string;
    outcome: 'confirmed_success' | 'confirmed_failure';
    audit: OpsReconciliationCompletionAudit;
  },
  recorder: (input: AdminActionInput) => Promise<void>,
): Promise<void> {
  if (await findOpsCompletionAudit(tx, input)) return;
  await recorder({
    actorUserId: input.audit.actorUserId,
    actorEmail: input.audit.actorEmail,
    action: 'ops_request.reconciled',
    targetType: 'ops_request',
    targetId: input.requestId,
    metadata: {
      outcome: input.outcome,
      leaseReference: input.leaseReference,
    },
    tx,
  });
}

async function repairTerminalOpsCompletionAudit(input: {
  requestId: string;
  leaseReference: string;
  outcome: 'confirmed_success' | 'confirmed_failure';
  terminalState: 'complete' | 'failed';
  audit: OpsReconciliationCompletionAudit;
  recorder: (input: AdminActionInput) => Promise<void>;
}): Promise<void> {
  await db.transaction(async (tx) => {
    // Serialize legacy repair on the durable request row. A plain
    // SELECT-then-INSERT allows two matching retries to observe no audit and
    // append duplicates because admin_audit_log intentionally has no global
    // uniqueness policy.
    const [locked] = await tx
      .select({ responseJson: opsAssistantMessages.responseJson })
      .from(opsAssistantMessages)
      .where(eq(opsAssistantMessages.id, input.requestId))
      .for('update');
    const metadata = parseOpsRequestMetadata(locked?.responseJson);
    if (
      !metadata ||
      !('token' in metadata) ||
      metadata.state !== input.terminalState ||
      tokenReference(metadata.token) !== input.leaseReference
    ) {
      throw new OpsRequestTokenLostError(input.requestId);
    }
    await ensureOpsCompletionAudit(tx, {
      requestId: input.requestId,
      leaseReference: input.leaseReference,
      outcome: input.outcome,
      audit: input.audit,
    }, input.recorder);
  });
}

export async function reconcileOpsRequestFailure(
  input: {
    requestId: string;
    leaseReference: string;
    reason: string;
    completionAudit?: OpsReconciliationCompletionAudit;
  },
  deps: OpsReconciliationDeps = {},
): Promise<'applied' | 'already_reconciled'> {
  const reason = input.reason.trim();
  if (reason.length < 12 || reason.length > 500 || /[\r\n\0]/.test(reason)) {
    throw new Error(
      'reconciliation reason must be 12-500 single-line characters',
    );
  }
  const [snapshot] = await db
    .select({
      userId: opsAssistantMessages.userId,
      responseJson: opsAssistantMessages.responseJson,
    })
    .from(opsAssistantMessages)
    .where(eq(opsAssistantMessages.id, input.requestId))
    .limit(1);
  const snapshotMetadata = parseOpsRequestMetadata(snapshot?.responseJson);
  if (
    !snapshot ||
    !snapshotMetadata ||
    !('token' in snapshotMetadata) ||
    tokenReference(snapshotMetadata.token) !== input.leaseReference
  ) {
    throw new OpsRequestTokenLostError(input.requestId);
  }
  const recorder = deps.recordCompletionAudit ?? recordAdminAction;
  if (snapshotMetadata.state === 'failed') {
    if (input.completionAudit) {
      await repairTerminalOpsCompletionAudit({
        requestId: input.requestId,
        leaseReference: input.leaseReference,
        outcome: 'confirmed_failure',
        audit: input.completionAudit!,
        terminalState: 'failed',
        recorder,
      });
    }
    return 'already_reconciled';
  }
  if (snapshotMetadata.state !== 'resolution_required') {
    throw new OpsRequestTokenLostError(input.requestId);
  }

  const settleFailure = async (tx: Tx): Promise<void> => {
    const now = await opsDatabaseNow(tx);
    await transitionOpsRequest({
      requestId: input.requestId,
      userId: snapshot.userId,
      token: snapshotMetadata.token,
      from: 'resolution_required',
      patch: {
        state: 'failed',
        failedAt: now.toISOString(),
        errorCode: 'operator_confirmed_failure',
        reconciliationReason: reason,
      },
      tx,
    });
    if (input.completionAudit) {
      await ensureOpsCompletionAudit(tx, {
        requestId: input.requestId,
        leaseReference: input.leaseReference,
        outcome: 'confirmed_failure',
        audit: input.completionAudit,
      }, recorder);
    }
  };
  const binding = workspaceBinding(snapshotMetadata);
  if (binding) {
    try {
      const lease = await restoreWorkspaceMutationLease({
        userId: snapshot.userId,
        leaseToken: binding.leaseToken,
        authorityEpoch: binding.authorityEpoch,
        operationKey: opsWorkspaceOperationKey(input.requestId),
        kind: OPS_WORKSPACE_MUTATION_KIND,
      });
      await finalizeReconciledWorkspaceMutation(lease, async (tx, liveScope) => {
        assertScopeActor(liveScope, snapshot.userId);
        await settleFailure(tx);
      });
      return 'applied';
    } catch (error) {
      if (error instanceof WorkspaceMutationLeaseLostError) {
        throw new OpsRequestTokenLostError(input.requestId);
      }
      throw error;
    }
  }

  // Rolling-deploy legacy ambiguity had no common binding. It remains
  // recoverable only while the transition lock proves there is no newer work.
  await db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, snapshot.userId);
    await assertNoOpenWorkspaceMutation(tx, snapshot.userId);
    const liveScope = await resolveWorkspaceScope(snapshot.userId, tx);
    if (liveScope.kind === 'organization' && liveScope.role === 'viewer') {
      throw new WorkspaceMutationViewerError();
    }
    assertScopeActor(liveScope, snapshot.userId);
    await settleFailure(tx);
  });
  return 'applied';
}

export async function reconcileOpsRequestSuccess(
  input: {
    requestId: string;
    leaseReference: string;
    reason: string;
    completionAudit?: OpsReconciliationCompletionAudit;
  },
  deps: OpsReconciliationDeps = {},
): Promise<'applied' | 'already_reconciled'> {
  const reason = input.reason.trim();
  if (reason.length < 12 || reason.length > 500 || /[\r\n\0]/.test(reason)) {
    throw new Error(
      'reconciliation reason must be 12-500 single-line characters',
    );
  }
  const [row] = await db
    .select({
      userId: opsAssistantMessages.userId,
      threadId: opsAssistantMessages.threadId,
      responseJson: opsAssistantMessages.responseJson,
    })
    .from(opsAssistantMessages)
    .where(eq(opsAssistantMessages.id, input.requestId))
    .limit(1);
  const metadata = parseOpsRequestMetadata(row?.responseJson);
  if (
    !row ||
    !metadata ||
    !('token' in metadata) ||
    tokenReference(metadata.token) !== input.leaseReference
  ) {
    throw new OpsRequestTokenLostError(input.requestId);
  }
  const recorder = deps.recordCompletionAudit ?? recordAdminAction;
  if (metadata.state === 'complete') {
    if (input.completionAudit) {
      await repairTerminalOpsCompletionAudit({
        requestId: input.requestId,
        leaseReference: input.leaseReference,
        outcome: 'confirmed_success',
        audit: input.completionAudit!,
        terminalState: 'complete',
        recorder,
      });
    }
    return 'already_reconciled';
  }
  if (metadata.state !== 'resolution_required' || !metadata.recoveryResult) {
    throw new OpsRequestTokenLostError(input.requestId);
  }
  const completion: CompleteOpsRequestInput = {
    requestId: input.requestId,
    userId: row.userId,
    threadId: row.threadId,
    assistantMessageId: metadata.assistantMessageId,
    token: metadata.token,
    activePage: metadata.activePage,
    result: metadata.recoveryResult,
    from: 'resolution_required',
    reconciliationReason: reason,
  };
  const binding = workspaceBinding(metadata);
  if (binding) {
    try {
      const lease = await restoreWorkspaceMutationLease({
        userId: row.userId,
        leaseToken: binding.leaseToken,
        authorityEpoch: binding.authorityEpoch,
        operationKey: opsWorkspaceOperationKey(input.requestId),
        kind: OPS_WORKSPACE_MUTATION_KIND,
      });
      await finalizeReconciledWorkspaceMutation(lease, async (tx, liveScope) => {
        await completeOpsRequestInTransaction(tx, liveScope, completion);
        if (input.completionAudit) {
          await ensureOpsCompletionAudit(tx, {
            requestId: input.requestId,
            leaseReference: input.leaseReference,
            outcome: 'confirmed_success',
            audit: input.completionAudit,
          }, recorder);
        }
      });
      return 'applied';
    } catch (error) {
      if (error instanceof WorkspaceMutationLeaseLostError) {
        throw new OpsRequestTokenLostError(input.requestId);
      }
      throw error;
    }
  }

  await db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, row.userId);
    await assertNoOpenWorkspaceMutation(tx, row.userId);
    const liveScope = await resolveWorkspaceScope(row.userId, tx);
    if (liveScope.kind === 'organization' && liveScope.role === 'viewer') {
      throw new WorkspaceMutationViewerError();
    }
    await completeOpsRequestInTransaction(tx, liveScope, completion);
    if (input.completionAudit) {
      await ensureOpsCompletionAudit(tx, {
        requestId: input.requestId,
        leaseReference: input.leaseReference,
        outcome: 'confirmed_success',
        audit: input.completionAudit,
      }, recorder);
    }
  });
  return 'applied';
}
