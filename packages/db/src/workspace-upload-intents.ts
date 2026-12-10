import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from './client';
import { assertNoOpenWorkspaceMutation } from './workspace-mutation-fence';
import {
  dataCleanupJobs,
  workspaceMutationFences,
  workspaceUploadIntents,
} from './schema';
import { lockWorkspaceTransition, resolveWorkspaceScope } from './workspace-scope';
import type { WorkspaceScope } from './workspace-scope';

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const WORKSPACE_UPLOAD_CLEANUP_SAFETY_MS = 30_000;
export const WORKSPACE_UPLOAD_PROVIDER_RECONCILIATION_MS = 30 * 24 * 60 * 60_000;

export class WorkspaceUploadViewerError extends Error {
  readonly code = 'viewer_read_only' as const;

  constructor() {
    super('viewer role is read-only');
    this.name = 'WorkspaceUploadViewerError';
  }
}

export interface IssueWorkspaceUploadIntentInput {
  purpose: 'generic' | 'voice';
  objectKey: string;
  expectedContentType: string;
  expectedBytes: number;
  expiresInMs: number;
}

async function databaseNow(tx: Transaction): Promise<Date> {
  const rows = await tx.execute<{ now: Date }>(
    sql`SELECT clock_timestamp() AS now`,
  );
  const value = rows[0]?.now;
  return value instanceof Date ? value : new Date(String(value));
}

function sameCapturedScope(
  intent: typeof workspaceUploadIntents.$inferSelect,
  scope: WorkspaceScope,
): boolean {
  if (scope.kind === 'personal') {
    return (
      intent.capturedScopeKind === 'personal' &&
      intent.userIdSnapshot === scope.userId &&
      intent.capturedOrgId === null &&
      intent.capturedRole === null
    );
  }
  return (
    intent.capturedScopeKind === 'organization' &&
    intent.userIdSnapshot === scope.actorUserId &&
    intent.capturedOrgId === scope.orgId &&
    intent.capturedRole === scope.role
  );
}

async function quarantineIntent(
  tx: Transaction,
  intent: typeof workspaceUploadIntents.$inferSelect,
  now: Date,
): Promise<void> {
  const availableAt = new Date(Math.max(
    now.getTime(),
    intent.expiresAt.getTime() + WORKSPACE_UPLOAD_CLEANUP_SAFETY_MS,
  ));
  await tx.insert(dataCleanupJobs).values({
    id: intent.id,
    userIdSnapshot: intent.userIdSnapshot,
    kind: 'r2_delete',
    payload: {
      keys: [intent.objectKey],
      reason: 'unconsumed_upload_intent',
    },
    status: 'pending',
    attempts: 0,
    availableAt,
  }).onConflictDoNothing({ target: dataCleanupJobs.id });
  await tx.update(workspaceUploadIntents).set({
    status: 'quarantined',
    reservationToken: null,
    reservationExpiresAt: null,
    providerStartedAt: null,
    quarantinedAt: now,
    updatedAt: now,
  }).where(and(
    eq(workspaceUploadIntents.id, intent.id),
    inArray(workspaceUploadIntents.status, [
      'issued',
      'reserved',
      'provider_in_flight',
    ]),
  ));
}

type UploadIntentFailureReason =
  | 'not_found'
  | 'already_used'
  | 'purpose_mismatch'
  | 'object_key_mismatch'
  | 'authority_changed'
  | 'expired'
  | 'metadata_mismatch'
  | 'cleanup_unavailable';

export interface ReserveWorkspaceUploadIntentInput {
  userId: string;
  intentToken: string;
  purpose: 'generic' | 'voice';
  objectKey: string;
  declaredContentType: string;
  reservationTtlMs: number;
}

export type ReserveWorkspaceUploadIntentResult =
  | {
      ok: true;
      reservationToken: string;
      expectedBytes: number;
      intent: typeof workspaceUploadIntents.$inferSelect;
    }
  | { ok: false; reason: UploadIntentFailureReason };

/** Reserve a capability before object reads or paid provider work. */
export async function reserveWorkspaceUploadIntent(
  input: ReserveWorkspaceUploadIntentInput,
): Promise<ReserveWorkspaceUploadIntentResult> {
  if (!Number.isSafeInteger(input.reservationTtlMs) || input.reservationTtlMs <= 0) {
    throw new Error('reservationTtlMs must be a positive safe integer');
  }
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, input.userId);
    let [intent] = await tx.select().from(workspaceUploadIntents)
      .where(eq(workspaceUploadIntents.intentToken, input.intentToken))
      .for('update');
    if (!intent || intent.userIdSnapshot !== input.userId) {
      return { ok: false as const, reason: 'not_found' as const };
    }
    const now = await databaseNow(tx);
    if (
      intent.status === 'reserved' &&
      intent.reservationExpiresAt &&
      intent.reservationExpiresAt.getTime() <= now.getTime()
    ) {
      [intent] = await tx.update(workspaceUploadIntents).set({
        status: 'issued',
        reservationToken: null,
        reservationExpiresAt: null,
        updatedAt: now,
      }).where(and(
        eq(workspaceUploadIntents.id, intent.id),
        eq(workspaceUploadIntents.status, 'reserved'),
      )).returning();
      if (!intent) return { ok: false as const, reason: 'already_used' as const };
    }
    if (intent.status !== 'issued') {
      return { ok: false as const, reason: 'already_used' as const };
    }
    if (intent.purpose !== input.purpose) {
      return { ok: false as const, reason: 'purpose_mismatch' as const };
    }
    if (intent.objectKey !== input.objectKey) {
      return { ok: false as const, reason: 'object_key_mismatch' as const };
    }

    const scope = await resolveWorkspaceScope(input.userId, tx);
    const [fence] = await tx.select({
      authorityEpoch: workspaceMutationFences.authorityEpoch,
    }).from(workspaceMutationFences)
      .where(eq(workspaceMutationFences.userId, input.userId))
      .for('update');
    if (
      !fence ||
      fence.authorityEpoch !== intent.authorityEpoch ||
      (scope.kind === 'organization' && scope.role === 'viewer') ||
      !sameCapturedScope(intent, scope)
    ) {
      await quarantineIntent(tx, intent, now);
      return { ok: false as const, reason: 'authority_changed' as const };
    }
    if (intent.expiresAt.getTime() <= now.getTime()) {
      await quarantineIntent(tx, intent, now);
      return { ok: false as const, reason: 'expired' as const };
    }
    if (intent.expectedContentType !== input.declaredContentType) {
      await quarantineIntent(tx, intent, now);
      return { ok: false as const, reason: 'metadata_mismatch' as const };
    }

    const cleanup = await tx.select({ id: dataCleanupJobs.id })
      .from(dataCleanupJobs)
      .where(and(
        eq(dataCleanupJobs.id, intent.id),
        eq(dataCleanupJobs.status, 'pending'),
        eq(dataCleanupJobs.attempts, 0),
      ))
      .for('update');
    if (cleanup.length !== 1) {
      await quarantineIntent(tx, intent, now);
      return { ok: false as const, reason: 'cleanup_unavailable' as const };
    }

    const reservationToken = randomUUID();
    const [reserved] = await tx.update(workspaceUploadIntents).set({
      status: 'reserved',
      reservationToken,
      reservationExpiresAt: new Date(now.getTime() + input.reservationTtlMs),
      updatedAt: now,
    }).where(and(
      eq(workspaceUploadIntents.id, intent.id),
      eq(workspaceUploadIntents.status, 'issued'),
    )).returning();
    if (!reserved) return { ok: false as const, reason: 'already_used' as const };
    return {
      ok: true as const,
      reservationToken,
      expectedBytes: reserved.expectedBytes,
      intent: reserved,
    };
  });
}

interface UploadReservationIdentity {
  userId: string;
  intentToken: string;
  reservationToken: string;
}

/** Release only a known pre-provider reservation. */
export async function releaseWorkspaceUploadIntentReservation(
  input: UploadReservationIdentity,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, input.userId);
    const now = await databaseNow(tx);
    const [intent] = await tx.select().from(workspaceUploadIntents).where(and(
      eq(workspaceUploadIntents.userIdSnapshot, input.userId),
      eq(workspaceUploadIntents.intentToken, input.intentToken),
      inArray(workspaceUploadIntents.status, ['reserved', 'provider_in_flight']),
      eq(workspaceUploadIntents.reservationToken, input.reservationToken),
    )).for('update');
    if (!intent) return false;
    await tx.update(dataCleanupJobs).set({
      availableAt: new Date(
        intent.expiresAt.getTime() + WORKSPACE_UPLOAD_CLEANUP_SAFETY_MS,
      ),
    }).where(and(
      eq(dataCleanupJobs.id, intent.id),
      eq(dataCleanupJobs.status, 'pending'),
      eq(dataCleanupJobs.attempts, 0),
    ));
    const rows = await tx.update(workspaceUploadIntents).set({
      status: 'issued',
      reservationToken: null,
      reservationExpiresAt: null,
      providerStartedAt: null,
      updatedAt: now,
    }).where(and(
      eq(workspaceUploadIntents.userIdSnapshot, input.userId),
      eq(workspaceUploadIntents.intentToken, input.intentToken),
      inArray(workspaceUploadIntents.status, ['reserved', 'provider_in_flight']),
      eq(workspaceUploadIntents.reservationToken, input.reservationToken),
    )).returning({ id: workspaceUploadIntents.id });
    return rows.length === 1;
  });
}

export interface MarkWorkspaceUploadIntentProviderInFlightInput
  extends UploadReservationIdentity {
  observedContentType: string;
  observedBytes: number;
}

/** Fence replay permanently once a paid provider call can escape. */
export async function markWorkspaceUploadIntentProviderInFlight(
  input: MarkWorkspaceUploadIntentProviderInFlightInput,
): Promise<{ ok: true } | { ok: false; reason: UploadIntentFailureReason }> {
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, input.userId);
    const [intent] = await tx.select().from(workspaceUploadIntents)
      .where(eq(workspaceUploadIntents.intentToken, input.intentToken))
      .for('update');
    if (!intent || intent.userIdSnapshot !== input.userId) {
      return { ok: false as const, reason: 'not_found' as const };
    }
    if (
      intent.status !== 'reserved' ||
      intent.reservationToken !== input.reservationToken
    ) {
      return { ok: false as const, reason: 'already_used' as const };
    }
    const now = await databaseNow(tx);
    if (
      intent.expectedContentType !== input.observedContentType ||
      intent.expectedBytes !== input.observedBytes
    ) {
      await quarantineIntent(tx, intent, now);
      return { ok: false as const, reason: 'metadata_mismatch' as const };
    }
    await tx.update(dataCleanupJobs).set({
      availableAt: new Date(now.getTime() + WORKSPACE_UPLOAD_PROVIDER_RECONCILIATION_MS),
    }).where(and(
      eq(dataCleanupJobs.id, intent.id),
      eq(dataCleanupJobs.status, 'pending'),
      eq(dataCleanupJobs.attempts, 0),
    ));
    const rows = await tx.update(workspaceUploadIntents).set({
      status: 'provider_in_flight',
      reservationExpiresAt: null,
      providerStartedAt: now,
      updatedAt: now,
    }).where(and(
      eq(workspaceUploadIntents.id, intent.id),
      eq(workspaceUploadIntents.status, 'reserved'),
      eq(workspaceUploadIntents.reservationToken, input.reservationToken),
    )).returning({ id: workspaceUploadIntents.id });
    return rows.length === 1
      ? { ok: true as const }
      : { ok: false as const, reason: 'already_used' as const };
  });
}

export async function issueWorkspaceUploadIntent(
  userId: string,
  input: IssueWorkspaceUploadIntentInput,
) {
  if (!Number.isSafeInteger(input.expectedBytes) || input.expectedBytes < 0) {
    throw new Error('expectedBytes must be a non-negative safe integer');
  }
  if (!Number.isSafeInteger(input.expiresInMs) || input.expiresInMs <= 0) {
    throw new Error('expiresInMs must be a positive safe integer');
  }
  if (!input.objectKey || !input.expectedContentType) {
    throw new Error('objectKey and expectedContentType are required');
  }
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, userId);
    await assertNoOpenWorkspaceMutation(tx, userId);
    const scope = await resolveWorkspaceScope(userId, tx);
    if (scope.kind === 'organization' && scope.role === 'viewer') {
      throw new WorkspaceUploadViewerError();
    }
    const now = await databaseNow(tx);
    const expiresAt = new Date(now.getTime() + input.expiresInMs);
    const id = randomUUID();
    const [fence] = await tx.select({
      authorityEpoch: workspaceMutationFences.authorityEpoch,
    }).from(workspaceMutationFences).where(eq(workspaceMutationFences.userId, userId));
    if (!fence) throw new Error(`workspace mutation fence missing: ${userId}`);
    const [intent] = await tx.insert(workspaceUploadIntents).values({
      id,
      intentToken: randomUUID(),
      userIdSnapshot: userId,
      capturedScopeKind: scope.kind,
      capturedOrgId: scope.kind === 'organization' ? scope.orgId : null,
      capturedRole: scope.kind === 'organization' ? scope.role : null,
      authorityEpoch: fence.authorityEpoch,
      objectKey: input.objectKey,
      purpose: input.purpose,
      expectedContentType: input.expectedContentType,
      expectedBytes: input.expectedBytes,
      cleanupJobId: id,
      issuedAt: now,
      expiresAt,
      updatedAt: now,
    }).returning();
    if (!intent) throw new Error('failed to create workspace upload intent');
    await tx.insert(dataCleanupJobs).values({
      id,
      userIdSnapshot: userId,
      kind: 'r2_delete',
      payload: {
        keys: [input.objectKey],
        reason: 'unconsumed_upload_intent',
      },
      status: 'pending',
      attempts: 0,
      availableAt: new Date(
        expiresAt.getTime() + WORKSPACE_UPLOAD_CLEANUP_SAFETY_MS,
      ),
    });
    return intent;
  });
}

export interface ConsumeWorkspaceUploadIntentInput {
  userId: string;
  intentToken: string;
  reservationToken?: string;
  purpose: 'generic' | 'voice';
  objectKey: string;
  observedContentType: string;
  observedBytes: number;
}

export type ConsumeWorkspaceUploadIntentResult =
  | { ok: true; intent: typeof workspaceUploadIntents.$inferSelect }
  | { ok: false; reason: UploadIntentFailureReason };

/**
 * Validate and consume an upload capability on the caller's domain-write
 * transaction. Callers must only apply their domain write when `ok` is true.
 */
export async function consumeWorkspaceUploadIntent(
  tx: Transaction,
  input: ConsumeWorkspaceUploadIntentInput,
): Promise<ConsumeWorkspaceUploadIntentResult> {
  await lockWorkspaceTransition(tx, input.userId);
  const [intent] = await tx.select().from(workspaceUploadIntents)
    .where(eq(workspaceUploadIntents.intentToken, input.intentToken))
    .for('update');
  if (!intent || intent.userIdSnapshot !== input.userId) {
    return { ok: false, reason: 'not_found' };
  }
  const hasExpectedStatus = input.reservationToken
    ? intent.status === 'reserved' || intent.status === 'provider_in_flight'
    : intent.status === 'issued';
  if (
    !hasExpectedStatus ||
    (input.reservationToken && intent.reservationToken !== input.reservationToken)
  ) {
    return { ok: false, reason: 'already_used' };
  }
  if (intent.purpose !== input.purpose) {
    return { ok: false, reason: 'purpose_mismatch' };
  }
  if (intent.objectKey !== input.objectKey) {
    return { ok: false, reason: 'object_key_mismatch' };
  }

  const now = await databaseNow(tx);
  const scope = await resolveWorkspaceScope(input.userId, tx);
  const [fence] = await tx.select({
    authorityEpoch: workspaceMutationFences.authorityEpoch,
  }).from(workspaceMutationFences)
    .where(eq(workspaceMutationFences.userId, input.userId))
    .for('update');
  if (
    !fence ||
    fence.authorityEpoch !== intent.authorityEpoch ||
    (scope.kind === 'organization' && scope.role === 'viewer') ||
    !sameCapturedScope(intent, scope)
  ) {
    await quarantineIntent(tx, intent, now);
    return { ok: false, reason: 'authority_changed' };
  }
  if (intent.expiresAt.getTime() <= now.getTime()) {
    await quarantineIntent(tx, intent, now);
    return { ok: false, reason: 'expired' };
  }
  if (
    intent.expectedContentType !== input.observedContentType ||
    intent.expectedBytes !== input.observedBytes
  ) {
    await quarantineIntent(tx, intent, now);
    return { ok: false, reason: 'metadata_mismatch' };
  }

  const deletedCleanup = await tx.delete(dataCleanupJobs).where(and(
    eq(dataCleanupJobs.id, intent.id),
    eq(dataCleanupJobs.status, 'pending'),
    eq(dataCleanupJobs.attempts, 0),
  )).returning({ id: dataCleanupJobs.id });
  if (deletedCleanup.length !== 1) {
    await quarantineIntent(tx, intent, now);
    return { ok: false, reason: 'cleanup_unavailable' };
  }
  const [consumed] = await tx.update(workspaceUploadIntents).set({
    status: 'consumed',
    reservationToken: null,
    reservationExpiresAt: null,
    providerStartedAt: null,
    cleanupJobId: null,
    consumedAt: now,
    updatedAt: now,
  }).where(and(
    eq(workspaceUploadIntents.id, intent.id),
    input.reservationToken
      ? inArray(workspaceUploadIntents.status, ['reserved', 'provider_in_flight'])
      : eq(workspaceUploadIntents.status, 'issued'),
    input.reservationToken
      ? eq(workspaceUploadIntents.reservationToken, input.reservationToken)
      : sql`${workspaceUploadIntents.reservationToken} IS NULL`,
  )).returning();
  if (!consumed) {
    throw new Error('workspace upload intent was concurrently consumed');
  }
  return { ok: true, intent: consumed };
}

/** Call inside an authority-transition transaction before the epoch changes. */
export async function quarantineIssuedWorkspaceUploadIntents(
  tx: Transaction,
  userId: string,
): Promise<number> {
  const now = await databaseNow(tx);
  const rows = await tx.select().from(workspaceUploadIntents).where(and(
    eq(workspaceUploadIntents.userIdSnapshot, userId),
    inArray(workspaceUploadIntents.status, [
      'issued',
      'reserved',
      'provider_in_flight',
    ]),
  )).for('update');
  for (const intent of rows) {
    await quarantineIntent(tx, intent, now);
  }
  return rows.length;
}
