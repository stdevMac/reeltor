import { createHash, randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { db, messages, type Tx } from '@reeltor/db';
import { DeliveryUnknownError, OutsideWindowError } from '@reeltor/messaging';
import type { OutboundTextReceipt } from './transport/index';
import { isOutsideWindowError } from './outside-window';
import type { WaServiceScope } from './subscription-gate';

const MANUAL_RESERVED_TTL_MS = 60_000;
let beforeManualSettlementForTests: (() => Promise<void>) | null = null;

export function __setBeforeManualSettlementForTests(
  hook: (() => Promise<void>) | null,
): void {
  beforeManualSettlementForTests = hook;
}

export type KnownOutcome =
  | { status: 'accepted'; receipt: OutboundTextReceipt }
  | { status: 'failed'; errorCode: string };

type LateOutcome =
  | KnownOutcome
  | { status: 'delivery_unknown'; errorCode: string };

export type ManualOutboundResult =
  | KnownOutcome
  | {
      status: 'delivery_unknown';
      errorCode: string;
      deliveryToken: string;
      settlement: Promise<LateOutcome>;
    }
  | {
      status: 'settlement_required';
      deliveryToken: string;
      outcome: KnownOutcome;
      settlement: Promise<KnownOutcome>;
    }
  | { status: 'duplicate' | 'legacy' | 'stale' };

export class ManualOutboundTokenLostError extends Error {
  constructor(readonly messageId: string) {
    super(`manual outbound delivery token stale or claim lost: ${messageId}`);
    this.name = 'ManualOutboundTokenLostError';
  }
}

type ManualDeliveryState =
  | 'reserved'
  | 'in_flight'
  | 'delivery_unknown'
  | 'accepted'
  | 'failed';

interface ManualDeliveryMeta extends Record<string, unknown> {
  source: 'manual_agent';
  deliveryState: ManualDeliveryState;
  deliveryToken?: string;
  deliveryReservedAt?: string;
  deliveryLeaseExpiresAt?: string | null;
  providerStarted?: boolean;
  providerStartedAt?: string;
  deliveryUnknownAt?: string;
  deliverySettledAt?: string;
  providerMessageId?: string | null;
  errorCode?: string;
}

type ClockRow = { now: Date | string };

async function databaseNow(tx: Tx): Promise<Date> {
  const [row] = await tx.execute<ClockRow>(
    sql`SELECT clock_timestamp() AS now`,
  );
  if (!row?.now) throw new Error('database clock unavailable');
  return row.now instanceof Date ? row.now : new Date(row.now);
}

function asManualMeta(value: unknown): ManualDeliveryMeta | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    record.source !== 'manual_agent' ||
    (record.deliveryState !== 'reserved' &&
      record.deliveryState !== 'in_flight' &&
      record.deliveryState !== 'delivery_unknown' &&
      record.deliveryState !== 'accepted' &&
      record.deliveryState !== 'failed')
  ) {
    return null;
  }
  return record as ManualDeliveryMeta;
}

async function patchExactState(input: {
  messageId: string;
  deliveryToken: string;
  from: 'reserved' | 'in_flight' | 'delivery_unknown';
  patch: Record<string, unknown>;
  tx?: Tx;
}): Promise<void> {
  const execute = async (tx: Tx): Promise<void> => {
    const [updated] = await tx
      .update(messages)
      .set({
        aiMeta: sql`COALESCE(${messages.aiMeta}, '{}'::jsonb) || ${JSON.stringify(
          input.patch,
        )}::jsonb`,
      })
      .where(
        and(
          eq(messages.id, input.messageId),
          sql`${messages.aiMeta}->>'source' = 'manual_agent'`,
          sql`${messages.aiMeta}->>'deliveryState' = ${input.from}`,
          sql`${messages.aiMeta}->>'deliveryToken' = ${input.deliveryToken}`,
        ),
      )
      .returning({ id: messages.id });
    if (!updated) throw new ManualOutboundTokenLostError(input.messageId);
  };
  if (input.tx) await execute(input.tx);
  else await db.transaction(execute);
}

export type ManualOutboundClaim =
  | { status: 'claimed'; deliveryToken: string }
  | { status: 'duplicate' | 'legacy' };

/** Claim an unowned or expired pre-provider reservation. */
export async function claimManualOutboundDelivery(input: {
  target: { conversationId: string };
  messageId: string;
}): Promise<ManualOutboundClaim> {
  return db.transaction(async (tx) => {
    const now = await databaseNow(tx);
    const deliveryToken = randomUUID();
    const patch = {
      delivery: 'pending',
      deliveryState: 'reserved',
      deliveryToken,
      deliveryReservedAt: now.toISOString(),
      deliveryLeaseExpiresAt: new Date(
        now.getTime() + MANUAL_RESERVED_TTL_MS,
      ).toISOString(),
      providerStarted: false,
      providerStartedAt: null,
    };
    const [claimed] = await tx
      .update(messages)
      .set({
        aiMeta: sql`COALESCE(${messages.aiMeta}, '{}'::jsonb) || ${JSON.stringify(
          patch,
        )}::jsonb`,
      })
      .where(
        and(
          eq(messages.id, input.messageId),
          eq(messages.conversationId, input.target.conversationId),
          sql`${messages.aiMeta}->>'source' = 'manual_agent'`,
          sql`${messages.aiMeta}->>'deliveryState' = 'reserved'`,
          sql`(
            ${messages.aiMeta}->>'deliveryToken' IS NULL
            OR ${messages.aiMeta}->>'deliveryLeaseExpiresAt' IS NULL
            OR (${messages.aiMeta}->>'deliveryLeaseExpiresAt')::timestamptz <= clock_timestamp()
          )`,
        ),
      )
      .returning({ id: messages.id });
    if (claimed) return { status: 'claimed', deliveryToken };

    const [row] = await tx
      .select({ aiMeta: messages.aiMeta })
      .from(messages)
      .where(
        and(
          eq(messages.id, input.messageId),
          eq(messages.conversationId, input.target.conversationId),
        ),
      )
      .limit(1);
    return asManualMeta(row?.aiMeta)
      ? { status: 'duplicate' }
      : { status: 'legacy' };
  });
}

/** Exact-token durable marker immediately before crossing the provider boundary. */
export async function markManualOutboundProviderStarted(input: {
  messageId: string;
  deliveryToken: string;
}): Promise<void> {
  await db.transaction(async (tx) => {
    const now = await databaseNow(tx);
    const patch = {
      deliveryState: 'in_flight',
      providerStarted: true,
      providerStartedAt: now.toISOString(),
      deliveryLeaseExpiresAt: null,
    };
    const [updated] = await tx
      .update(messages)
      .set({
        aiMeta: sql`COALESCE(${messages.aiMeta}, '{}'::jsonb) || ${JSON.stringify(
          patch,
        )}::jsonb`,
      })
      .where(
        and(
          eq(messages.id, input.messageId),
          sql`${messages.aiMeta}->>'deliveryState' = 'reserved'`,
          sql`${messages.aiMeta}->>'deliveryToken' = ${input.deliveryToken}`,
          sql`(${messages.aiMeta}->>'deliveryLeaseExpiresAt')::timestamptz > clock_timestamp()`,
        ),
      )
      .returning({ id: messages.id });
    if (!updated) throw new ManualOutboundTokenLostError(input.messageId);
  });
}

export async function markManualOutboundDeliveryUnknown(input: {
  messageId: string;
  deliveryToken: string;
  errorCode: string;
}): Promise<void> {
  await db.transaction(async (tx) => {
    const now = await databaseNow(tx);
    await patchExactState({
      messageId: input.messageId,
      deliveryToken: input.deliveryToken,
      from: 'in_flight',
      patch: {
        delivery: 'unknown',
        deliveryState: 'delivery_unknown',
        deliveryUnknownAt: now.toISOString(),
        errorCode: input.errorCode.slice(0, 255),
      },
      tx,
    });
  });
}

/** Shared exact-token terminal settlement for live, late, restart, and operator paths. */
export async function settleManualOutboundOutcome(input: {
  messageId: string;
  deliveryToken: string;
  outcome: KnownOutcome;
}): Promise<void> {
  await beforeManualSettlementForTests?.();
  await db.transaction(async (tx) => {
    const now = await databaseNow(tx);
    const patch =
      input.outcome.status === 'accepted'
        ? {
            delivery: 'accepted',
            deliveryState: 'accepted',
            deliverySettledAt: now.toISOString(),
            providerMessageId: input.outcome.receipt.providerMessageId,
          }
        : {
            delivery: 'failed',
            deliveryState: 'failed',
            deliverySettledAt: now.toISOString(),
            errorCode: input.outcome.errorCode.slice(0, 255),
          };
    const [row] = await tx
      .select({ aiMeta: messages.aiMeta })
      .from(messages)
      .where(eq(messages.id, input.messageId))
      .for('update');
    const meta = asManualMeta(row?.aiMeta);
    const provenPreProviderNoCall =
      input.outcome.status === 'failed' &&
      input.outcome.errorCode === 'provider_not_called' &&
      meta?.deliveryState === 'reserved' &&
      meta.providerStarted === false;
    if (
      !meta ||
      meta.deliveryToken !== input.deliveryToken ||
      (meta.deliveryState !== 'in_flight' &&
        meta.deliveryState !== 'delivery_unknown' &&
        !provenPreProviderNoCall)
    ) {
      throw new ManualOutboundTokenLostError(input.messageId);
    }
    await patchExactState({
      messageId: input.messageId,
      deliveryToken: input.deliveryToken,
      from: provenPreProviderNoCall ? 'reserved' : meta.deliveryState as
        | 'in_flight'
        | 'delivery_unknown',
      patch,
      tx,
    });
  });
}

function lateOutcomeSettlement(
  messageId: string,
  deliveryToken: string,
  error: DeliveryUnknownError<OutboundTextReceipt>,
): Promise<LateOutcome> {
  const settlement = error.outcome.then(
    async (outcome): Promise<LateOutcome> => {
      if (outcome.status === 'delivery_unknown') {
        return { status: 'delivery_unknown', errorCode: error.reason };
      }
      const known: KnownOutcome =
        outcome.status === 'accepted'
          ? outcome
          : {
              status: 'failed',
              errorCode: manualFailureCode(outcome.error),
            };
      await settleManualOutboundOutcome({
        messageId,
        deliveryToken,
        outcome: known,
      });
      return known;
    },
  );
  // The returned promise remains observable by recovery/handoff code. Attach a
  // rejection observer only to prevent an ignored late stale-token result from
  // becoming a process-level unhandled rejection.
  void settlement.catch(() => undefined);
  return settlement;
}

export function manualFailureCode(error: unknown): string {
  if (error instanceof OutsideWindowError || isOutsideWindowError(error)) {
    return 'outside_window';
  }
  const status =
    error && typeof error === 'object'
      ? ((error as { httpStatus?: unknown; status?: unknown }).httpStatus ??
        (error as { status?: unknown }).status)
      : null;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return 'provider_rejected';
  }
  if (
    error instanceof Error &&
    (error.name === 'ZodError' || /validation failed/i.test(error.message))
  ) {
    return 'validation_failed';
  }
  return 'send_failed';
}

function settlementHandoff(
  messageId: string,
  deliveryToken: string,
  outcome: KnownOutcome,
): Promise<KnownOutcome> {
  const settlement = settleManualOutboundOutcome({
    messageId,
    deliveryToken,
    outcome,
  }).then(() => outcome);
  void settlement.catch(() => undefined);
  return settlement;
}

/**
 * Execute a previously-authorized manual outbound intent. Only a stale
 * pre-provider reservation can be reclaimed. Once provider start is durable,
 * every retry is a duplicate and must use evidence-based reconciliation.
 */
export async function runManualOutboundDelivery(input: {
  target: WaServiceScope & {
    conversationId: string;
    buyerJid: string;
  };
  messageId: string;
  send: () => Promise<OutboundTextReceipt>;
}): Promise<ManualOutboundResult> {
  const claim = await claimManualOutboundDelivery(input);
  if (claim.status !== 'claimed') return claim;
  const deliveryToken = claim.deliveryToken;

  try {
    await markManualOutboundProviderStarted({
      messageId: input.messageId,
      deliveryToken,
    });
  } catch (error) {
    if (error instanceof ManualOutboundTokenLostError)
      return { status: 'stale' };
    throw error;
  }

  let receipt: OutboundTextReceipt;
  try {
    receipt = await input.send();
  } catch (error) {
    if (error instanceof DeliveryUnknownError) {
      try {
        await markManualOutboundDeliveryUnknown({
          messageId: input.messageId,
          deliveryToken,
          errorCode: error.reason,
        });
      } catch (settlementError) {
        if (settlementError instanceof ManualOutboundTokenLostError) {
          return { status: 'stale' };
        }
        throw settlementError;
      }
      return {
        status: 'delivery_unknown',
        errorCode: error.reason,
        deliveryToken,
        settlement: lateOutcomeSettlement(
          input.messageId,
          deliveryToken,
          error as DeliveryUnknownError<OutboundTextReceipt>,
        ),
      };
    }
    const errorCode = manualFailureCode(error);
    const outcome: KnownOutcome = { status: 'failed', errorCode };
    try {
      await settleManualOutboundOutcome({
        messageId: input.messageId,
        deliveryToken,
        outcome,
      });
    } catch (settlementError) {
      if (settlementError instanceof ManualOutboundTokenLostError) {
        return { status: 'stale' };
      }
      return {
        status: 'settlement_required',
        deliveryToken,
        outcome,
        settlement: settlementHandoff(
          input.messageId,
          deliveryToken,
          outcome,
        ),
      };
    }
    return { status: 'failed', errorCode };
  }

  const outcome: KnownOutcome = { status: 'accepted', receipt };
  try {
    await settleManualOutboundOutcome({
      messageId: input.messageId,
      deliveryToken,
      outcome,
    });
  } catch (error) {
    // Provider acceptance is already proven. A local settlement failure must
    // stay quarantined; it can never be rewritten as a definite send failure.
    if (error instanceof ManualOutboundTokenLostError) {
      return { status: 'stale' };
    }
    return {
      status: 'settlement_required',
      deliveryToken,
      outcome,
      settlement: settlementHandoff(
        input.messageId,
        deliveryToken,
        outcome,
      ),
    };
  }
  return { status: 'accepted', receipt };
}

function tokenReference(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export type ManualOutboundOperatorStatus =
  | { state: 'not_found' }
  | { state: 'legacy' }
  | {
      state: ManualDeliveryState;
      messageId: string;
      leaseReference: string | null;
      providerStarted: boolean;
      providerMessageId: string | null;
      reservedAt: string | null;
      providerStartedAt: string | null;
      unknownAt: string | null;
      settledAt: string | null;
      errorCode: string | null;
    };

export async function getManualOutboundOperatorStatus(
  messageId: string,
): Promise<ManualOutboundOperatorStatus> {
  const [row] = await db
    .select({ aiMeta: messages.aiMeta })
    .from(messages)
    .where(eq(messages.id, messageId))
    .limit(1);
  if (!row) return { state: 'not_found' };
  const meta = asManualMeta(row.aiMeta);
  if (!meta) return { state: 'legacy' };
  return {
    state: meta.deliveryState,
    messageId,
    leaseReference:
      typeof meta.deliveryToken === 'string'
        ? tokenReference(meta.deliveryToken)
        : null,
    providerStarted: meta.providerStarted === true,
    providerMessageId:
      typeof meta.providerMessageId === 'string'
        ? meta.providerMessageId
        : null,
    reservedAt:
      typeof meta.deliveryReservedAt === 'string'
        ? meta.deliveryReservedAt
        : null,
    providerStartedAt:
      typeof meta.providerStartedAt === 'string'
        ? meta.providerStartedAt
        : null,
    unknownAt:
      typeof meta.deliveryUnknownAt === 'string'
        ? meta.deliveryUnknownAt
        : null,
    settledAt:
      typeof meta.deliverySettledAt === 'string'
        ? meta.deliverySettledAt
        : null,
    errorCode: typeof meta.errorCode === 'string' ? meta.errorCode : null,
  };
}

/** Evidence-based operator settlement; there is deliberately no resend action. */
export async function reconcileManualOutboundDelivery(input: {
  messageId: string;
  leaseReference: string;
  reason: string;
  outcome: KnownOutcome;
}): Promise<void> {
  const reason = input.reason.trim();
  if (reason.length < 12 || reason.length > 500 || /[\r\n\0]/.test(reason)) {
    throw new Error(
      'reconciliation reason must be 12-500 single-line characters',
    );
  }
  const [row] = await db
    .select({ aiMeta: messages.aiMeta })
    .from(messages)
    .where(eq(messages.id, input.messageId))
    .limit(1);
  const meta = asManualMeta(row?.aiMeta);
  if (
    !meta ||
    typeof meta.deliveryToken !== 'string' ||
    tokenReference(meta.deliveryToken) !== input.leaseReference
  ) {
    throw new ManualOutboundTokenLostError(input.messageId);
  }
  await settleManualOutboundOutcome({
    messageId: input.messageId,
    deliveryToken: meta.deliveryToken,
    outcome: input.outcome,
  });
}
