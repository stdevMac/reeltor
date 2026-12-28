import { and, desc, eq, exists, or, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import {
  buyerOptedOut,
  conversations,
  db,
  followMergedLead,
  leads,
  messages,
  jobOutbox,
  orgMembers,
  users,
  viewings,
  VIEWING_AGENT_PROVIDER_ACTIVE_LEASE_MS,
  withViewingBuyerProviderLivenessFence,
  withViewingAgentProviderLivenessFence,
} from '@reeltor/db';
import type { ViewingSenders } from './viewing-notify-subscriber';
import {
  classifySendFailure,
  DeliveryUnknownError,
  isTelegramPeerJid,
  NotSentError,
  sendFailureCode,
} from '@reeltor/messaging';
import type { ViewingNoticeKind } from '@reeltor/storage-notify/notify';
import {
  e164ToJid,
  isWhatsappPeerJid,
  type OutboundTextReceipt,
} from './transport/index';

export interface CreateViewingSendersDeps {
  /** Agent whose transport receives this notification subscription. */
  assignedUserId: string;
  /** Agent-facing notifications intentionally remain a separate, unmetered lane. */
  sendToJid: ViewingSenders['sendToJid'];
  /** For notices WhatsApp did not take, or never answered about. */
  emailAgent?: (viewingId: string, kind: ViewingNoticeKind) => Promise<void>;
  reportBuyerNotTold?: ViewingSenders['reportBuyerNotTold'];
  /** Provider boundary. Throw when transport delivery was not attempted. */
  sendBuyerText: (
    buyerJid: string,
    text: string,
    conversationId: string,
  ) => Promise<OutboundTextReceipt | void>;
  /** Test seam for a process death after provider acceptance, before DB ack. */
  afterAgentProviderSend?: () => Promise<void>;
  /** Test seam for a process death after durable reserve, before provider start. */
  afterAgentDeliveryReserved?: () => Promise<void>;
  /** Test seam for death after durable provider-start, before invocation. */
  afterAgentProviderBegan?: () => Promise<void>;
  /** Test seam after buyer provider-start and liveness fencing. */
  afterBuyerProviderBegan?: () => Promise<void>;
}

/** Buyers reachable by push: WhatsApp phones and Telegram chats, never web:<session>. */
export function isDeliverablePeerJid(jid: string): boolean {
  return isWhatsappPeerJid(jid) || isTelegramPeerJid(jid);
}

/**
 * Where to reach the buyer of a viewing booked in the website chat: the number
 * they left with it, else in that chat, else the lead made from the chat. A lead
 * the agent already knew keeps its own thread, so it is not found from here.
 */
async function webBuyerPeerJid(
  tx: Pick<typeof db, 'select'>,
  { viewingId, conversationId }: { viewingId: string; conversationId: string },
): Promise<string | null> {
  const [viewing] = await tx
    .select({ phone: viewings.buyerWhatsappE164 })
    .from(viewings)
    .where(
      and(
        eq(viewings.id, viewingId),
        eq(viewings.conversationId, conversationId),
      ),
    )
    .limit(1);
  const [inChat] = viewing?.phone
    ? []
    : await tx
        .select({ phone: sql<string>`${messages.aiMeta}->>'phoneE164'` })
        .from(messages)
        .where(
          and(
            eq(messages.conversationId, conversationId),
            eq(messages.direction, 'in'),
            sql`${messages.aiMeta}->>'phoneE164' IS NOT NULL`,
          ),
        )
        .orderBy(desc(messages.createdAt))
        .limit(1);
  const phone = viewing?.phone ?? inChat?.phone;
  if (phone) {
    const jid = e164ToJid(phone);
    if (jid && isDeliverablePeerJid(jid)) return jid;
  }
  const [row] = await tx
    .select()
    .from(leads)
    .where(eq(leads.conversationId, conversationId))
    .limit(1);
  // A lead without a number may have been merged into the buyer's WhatsApp lead.
  const lead =
    row && !isDeliverablePeerJid(row.buyerJid)
      ? await followMergedLead(tx, row)
      : row;
  return lead && isDeliverablePeerJid(lead.buyerJid) ? lead.buyerJid : null;
}

/**
 * The visit is on one agent's calendar; in a team the buyer's thread may belong
 * to another, but never to another workspace.
 */
export function threadOfViewing(viewingId: string, viewingAgentId: string) {
  return or(
    eq(conversations.userId, viewingAgentId),
    exists(
      db
        .select({ one: sql`1` })
        .from(viewings)
        .where(
          and(
            eq(viewings.id, viewingId),
            eq(viewings.userId, viewingAgentId),
            eq(viewings.orgId, conversations.orgId),
          ),
        ),
    ),
  );
}

interface AgentTextTransport {
  getOwnJid(): string | null;
  sendText(jid: string, text: string): Promise<unknown>;
  sendTextTracked?(jid: string, text: string): Promise<OutboundTextReceipt>;
}

/** Reconnect may remove the transport after the outer routing check. */
export async function sendAgentTextWithLiveTransport(
  getTransport: () => AgentTextTransport | null | undefined,
  jid: string,
  text: string,
): Promise<string | null> {
  const transport = getTransport();
  if (!transport || !transport.getOwnJid()) {
    throw new NotSentError('the agent has no WhatsApp to be written from', {
      code: 'transport_unavailable',
    });
  }
  if (transport.sendTextTracked) {
    return (await transport.sendTextTracked(jid, text)).providerMessageId;
  }
  await transport.sendText(jid, text);
  return null;
}

type AgentDeliveryState =
  | 'reserved'
  | 'in_flight'
  | 'accepted'
  | 'delivery_unknown'
  | 'failed';

const AGENT_DELIVERY_RESERVATION_LEASE_MS = 60_000;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function databaseNow(tx: Tx): Promise<Date> {
  const rows = await tx.execute<{ now: Date }>(
    sql`SELECT clock_timestamp() AS now`,
  );
  const value = rows[0]?.now;
  return value instanceof Date ? value : new Date(String(value));
}

type AgentReservation =
  | { kind: 'acquired'; claimToken: string }
  | { kind: 'busy' }
  | { kind: 'terminal' };

function payloadRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

/** A new request already went out by email next to this notification. */
async function hasOwnEmail(outboxId: string): Promise<boolean> {
  const [row] = await db
    .select({ payload: jobOutbox.payload })
    .from(jobOutbox)
    .where(eq(jobOutbox.id, outboxId))
    .limit(1);
  return payloadRecord(row?.payload).email !== undefined;
}

/** Every agent-facing kind carries a deliveryKey (see index.ts). */
const AGENT_NOTIFICATION_KINDS: ReadonlySet<unknown> = new Set([
  'agent_new_request',
  'agent_reminder',
  'agent_outcome_prompt',
]);

async function reserveAgentDelivery(
  deliveryKey: string,
  viewingId: string,
): Promise<AgentReservation> {
  const claimToken = randomUUID();
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: jobOutbox.id, payload: jobOutbox.payload })
      .from(jobOutbox)
      .where(and(
        eq(jobOutbox.topic, 'viewing-notification'),
        eq(jobOutbox.dedupeKey, deliveryKey),
      ))
      .for('update')
      .limit(1);
    if (!row) throw new Error('viewing notification outbox row not found');
    const payload = payloadRecord(row.payload);
    const notification = payloadRecord(payload.notification);
    if (
      !AGENT_NOTIFICATION_KINDS.has(notification.kind) ||
      notification.viewingId !== viewingId
    ) {
      throw new Error('viewing notification outbox identity mismatch');
    }
    const prior = payloadRecord(payload.agentDelivery);
    const now = await databaseNow(tx);
    const state = prior.state;
    const priorGeneration = Number(prior.attemptGeneration ?? 0);
    if (state === 'reserved') {
      const leaseExpiresAt =
        typeof prior.reservationExpiresAt === 'string'
          ? Date.parse(prior.reservationExpiresAt)
          : Number.NaN;
      if (Number.isFinite(leaseExpiresAt) && leaseExpiresAt > now.getTime()) {
        return { kind: 'busy' };
      }
    }
    if (
      state === 'in_flight' ||
      state === 'accepted' ||
      state === 'delivery_unknown'
    ) {
      return { kind: 'terminal' };
    }
    await tx.update(jobOutbox).set({
      payload: {
        ...payload,
        agentDelivery: {
          state: 'reserved',
          viewingId,
          claimToken,
          attemptGeneration: Number.isFinite(priorGeneration)
            ? priorGeneration + 1
            : 1,
          reservedAt: now.toISOString(),
          reservationExpiresAt: new Date(
            now.getTime() + AGENT_DELIVERY_RESERVATION_LEASE_MS,
          ).toISOString(),
        },
      },
    }).where(eq(jobOutbox.id, row.id));
    return { kind: 'acquired', claimToken };
  });
}

async function beginAgentProviderDelivery(
  deliveryKey: string,
  viewingId: string,
  claimToken: string,
): Promise<string | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: jobOutbox.id, payload: jobOutbox.payload })
      .from(jobOutbox)
      .where(and(
        eq(jobOutbox.topic, 'viewing-notification'),
        eq(jobOutbox.dedupeKey, deliveryKey),
      ))
      .for('update')
      .limit(1);
    if (!row) throw new Error('viewing notification outbox row not found');
    const payload = payloadRecord(row.payload);
    const current = payloadRecord(payload.agentDelivery);
    if (
      current.viewingId !== viewingId ||
      current.state !== 'reserved' ||
      current.claimToken !== claimToken
    ) {
      return null;
    }
    const now = await databaseNow(tx);
    await tx.update(jobOutbox).set({
      payload: {
        ...payload,
        agentDelivery: {
          ...current,
          state: 'in_flight',
          reservationExpiresAt: null,
          providerStarted: true,
          providerStartedAt: now.toISOString(),
          providerOperationState: 'active',
          providerLeaseExpiresAt: new Date(
            now.getTime() + VIEWING_AGENT_PROVIDER_ACTIVE_LEASE_MS,
          ).toISOString(),
        },
      },
    }).where(eq(jobOutbox.id, row.id));
    return row.id;
  });
}

async function settleAgentDelivery(
  deliveryKey: string,
  viewingId: string,
  claimToken: string,
  state: AgentDeliveryState,
  details: {
    errorCode?: string;
    /** With the text, lets a failure reported later reach the agent by email. */
    providerMessageId?: string;
    text?: string;
  } = {},
): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: jobOutbox.id, payload: jobOutbox.payload })
      .from(jobOutbox)
      .where(and(
        eq(jobOutbox.topic, 'viewing-notification'),
        eq(jobOutbox.dedupeKey, deliveryKey),
      ))
      .for('update')
      .limit(1);
    if (!row) throw new Error('viewing notification outbox row not found');
    const payload = payloadRecord(row.payload);
    const current = payloadRecord(payload.agentDelivery);
    if (
      current.viewingId !== viewingId ||
      current.claimToken !== claimToken ||
      current.state !== 'in_flight'
    ) return;
    const settledAt = await databaseNow(tx);
    await tx.update(jobOutbox).set({
      payload: {
        ...payload,
        agentDelivery: {
          ...current,
          state,
          settledAt: settledAt.toISOString(),
          providerOperationState:
            state === 'delivery_unknown' ? 'quarantined' : 'quiesced',
          ...(state === 'delivery_unknown'
            ? {
                providerLeaseExpiresAt: new Date(
                  settledAt.getTime() +
                    VIEWING_AGENT_PROVIDER_ACTIVE_LEASE_MS,
                ).toISOString(),
              }
            : {}),
          ...(state === 'delivery_unknown'
            ? {}
            : { providerQuiescedAt: settledAt.toISOString() }),
          ...details,
        },
      },
    }).where(eq(jobOutbox.id, row.id));
  });
}

async function settleViewingDelivery(
  messageId: string,
  state: 'accepted' | 'delivery_unknown' | 'failed',
  providerMessageId: string | null,
  errorCode?: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [attempt] = await tx
      .select({
        aiMeta: messages.aiMeta,
        conversationId: messages.conversationId,
      })
      .from(messages)
      .where(eq(messages.id, messageId))
      .for('update')
      .limit(1);
    if (!attempt) throw new Error('viewing delivery attempt not found');
    const [conv] = await tx
      .select({ buyerJid: conversations.buyerJid })
      .from(conversations)
      .where(eq(conversations.id, attempt.conversationId))
      .limit(1);

    const meta = attempt.aiMeta ?? {};
    const currentState = meta.deliveryState;
    // Provider acceptance is terminal. A late rejection callback or a repeated
    // reconciliation must never reopen an accepted notification for retry.
    if (currentState === 'accepted') return;
    if (state === 'delivery_unknown' && currentState !== 'in_flight') return;
    const provenPreProviderNoCall =
      state === 'failed' &&
      errorCode === 'provider_not_called' &&
      currentState === 'reserved' &&
      meta.providerStarted === false;
    const lateAcceptedEvidence =
      state === 'accepted' &&
      currentState === 'failed' &&
      meta.providerStarted === true;
    if (
      (state === 'accepted' || state === 'failed') &&
      currentState !== 'in_flight' &&
      currentState !== 'delivery_unknown' &&
      !provenPreProviderNoCall &&
      !lateAcceptedEvidence
    ) {
      return;
    }

    const accepted = state === 'accepted';
    // A website chat already shows this text (viewing-web-chat.ts): the copy
    // sent to the buyer's WhatsApp stays out of the transcript.
    const visible = accepted && !conv?.buyerJid.startsWith('web:');
    await tx
      .update(messages)
      .set({
        direction: visible ? 'out' : 'system',
        bodyText: visible && typeof meta.notificationText === 'string'
          ? meta.notificationText
          : null,
        aiMeta: {
          ...meta,
          source: accepted
            ? 'viewing_notification'
            : 'viewing_delivery_attempt',
          deliveryState: state,
          providerMessageId,
          errorCode: accepted ? null : (errorCode ?? meta.errorCode ?? null),
          ...(accepted
            ? { recoveryLastError: null, recoveryNextCheckAt: null }
            : {}),
        },
      })
      .where(eq(messages.id, messageId));
  });
}

async function markViewingProviderStarted(messageId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [attempt] = await tx
      .select({ aiMeta: messages.aiMeta })
      .from(messages)
      .where(eq(messages.id, messageId))
      .for('update')
      .limit(1);
    if (!attempt) return false;
    const meta = attempt.aiMeta ?? {};
    const now = await databaseNow(tx);
    const recoveryLease = payloadRecord(meta.recoveryLease);
    const recoveryLeaseUntil = typeof recoveryLease.until === 'string'
      ? Date.parse(recoveryLease.until)
      : Number.NaN;
    if (
      meta.deliveryState !== 'reserved' ||
      meta.providerStarted !== false ||
      (Number.isFinite(recoveryLeaseUntil) &&
        recoveryLeaseUntil > now.getTime())
    ) {
      return false;
    }
    await tx
      .update(messages)
      .set({
        aiMeta: {
          ...meta,
          deliveryState: 'in_flight',
          providerStarted: true,
          providerStartedAt: now.toISOString(),
        },
      })
      .where(eq(messages.id, messageId));
    return true;
  });
}

function deliveryKeyPredicate(
  conversationId: string,
  deliveryKey: string,
) {
  return and(
    eq(messages.conversationId, conversationId),
    or(
      eq(messages.waMessageId, deliveryKey),
      sql`${messages.aiMeta}->>'deliveryKey' = ${deliveryKey}`,
    ),
  );
}

/** Restart/operator reconciliation for a quarantined viewing notification. */
export async function reconcileViewingDelivery(
  deliveryKey: string,
  outcome:
    | { status: 'accepted'; providerMessageId: string | null }
    | { status: 'failed'; errorCode?: string }
    | { status: 'delivery_unknown'; errorCode: string },
): Promise<void> {
  const candidates = await db
    .select({ id: messages.id, aiMeta: messages.aiMeta })
    .from(messages)
    .where(
      or(
        eq(messages.waMessageId, deliveryKey),
        sql`${messages.aiMeta}->>'deliveryKey' = ${deliveryKey}`,
      ),
    );
  const attempt = candidates.sort((left, right) => {
    const leftGeneration = Number(left.aiMeta?.attemptGeneration ?? 1);
    const rightGeneration = Number(right.aiMeta?.attemptGeneration ?? 1);
    return rightGeneration - leftGeneration;
  })[0];
  if (!attempt) throw new Error('viewing delivery attempt not found');
  if (outcome.status === 'accepted') {
    await settleViewingDelivery(
      attempt.id,
      'accepted',
      outcome.providerMessageId,
    );
  } else if (outcome.status === 'failed') {
    await settleViewingDelivery(
      attempt.id,
      'failed',
      null,
      outcome.errorCode ?? 'provider_rejected',
    );
  } else {
    await settleViewingDelivery(
      attempt.id,
      'delivery_unknown',
      null,
      outcome.errorCode,
    );
  }
}

/**
 * Build the viewing subscriber's production senders.
 *
 * Buyer decisions/reminders are durable-conversation work. The entitlement
 * transaction commits an idempotent, non-message delivery attempt before the
 * provider call. Only provider acceptance promotes that row to a transcript.
 * If cancellation owns the lock first, no attempt/send exists. If this attempt
 * owns it first, later cancellation is ordered after durable in-flight state;
 * timeout/process death can neither erase it nor trigger a replay.
 */
export function createViewingSenders(
  deps: CreateViewingSendersDeps,
): ViewingSenders {
  return {
    sendToJid: deps.sendToJid,
    reportBuyerNotTold: deps.reportBuyerNotTold,
    sendAgent: async ({ deliveryKey, viewingId, jid, text, emailKind }) => {
      const reservation = await reserveAgentDelivery(
        deliveryKey,
        viewingId,
      );
      if (reservation.kind === 'terminal') return;
      if (reservation.kind === 'busy') {
        throw new Error('agent delivery reservation is active');
      }
      await deps.afterAgentDeliveryReserved?.();
      const outboxId = await beginAgentProviderDelivery(
        deliveryKey,
        viewingId,
        reservation.claimToken,
      );
      if (!outboxId) return;
      await withViewingAgentProviderLivenessFence({
        outboxId,
        claimToken: reservation.claimToken,
      }, async () => {
        await deps.afterAgentProviderBegan?.();
        let providerMessageId: string | null | void = null;
        try {
          try {
            providerMessageId = await deps.sendToJid(jid, text);
          } catch (err) {
            if (!deps.emailAgent) throw err;
            if (!(await hasOwnEmail(outboxId))) {
              await deps.emailAgent(viewingId, emailKind);
            }
            // Told, but the request may still be running.
            if (classifySendFailure(err) === 'unknown') throw err;
          }
        } catch (err) {
          await settleAgentDelivery(
            deliveryKey,
            viewingId,
            reservation.claimToken,
            classifySendFailure(err) === 'unknown'
              ? 'delivery_unknown'
              : 'failed',
            { errorCode: sendFailureCode(err) },
          );
          throw err;
        }
        // A process death here leaves `in_flight` durable; replay fails closed.
        await deps.afterAgentProviderSend?.();
        await settleAgentDelivery(
          deliveryKey,
          viewingId,
          reservation.claimToken,
          'accepted',
          providerMessageId ? { providerMessageId, text } : {},
        );
      });
    },
    sendBuyer: async ({ deliveryKey, viewingId, conversationId, buyerJid, text }) => {
      if (!conversationId || !buyerJid) return;

      const attempt = await db.transaction(async (tx) => {
        // Lock the exact queued conversation so reassignment cannot redirect a
        // notification between scope authorization and transcript attribution.
        const [target] = await tx
          .select({
            userId: conversations.userId,
            orgId: conversations.orgId,
            mode: conversations.mode,
            isDemo: users.isDemo,
            convBuyerJid: conversations.buyerJid,
          })
          .from(conversations)
          .innerJoin(users, eq(users.id, conversations.userId))
          .where(
            and(
              eq(conversations.id, conversationId),
              threadOfViewing(viewingId, deps.assignedUserId),
            ),
          )
          .for('update')
          .limit(1);
        if (!target) return null;
        if (target.mode === 'opted_out') return 'refused' as const;
        // Listing-chat threads stay on web:<session>. Confirmations must go
        // to the captured phone, never a digit-stripped web token.
        let peerJid = isDeliverablePeerJid(buyerJid) ? buyerJid : null;
        if (!peerJid && isDeliverablePeerJid(target.convBuyerJid)) {
          peerJid = target.convBuyerJid;
        }
        peerJid ??= await webBuyerPeerJid(tx, { viewingId, conversationId });
        if (!peerJid) return null;
        // They may have said STOP in the thread of that number.
        const optedOut = await buyerOptedOut(tx, {
          userId: target.userId,
          orgId: target.orgId,
          buyerJid: peerJid,
          conversationId,
        });
        if (optedOut) return 'refused' as const;

        if (target.orgId !== null) {
          const [membership] = await tx
            .select({ role: orgMembers.role })
            .from(orgMembers)
            .where(
              and(
                eq(orgMembers.orgId, target.orgId),
                eq(orgMembers.userId, target.userId),
                eq(orgMembers.status, 'active'),
              ),
            )
            .limit(1);
          if (!membership || membership.role === 'viewer') return null;
        }

        const priorAttempts = await tx
          .select({ id: messages.id, aiMeta: messages.aiMeta })
          .from(messages)
          .where(deliveryKeyPredicate(conversationId, deliveryKey));
        let lastGeneration = 0;
        let latestState: unknown;
        for (const prior of priorAttempts) {
          const generation = Number(prior.aiMeta?.attemptGeneration ?? 1);
          if (generation >= lastGeneration) {
            lastGeneration = generation;
            latestState = prior.aiMeta?.deliveryState;
          }
        }
        // Only a definite provider failure permits a fresh attempt. Provider
        // in-flight/unknown and accepted states all fail closed against replay.
        if (
          latestState === 'in_flight' ||
          latestState === 'delivery_unknown' ||
          latestState === 'accepted'
        ) {
          return null;
        }
        if (priorAttempts.length > 0 && latestState !== 'failed') return null;

        const attemptGeneration = lastGeneration + 1;
        const attemptKey = `${deliveryKey}:attempt:${attemptGeneration}`;
        // Commit an idempotent in-flight attempt under the entitlement lock
        // BEFORE crossing the provider boundary. `direction=system` plus a null
        // body keeps it out of the sent-message transcript until acceptance.
        const [inserted] = await tx
          .insert(messages)
          .values({
            conversationId,
            direction: 'system',
            senderJid: null,
            bodyText: null,
            waMessageId: attemptKey,
            aiMeta: {
              source: 'viewing_delivery_attempt',
              deliveryState: 'reserved',
              providerStarted: false,
              deliveryKey,
              attemptGeneration,
              notificationText: text,
            },
          })
          .onConflictDoNothing()
          .returning({ id: messages.id });
        return inserted ? { id: inserted.id, peerJid } : null;
      });
      if (!attempt || attempt === 'refused') return attempt ?? undefined;
      let reportUnknown!: () => void;
      const unknownReported = new Promise<'unknown'>((resolve) => {
        reportUnknown = () => resolve('unknown');
      });
      const liveOperation = withViewingBuyerProviderLivenessFence(
        attempt.id,
        async () => {
          if (!(await markViewingProviderStarted(attempt.id))) return;
          await deps.afterBuyerProviderBegan?.();

          let receipt: OutboundTextReceipt | void;
          try {
            receipt = await deps.sendBuyerText(
              attempt.peerJid,
              text,
              conversationId,
            );
          } catch (err) {
            if (err instanceof DeliveryUnknownError) {
              await settleViewingDelivery(
                attempt.id,
                'delivery_unknown',
                null,
                err.reason,
              );
              // Keep the dedicated liveness fence until the non-aborting
              // provider request yields a known outcome. The caller may return
              // after durable quarantine, but recovery cannot mark this failed
              // and permit a duplicate while the original request is alive.
              reportUnknown();
              const outcome = await err.outcome;
              if (outcome.status === 'accepted') {
                const lateReceipt = outcome.receipt as OutboundTextReceipt;
                await settleViewingDelivery(
                  attempt.id,
                  'accepted',
                  lateReceipt.providerMessageId,
                );
              } else if (outcome.status === 'failed') {
                await settleViewingDelivery(
                  attempt.id,
                  'failed',
                  null,
                  'provider_rejected_late',
                );
              }
              return;
            }
            await settleViewingDelivery(
              attempt.id,
              'failed',
              null,
              sendFailureCode(err),
            );
            if (classifySendFailure(err) === 'rejected') {
              return 'refused' as const;
            }
            throw err;
          }

          // Keep provider acceptance separate from its database settlement.
          // The liveness fence stays held through this durable acknowledgement.
          await settleViewingDelivery(
            attempt.id,
            'accepted',
            receipt?.providerMessageId ?? null,
          );
        },
      );
      const completion = liveOperation.then(
        (result) => ({ status: 'complete' as const, result }),
        (error: unknown) => ({ status: 'error' as const, error }),
      );
      const first = await Promise.race([completion, unknownReported]);
      if (first === 'unknown') {
        void liveOperation.catch((lateErr) => {
          console.error('[viewing-delivery] late reconciliation failed', lateErr);
        });
        return;
      }
      if (first.status === 'error') throw first.error;
      return first.result;
    },
  };
}
