import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { db, messages } from '@reeltor/db';

type ManualState =
  | 'reserved'
  | 'in_flight'
  | 'delivery_unknown'
  | 'accepted'
  | 'failed';

type Meta = Record<string, unknown>;

function asMeta(value: unknown): Meta | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const meta = value as Meta;
  return meta.source === 'manual_agent' ? meta : null;
}

function tokenReference(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export class ManualDeliveryOperatorTokenLostError extends Error {
  constructor(readonly messageId: string) {
    super(`manual delivery reconciliation token lost: ${messageId}`);
    this.name = 'ManualDeliveryOperatorTokenLostError';
  }
}

export async function getManualDeliveryOperatorStatus(messageId: string) {
  const [row] = await db
    .select({ aiMeta: messages.aiMeta })
    .from(messages)
    .where(eq(messages.id, messageId))
    .limit(1);
  if (!row) return { state: 'not_found' as const };
  const meta = asMeta(row.aiMeta);
  if (!meta) return { state: 'legacy' as const };
  const token = typeof meta.deliveryToken === 'string' ? meta.deliveryToken : null;
  return {
    state: meta.deliveryState as ManualState,
    messageId,
    leaseReference: token ? tokenReference(token) : null,
    providerStarted: meta.providerStarted === true,
    providerMessageId:
      typeof meta.providerMessageId === 'string' ? meta.providerMessageId : null,
    errorCode: typeof meta.errorCode === 'string' ? meta.errorCode : null,
  };
}

export async function reconcileManualDeliveryOperator(input: {
  messageId: string;
  leaseReference: string;
  reason: string;
  outcome:
    | { status: 'accepted'; providerMessageId: string }
    | { status: 'failed'; errorCode: string };
}): Promise<void> {
  const reason = input.reason.trim();
  if (reason.length < 12 || reason.length > 500 || /[\r\n\0]/.test(reason)) {
    throw new Error(
      'reconciliation reason must be 12-500 single-line characters',
    );
  }
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ aiMeta: messages.aiMeta })
      .from(messages)
      .where(eq(messages.id, input.messageId))
      .for('update')
      .limit(1);
    const meta = asMeta(row?.aiMeta);
    const token = typeof meta?.deliveryToken === 'string' ? meta.deliveryToken : null;
    const state = meta?.deliveryState;
    if (
      !token ||
      tokenReference(token) !== input.leaseReference ||
      (state !== 'in_flight' && state !== 'delivery_unknown')
    ) {
      throw new ManualDeliveryOperatorTokenLostError(input.messageId);
    }
    const [clock] = await tx.execute<{ now: Date | string }>(
      sql`SELECT clock_timestamp() AS now`,
    );
    const now = clock?.now instanceof Date ? clock.now : new Date(String(clock?.now));
    const patch =
      input.outcome.status === 'accepted'
        ? {
            delivery: 'accepted',
            deliveryState: 'accepted',
            providerMessageId: input.outcome.providerMessageId,
            deliverySettledAt: now.toISOString(),
            reconciliationReason: reason,
            reconciledAt: now.toISOString(),
          }
        : {
            delivery: 'failed',
            deliveryState: 'failed',
            errorCode: input.outcome.errorCode,
            deliverySettledAt: now.toISOString(),
            reconciliationReason: reason,
            reconciledAt: now.toISOString(),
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
          sql`${messages.aiMeta}->>'source' = 'manual_agent'`,
          sql`${messages.aiMeta}->>'deliveryState' = ${state as string}`,
          sql`${messages.aiMeta}->>'deliveryToken' = ${token}`,
        ),
      )
      .returning({ id: messages.id });
    if (!updated) throw new ManualDeliveryOperatorTokenLostError(input.messageId);
  });
}
