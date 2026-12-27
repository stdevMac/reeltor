import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import postgres from 'postgres';
import { db } from './client';
import { recordAdminAction, type AdminActionInput } from './admin-audit';
import { adminAuditLog, jobOutbox } from './schema';

export const VIEWING_AGENT_PROVIDER_ACTIVE_LEASE_MS = 5 * 60_000;

type Meta = Record<string, unknown>;

function asMeta(value: unknown): Meta {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Meta
    : {};
}

function tokenReference(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export class ViewingAgentDeliveryTokenLostError extends Error {
  constructor(readonly outboxId: string) {
    super(`viewing agent delivery token stale or lost: ${outboxId}`);
    this.name = 'ViewingAgentDeliveryTokenLostError';
  }
}

export class ViewingAgentDeliveryConflictError extends Error {
  constructor(readonly outboxId: string) {
    super(`viewing agent delivery reconciliation conflicts: ${outboxId}`);
    this.name = 'ViewingAgentDeliveryConflictError';
  }
}

type ReconciliationCompletionAudit = {
  actorUserId: string | null;
  actorEmail: string;
  outcome: 'confirmed_sent' | 'confirmed_not_sent';
};

type ReconciliationDeps = {
  /**
   * Test-only timestamp for deterministic persisted fields. Lease authority
   * always comes from PostgreSQL's clock and production ignores this hook.
   */
  now?: () => Date;
  recordCompletionAudit?: (input: AdminActionInput) => Promise<void>;
};

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function providerLivenessFenceKey(outboxId: string): string {
  return `viewing-agent-provider:${outboxId}`;
}

async function databaseNow(tx: Tx): Promise<Date> {
  const rows = await tx.execute<{ now: Date }>(
    sql`SELECT clock_timestamp() AS now`,
  );
  const value = rows[0]?.now;
  return value instanceof Date ? value : new Date(String(value));
}

export async function withViewingAgentProviderLivenessFence<T>(
  input: { outboxId: string; claimToken: string },
  work: () => Promise<T>,
): Promise<{ acquired: false } | { acquired: true; value: T }> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  // This session is deliberately separate from the primary Drizzle pool. The
  // lock spans a network call, while durable settlement still needs a normal
  // pooled transaction; borrowing the primary pool here can deadlock when all
  // of its connections are simultaneously fenced provider sends.
  const connection = postgres(url, { max: 1 });
  const key = providerLivenessFenceKey(input.outboxId);
  try {
    await connection`SELECT pg_advisory_lock(hashtextextended(${key}, 0))`;
    const rows = await connection<{ payload: unknown }[]>`
      SELECT payload
      FROM job_outbox
      WHERE id = ${input.outboxId}::uuid
        AND topic = 'viewing-notification'
      LIMIT 1
    `;
    const payload = asMeta(rows[0]?.payload);
    const delivery = asMeta(payload.agentDelivery);
    if (
      delivery.state !== 'in_flight' ||
      delivery.claimToken !== input.claimToken
    ) {
      return { acquired: false };
    }
    return { acquired: true, value: await work() };
  } finally {
    try {
      await connection`SELECT pg_advisory_unlock(hashtextextended(${key}, 0))`;
    } finally {
      await connection.end({ timeout: 5 });
    }
  }
}

function providerLeaseDeadline(delivery: Meta): number | null {
  const explicit = typeof delivery.providerLeaseExpiresAt === 'string'
    ? Date.parse(delivery.providerLeaseExpiresAt)
    : Number.NaN;
  if (Number.isFinite(explicit)) return explicit;
  const started = typeof delivery.providerStartedAt === 'string'
    ? Date.parse(delivery.providerStartedAt)
    : Number.NaN;
  return Number.isFinite(started)
    ? started + VIEWING_AGENT_PROVIDER_ACTIVE_LEASE_MS
    : null;
}

async function ensureCompletionAudit(
  tx: Tx,
  input: {
    outboxId: string;
    leaseReference: string;
    audit: ReconciliationCompletionAudit;
    attemptGeneration: number;
    providerMessageId?: string;
  },
  recorder: (input: AdminActionInput) => Promise<void>,
): Promise<void> {
  const [existing] = await tx.select({ id: adminAuditLog.id })
    .from(adminAuditLog)
    .where(and(
      eq(adminAuditLog.action, 'viewing_agent_delivery.reconciled'),
      eq(adminAuditLog.targetType, 'job_outbox'),
      eq(adminAuditLog.targetId, input.outboxId),
      sql`${adminAuditLog.metadata}->>'leaseReference' = ${input.leaseReference}`,
      sql`${adminAuditLog.metadata}->>'outcome' = ${input.audit.outcome}`,
    ))
    .limit(1);
  if (existing) return;
  await recorder({
    actorUserId: input.audit.actorUserId,
    actorEmail: input.audit.actorEmail,
    action: 'viewing_agent_delivery.reconciled',
    targetType: 'job_outbox',
    targetId: input.outboxId,
    metadata: {
      outcome: input.audit.outcome,
      leaseReference: input.leaseReference,
      attemptGeneration: input.attemptGeneration,
      ...(input.providerMessageId
        ? { providerMessageReference: tokenReference(input.providerMessageId) }
        : {}),
    },
    tx,
  });
}

const AGENT_DELIVERY_KINDS: ReadonlySet<unknown> = new Set([
  'agent_new_request',
  'agent_reminder',
  'agent_outcome_prompt',
]);

/** Notifications sent to the agent's own phone, which an operator can reconcile. */
function isAgentDeliveryKind(kind: unknown): boolean {
  return AGENT_DELIVERY_KINDS.has(kind);
}

export async function getViewingAgentDeliveryStatus(outboxId: string) {
  const [row] = await db.select({
    id: jobOutbox.id,
    payload: jobOutbox.payload,
  }).from(jobOutbox).where(and(
    eq(jobOutbox.id, outboxId),
    eq(jobOutbox.topic, 'viewing-notification'),
  )).limit(1);
  if (!row) return { state: 'not_found' as const, outboxId };
  const payload = asMeta(row.payload);
  const notification = asMeta(payload.notification);
  if (!isAgentDeliveryKind(notification.kind)) {
    return { state: 'not_agent_delivery' as const, outboxId };
  }
  const delivery = asMeta(payload.agentDelivery);
  const claimToken = typeof delivery.claimToken === 'string'
    ? delivery.claimToken
    : null;
  return {
    state: typeof delivery.state === 'string' ? delivery.state : 'unclaimed',
    outboxId,
    leaseReference: claimToken ? tokenReference(claimToken) : null,
    attemptGeneration: Number(delivery.attemptGeneration ?? 0),
    providerStarted: delivery.providerStarted === true,
    providerMessageId: typeof delivery.providerMessageId === 'string'
      ? delivery.providerMessageId
      : null,
    errorCode: typeof delivery.errorCode === 'string'
      ? delivery.errorCode
      : null,
    providerStartedAt: typeof delivery.providerStartedAt === 'string'
      ? delivery.providerStartedAt
      : null,
    providerLeaseExpiresAt:
      typeof delivery.providerLeaseExpiresAt === 'string'
        ? delivery.providerLeaseExpiresAt
        : null,
    reconciledAt: typeof delivery.reconciledAt === 'string'
      ? delivery.reconciledAt
      : null,
  };
}

export async function reconcileViewingAgentDelivery(input: {
  outboxId: string;
  leaseReference: string;
  reason: string;
  outcome:
    | { status: 'accepted'; providerMessageId: string }
    | { status: 'not_sent' };
  completionAudit?: ReconciliationCompletionAudit;
}, deps: ReconciliationDeps = {}): Promise<'applied' | 'already_reconciled'> {
  const reason = input.reason.trim();
  if (reason.length < 12 || reason.length > 500 || /[\r\n\0]/.test(reason)) {
    throw new Error('reconciliation reason must be 12-500 single-line characters');
  }
  if (
    input.outcome.status === 'accepted' &&
    (input.outcome.providerMessageId.trim().length === 0 ||
      input.outcome.providerMessageId.length > 255)
  ) {
    throw new Error('accepted reconciliation requires a bounded provider message id');
  }
  const expectedAuditOutcome = input.outcome.status === 'accepted'
    ? 'confirmed_sent'
    : 'confirmed_not_sent';
  if (
    input.completionAudit &&
    input.completionAudit.outcome !== expectedAuditOutcome
  ) {
    throw new Error('reconciliation audit outcome mismatch');
  }

  return db.transaction(async (tx) => {
    if (input.outcome.status === 'not_sent') {
      await tx.execute(sql`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${providerLivenessFenceKey(input.outboxId)}, 0)
        )
      `);
    }
    const [row] = await tx.select({
      id: jobOutbox.id,
      dedupeKey: jobOutbox.dedupeKey,
      payload: jobOutbox.payload,
    }).from(jobOutbox).where(and(
      eq(jobOutbox.id, input.outboxId),
      eq(jobOutbox.topic, 'viewing-notification'),
    )).for('update').limit(1);
    if (!row) throw new ViewingAgentDeliveryTokenLostError(input.outboxId);
    const payload = asMeta(row.payload);
    const notification = asMeta(payload.notification);
    const delivery = asMeta(payload.agentDelivery);
    const claimToken = typeof delivery.claimToken === 'string'
      ? delivery.claimToken
      : null;
    if (
      !isAgentDeliveryKind(notification.kind) ||
      !claimToken ||
      tokenReference(claimToken) !== input.leaseReference
    ) {
      throw new ViewingAgentDeliveryTokenLostError(input.outboxId);
    }

    const priorOutcome = delivery.reconciliationOutcome;
    const sameAccepted =
      priorOutcome === 'accepted' &&
      input.outcome.status === 'accepted' &&
      delivery.providerMessageId === input.outcome.providerMessageId;
    const sameNotSent =
      priorOutcome === 'not_sent' && input.outcome.status === 'not_sent';
    const parsedAttemptGeneration = Number(delivery.attemptGeneration ?? 1);
    const attemptGeneration = Number.isSafeInteger(parsedAttemptGeneration) &&
      parsedAttemptGeneration >= 1
      ? parsedAttemptGeneration
      : 1;
    if (sameAccepted || sameNotSent) {
      if (input.completionAudit) {
        await ensureCompletionAudit(tx, {
          outboxId: input.outboxId,
          leaseReference: input.leaseReference,
          audit: input.completionAudit,
          attemptGeneration,
          ...(input.outcome.status === 'accepted'
            ? { providerMessageId: input.outcome.providerMessageId }
            : {}),
        }, deps.recordCompletionAudit ?? recordAdminAction);
      }
      return 'already_reconciled';
    }
    if (priorOutcome !== undefined) {
      throw new ViewingAgentDeliveryConflictError(input.outboxId);
    }
    if (delivery.state !== 'in_flight' && delivery.state !== 'delivery_unknown') {
      throw new ViewingAgentDeliveryConflictError(input.outboxId);
    }

    const dbNow = await databaseNow(tx);
    const now = process.env.NODE_ENV === 'test' && deps.now
      ? deps.now()
      : dbNow;
    if (input.outcome.status === 'not_sent') {
      const leaseDeadline = providerLeaseDeadline(delivery);
      if (leaseDeadline === null || leaseDeadline > dbNow.getTime()) {
        throw new ViewingAgentDeliveryConflictError(input.outboxId);
      }
    }
    if (input.outcome.status === 'accepted') {
      await tx.update(jobOutbox).set({
        payload: {
          ...payload,
          agentDelivery: {
            ...delivery,
            state: 'accepted',
            providerMessageId: input.outcome.providerMessageId,
            reconciliationOutcome: 'accepted',
            reconciliationReason: reason,
            reconciledAt: now.toISOString(),
          },
        },
      }).where(eq(jobOutbox.id, row.id));
      if (input.completionAudit) {
        await ensureCompletionAudit(tx, {
          outboxId: input.outboxId,
          leaseReference: input.leaseReference,
          audit: input.completionAudit,
          attemptGeneration,
          providerMessageId: input.outcome.providerMessageId,
        }, deps.recordCompletionAudit ?? recordAdminAction);
      }
      return 'applied';
    }

    // Keep the row's own key (request, reminder, outcome prompt), so one kind
    // never collides with another for the same viewing.
    const baseKey = row.dedupeKey.replace(/_reconcile_\d+$/, '');
    const nextGeneration = Math.max(
      1,
      Number(delivery.attemptGeneration ?? 1) + 1,
    );
    await tx.update(jobOutbox).set({
      dedupeKey: `${baseKey}_reconcile_${nextGeneration}`,
      payload: {
        ...payload,
        agentDelivery: {
          ...delivery,
          state: 'failed',
          errorCode: 'provider_not_called',
          reconciliationOutcome: 'not_sent',
          reconciliationReason: reason,
          reconciledAt: now.toISOString(),
        },
      },
      status: 'pending',
      attempts: 0,
      availableAt: now,
      claimedAt: null,
      claimToken: null,
      claimedBy: null,
      lastError: 'operator_confirmed_provider_not_called',
      publishedAt: null,
    }).where(eq(jobOutbox.id, row.id));
    if (input.completionAudit) {
      await ensureCompletionAudit(tx, {
        outboxId: input.outboxId,
        leaseReference: input.leaseReference,
        audit: input.completionAudit,
        attemptGeneration,
      }, deps.recordCompletionAudit ?? recordAdminAction);
    }
    return 'applied';
  });
}
