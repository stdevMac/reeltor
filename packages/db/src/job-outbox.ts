/**
 * Transactional job outbox — domain row + enqueue event commit together;
 * workers claim with SKIP LOCKED and publish to BullMQ outside the txn.
 *
 * Status machine:
 *   pending → publishing (claim, lease via available_at)
 *   publishing → published (markOutboxPublished)
 *   publishing → pending + backoff (markOutboxFailed, attempts < max)
 *   publishing → failed (markOutboxFailed, attempts >= max, noncritical only)
 *   money-critical topics retry transient failures indefinitely with capped backoff
 *   publishing with expired available_at is reclaimable (lease expiry)
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from './client';
import { jobOutbox, type JobOutbox } from './schema';

export type OutboxTopic =
  | 'scrape-listing'
  | 'classify-photo'
  | 'import-photos'
  | 'expand-import-batch'
  | 'wa-outbound'
  | 'assistant-support-email'
  | 'viewing-notification'
  | 'viewing-reminder'
  | 'viewing-reminder-cancel'
  | 'process-video'
  | 'video-terminal-settlement'
  | 'calendar-event-sync';

export const OUTBOX_TOPICS: readonly OutboxTopic[] = [
  'scrape-listing',
  'classify-photo',
  'import-photos',
  'expand-import-batch',
  'wa-outbound',
  'assistant-support-email',
  'viewing-notification',
  'viewing-reminder',
  'viewing-reminder-cancel',
  'process-video',
  'video-terminal-settlement',
  'calendar-event-sync',
] as const;

const INDEFINITE_RETRY_OUTBOX_TOPICS: ReadonlySet<OutboxTopic> = new Set([
  'process-video',
  'video-terminal-settlement',
  // Transactional customer communication must survive a Redis/runner outage;
  // terminalizing after a few minutes would strand a committed booking state.
  'viewing-notification',
  'wa-outbound',
  'viewing-reminder',
]);

export type JobOutboxRow = JobOutbox;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type JobOutboxTransaction = Tx;

/** How long a claim holds a row before another worker may reclaim it. */
// Covers a whole batch, including slow SMTP sends: a lease that ends mid-batch
// lets another publisher send the same email again.
export const OUTBOX_LEASE_MS = 3 * 60_000;

/** Claim attempts before terminal failure (incremented on each claim). */
export const OUTBOX_MAX_ATTEMPTS = 8;

export class OutboxClaimLostError extends Error {
  readonly id: string;

  constructor(id: string) {
    super(`outbox claim lost: ${id}`);
    this.name = 'OutboxClaimLostError';
    this.id = id;
  }
}

function payloadRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

/**
 * Persist the email half of a composite viewing notification while the
 * publisher still owns the row. The row lock + latest-payload merge prevents
 * a concurrent WA lifecycle update from being overwritten.
 */
export async function markViewingRequestEmailDelivered(
  id: string,
  claimToken: string,
  idempotencyKey: string,
  acceptedAt: Date = new Date(),
): Promise<void> {
  if (
    idempotencyKey.length === 0 ||
    idempotencyKey.length > 255 ||
    /[\r\n\0]/.test(idempotencyKey)
  ) {
    throw new Error('invalid viewing request email idempotency key');
  }

  await db.transaction(async (tx) => {
    const [row] = await tx.select({ payload: jobOutbox.payload })
      .from(jobOutbox)
      .where(and(
        eq(jobOutbox.id, id),
        eq(jobOutbox.topic, 'viewing-notification'),
        eq(jobOutbox.status, 'publishing'),
        eq(jobOutbox.claimToken, claimToken),
      ))
      .for('update')
      .limit(1);
    if (!row) throw new OutboxClaimLostError(id);

    const payload = payloadRecord(row.payload);
    const current = payloadRecord(payload.emailDelivery);
    if (
      current.state === 'accepted' &&
      current.idempotencyKey === idempotencyKey
    ) return;

    await tx.update(jobOutbox).set({
      payload: {
        ...payload,
        emailDelivery: {
          ...current,
          state: 'accepted',
          idempotencyKey,
          acceptedAt: acceptedAt.toISOString(),
        },
      },
    }).where(and(
      eq(jobOutbox.id, id),
      eq(jobOutbox.status, 'publishing'),
      eq(jobOutbox.claimToken, claimToken),
    ));
  });
}

const OUTBOX_BACKOFF_BASE_MS = 1_000;
const OUTBOX_BACKOFF_MAX_MS = 15 * 60_000;

/** Exponential backoff after a failed publish attempt (attempts is post-claim). */
export function outboxBackoffMs(attempts: number): number {
  const exp = Math.max(0, attempts - 1);
  return Math.min(OUTBOX_BACKOFF_MAX_MS, OUTBOX_BACKOFF_BASE_MS * 2 ** exp);
}

function assertTopic(topic: string): asserts topic is OutboxTopic {
  if (!(OUTBOX_TOPICS as readonly string[]).includes(topic)) {
    throw new Error(`invalid outbox topic: ${topic}`);
  }
}

/**
 * Insert an outbox event inside an existing domain transaction.
 * Same dedupe_key is a no-op (unique constraint) so domain retries stay safe;
 * returns false when that happened.
 */
export async function insertOutbox(
  tx: Tx,
  event: {
    topic: OutboxTopic;
    dedupeKey: string;
    payload: unknown;
    /** Defaults to now; tests pass a fixed clock. */
    availableAt?: Date;
  },
): Promise<boolean> {
  assertTopic(event.topic);
  const availableAt = event.availableAt ?? new Date();
  const inserted = await tx
    .insert(jobOutbox)
    .values({
      topic: event.topic,
      dedupeKey: event.dedupeKey,
      // jsonb column — arbitrary JSON payloads for publishers to re-validate.
      payload: event.payload as Record<string, unknown>,
      status: 'pending',
      attempts: 0,
      availableAt,
    })
    .onConflictDoNothing({ target: jobOutbox.dedupeKey })
    .returning({ id: jobOutbox.id });
  return inserted.length > 0;
}

/**
 * Claim up to `limit` ready outbox rows (pending/publishing past available_at)
 * using FOR UPDATE SKIP LOCKED so concurrent publishers never share a row.
 *
 */
export async function claimOutbox(args: {
  workerId: string;
  limit: number;
  now: Date;
}): Promise<JobOutboxRow[]> {
  const { workerId, limit, now } = args;

  if (limit <= 0) return [];

  const leaseUntil = new Date(now.getTime() + OUTBOX_LEASE_MS);
  const nowIso = now.toISOString();

  return db.transaction(async (tx) => {
    const locked = await tx.execute<{ id: string }>(sql`
      SELECT id
      FROM job_outbox
      WHERE status IN ('pending', 'publishing')
        AND available_at <= ${nowIso}::timestamptz
      ORDER BY available_at ASC, created_at ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    `);

    const ids = (Array.isArray(locked) ? locked : []).map((r) => r.id);
    if (ids.length === 0) return [];

    return tx
      .update(jobOutbox)
      .set({
        status: 'publishing',
        claimedAt: now,
        claimedBy: workerId,
        claimToken: sql`gen_random_uuid()`,
        availableAt: leaseUntil,
        attempts: sql`${jobOutbox.attempts} + 1`,
      })
      .where(inArray(jobOutbox.id, ids))
      .returning();
  });
}

export async function markOutboxPublished(
  id: string,
  claimToken: string,
  now: Date,
): Promise<void> {
  const updated = await db
    .update(jobOutbox)
    .set({
      status: 'published',
      publishedAt: now,
      lastError: null,
      claimedAt: null,
      claimedBy: null,
      claimToken: null,
    })
    .where(
      and(
        eq(jobOutbox.id, id),
        eq(jobOutbox.status, 'publishing'),
        eq(jobOutbox.claimToken, claimToken),
      ),
    )
    .returning({ id: jobOutbox.id });

  if (updated.length > 0) return;
  throw new OutboxClaimLostError(id);
}

/**
 * Record a transient publish failure. Schedules retry with capped exponential
 * backoff. Critical render/communication topics retry indefinitely;
 * noncritical topics become terminal `failed` after OUTBOX_MAX_ATTEMPTS.
 * Permanent payload failures use markOutboxTerminalFailed instead.
 */
export async function markOutboxFailed(
  id: string,
  claimToken: string,
  error: string,
  now: Date,
): Promise<void> {
  const [row] = await db
    .select()
    .from(jobOutbox)
    .where(eq(jobOutbox.id, id))
    .limit(1);

  if (!row || row.status !== 'publishing' || row.claimToken !== claimToken) {
    throw new OutboxClaimLostError(id);
  }

  if (
    row.attempts >= OUTBOX_MAX_ATTEMPTS &&
    !INDEFINITE_RETRY_OUTBOX_TOPICS.has(row.topic as OutboxTopic)
  ) {
    const updated = await db
      .update(jobOutbox)
      .set({
        status: 'failed',
        lastError: error,
        claimedAt: null,
        claimedBy: null,
        claimToken: null,
      })
      .where(
        and(
          eq(jobOutbox.id, id),
          eq(jobOutbox.status, 'publishing'),
          eq(jobOutbox.claimToken, claimToken),
        ),
      )
      .returning({ id: jobOutbox.id });
    if (updated.length === 0) throw new OutboxClaimLostError(id);
    return;
  }

  const updated = await db
    .update(jobOutbox)
    .set({
      status: 'pending',
      lastError: error,
      claimedAt: null,
      claimedBy: null,
      claimToken: null,
      availableAt: new Date(now.getTime() + outboxBackoffMs(row.attempts)),
    })
    .where(
      and(
        eq(jobOutbox.id, id),
        eq(jobOutbox.status, 'publishing'),
        eq(jobOutbox.claimToken, claimToken),
      ),
    )
    .returning({ id: jobOutbox.id });
  if (updated.length === 0) throw new OutboxClaimLostError(id);
}

/**
 * Permanent failure (e.g. malformed payload). Visible to ops; never reclaimed.
 * Requires the current claim token; stale or replayed claims are rejected.
 */
export async function markOutboxTerminalFailed(
  id: string,
  claimToken: string,
  error: string,
): Promise<void> {
  const updated = await db
    .update(jobOutbox)
    .set({
      status: 'failed',
      lastError: error,
      claimedAt: null,
      claimedBy: null,
      claimToken: null,
    })
    .where(
      and(
        eq(jobOutbox.id, id),
        eq(jobOutbox.status, 'publishing'),
        eq(jobOutbox.claimToken, claimToken),
      ),
    )
    .returning({ id: jobOutbox.id });
  if (updated.length === 0) throw new OutboxClaimLostError(id);
}

/**
 * Release unprocessed claims (graceful publisher shutdown). Rows become
 * immediately reclaimable; attempts are left as-is (already incremented).
 */
export async function releaseOutboxClaims(
  claims: Array<{ id: string; claimToken: string }>,
  now: Date,
): Promise<void> {
  await Promise.all(
    claims.map(async ({ id, claimToken }) => {
      const updated = await db
        .update(jobOutbox)
        .set({
          status: 'pending',
          claimedAt: null,
          claimedBy: null,
          claimToken: null,
          availableAt: now,
        })
        .where(
          and(
            eq(jobOutbox.id, id),
            eq(jobOutbox.status, 'publishing'),
            eq(jobOutbox.claimToken, claimToken),
          ),
        )
        .returning({ id: jobOutbox.id });
      if (updated.length === 0) throw new OutboxClaimLostError(id);
    }),
  );
}
