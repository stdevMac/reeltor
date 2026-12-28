/**
 * Wires the first-touch outbound bus into the runner.
 *
 * Per agent, we:
 *   - subscribe to wa:outbound:<userId> so the web app can ask us to send
 *     an agent-initiated message to a buyer who is already in the agent's
 *     lead bank (PRODUCT.md: outbound only to existing lead-bank buyers,
 *     never cold).
 *   - apply the SAME human-cadence jitter the AI replies use, then call
 *     transport.sendText.
 *   - record the outbound message via the MessageRecorder so it appears
 *     in /app/inbox and the AI history loader sees it next time the
 *     buyer responds.
 *
 * If the transport isn't currently paired (getOwnJid() returns null), the
 * outbound is dropped with an error log — the web side is supposed to
 * gate the action behind "WhatsApp connected", but this is a belt-and-
 * suspenders check.
 */
import type {
  OutboundCommand,
  WaOutboundSubscriber,
} from '@reeltor/messaging';
import type { WhatsappTransport } from './transport/index';
import type {
  FirstTouchMessageRecorder,
  MessageRecorder,
} from './message-recorder';
import type { FirstTouchReservation } from './first-touch-billing';
import { DeliveryUnknownError, sendFailureCode } from '@reeltor/messaging';
import type { OutboundTextReceipt } from './transport/index';
import type { ManualOutboundResult } from './manual-outbound-delivery';
import {
  applyJitter,
  HUMAN_CADENCE_JITTER,
  type JitterConfig,
} from './engine-jitter';
import { flattenTemplateBodyParam } from './escalation-template';
import { isOutsideWindowError } from './outside-window';

export interface WaOutboundBridgeOptions {
  userId: string;
  subscriber: WaOutboundSubscriber;
  /**
   * Returns the transport of the number the thread runs on if it is currently
   * paired and connected; null otherwise. This is resolved lazily on every command so we always
   * see the latest pairing state.
   */
  getTransport: (thread: {
    conversationId: string;
    buyerJid: string;
  }) => WhatsappTransport | null | Promise<WhatsappTransport | null>;
  /**
   * Re-check full WhatsApp entitlement after jitter and immediately before a
   * queued command reaches the transport. Soft-cancel can race a command that
   * was already published to Redis; spend-down never permits message sends.
   */
  hasServiceAccess?: (scope: {
    userId: string;
    orgId: string | null;
  }) => Promise<boolean>;
  manualDelivery?: (input: {
    target: {
      userId: string;
      orgId: string | null;
      conversationId: string;
      buyerJid: string;
    };
    messageId: string;
    send: () => Promise<OutboundTextReceipt>;
  }) => Promise<ManualOutboundResult>;
  /** Records the outbound to `messages` + bumps `conversations.lastMessageAt`. */
  messages: MessageRecorder & FirstTouchMessageRecorder;
  /**
   * Jitter applied before sending. Defaults to HUMAN_CADENCE_JITTER
   * (1–3s). Tests can pass a deterministic random/sleep here.
   */
  jitter?: JitterConfig;
  /**
   * BILL-1: authoritative debit-before-send for first_touch ONLY. `reserve`
   * serializes durable target entitlement with cancellation and returns the
   * durable ownership token. `succeed` terminalizes a delivered attempt;
   * `fail` terminalizes and refunds that exact immutable attempt when the
   * transport never delivers. Manual agent_reply commands remain free.
   */
  billing?: {
    reserve: (
      logicalRef: string,
      target: {
        conversationId: string;
        buyerJid: string;
        userId: string;
        orgId: string | null;
      },
    ) => Promise<FirstTouchReservation | null>;
    begin: (
      reservation: FirstTouchReservation,
      attempt: {
        conversationId: string;
        buyerJid: string;
        bodyText: string;
      },
    ) => Promise<void>;
    providerStarted?: (reservation: FirstTouchReservation) => Promise<void>;
    succeed: (
      reservation: FirstTouchReservation,
      receipt: OutboundTextReceipt,
    ) => Promise<void>;
    unknown?: (
      reservation: FirstTouchReservation,
      errorCode: string,
    ) => Promise<void>;
    fail: (reservation: FirstTouchReservation) => Promise<void>;
  };
  /**
   * Marks an already-inserted outbound row as not-delivered. Called only for
   * agent_reply commands carrying a messageId, when the transport isn't paired
   * or the send throws — so a manual reply that never reached the buyer shows as
   * failed in the inbox instead of looking sent. Omit to skip marking.
   * Optional `errorCode` (e.g. `outside_window`) is forwarded for inbox UX.
   */
  markFailed?: (messageId: string, errorCode?: string) => Promise<void>;
  /**
   * Optional approved Meta template for buyer re-engage after free-form 131047.
   * When unset, OutsideWindow stays failed and the inbox shows needs-template.
   */
  reengageTemplate?: { name: string; language: string } | null;
  logger?: {
    info: (...a: unknown[]) => void;
    error: (...a: unknown[]) => void;
    warn: (...a: unknown[]) => void;
  };
}

export type DurableWaOutboundHandlerOptions = Omit<
  WaOutboundBridgeOptions,
  'subscriber'
>;

function outboundFailureCode(err: unknown): string {
  return isOutsideWindowError(err) ? 'outside_window' : sendFailureCode(err);
}

async function tryReengageTemplate(input: {
  transport: WhatsappTransport;
  buyerJid: string;
  text: string;
  template: { name: string; language: string };
}): Promise<boolean> {
  if (!input.transport.sendTemplate) return false;
  await input.transport.sendTemplate(input.buyerJid, {
    name: input.template.name,
    language: input.template.language,
    bodyParameters: [flattenTemplateBodyParam(input.text)],
  });
  return true;
}

// Surface a failed agent_reply on its pre-inserted row. Best-effort: a marking
// failure is logged, never thrown (the send already failed; we don't want to
// crash the outbound handler on top of it).
async function markReplyFailed(
  cmd: OutboundCommand,
  opts: DurableWaOutboundHandlerOptions,
  errorCode?: string,
): Promise<void> {
  if (cmd.kind !== 'agent_reply' || !cmd.messageId || !opts.markFailed) return;
  try {
    await opts.markFailed(cmd.messageId, errorCode);
  } catch (err) {
    opts.logger?.error?.(
      { err, userId: opts.userId, messageId: cmd.messageId },
      'outbound: failed to mark reply not-delivered',
    );
  }
}

async function recordFirstTouchFailed(
  cmd: OutboundCommand,
  opts: DurableWaOutboundHandlerOptions,
  errorCode: string,
  deliveryKey: string | null,
): Promise<void> {
  if (cmd.kind !== 'first_touch') return;
  try {
    await opts.messages.recordOutboundInConversation(
      cmd.conversationId,
      cmd.buyerJid,
      cmd.text,
      'out',
      {
        source: 'ai_assist',
        firstTouch: true,
        delivery: 'failed',
        deliveryState: 'failed',
        errorCode,
      },
      deliveryKey,
    );
  } catch (err) {
    opts.logger?.error?.(
      { err, userId: opts.userId, buyerJid: cmd.buyerJid },
      'outbound: failed to record first-touch failure row',
    );
  }
}

export async function attachWaOutboundBridge(
  opts: WaOutboundBridgeOptions,
): Promise<void> {
  const jitter = opts.jitter ?? HUMAN_CADENCE_JITTER;

  await opts.subscriber.onOutbound(opts.userId, async (cmd) => {
    await handleOutbound(cmd, opts, jitter, false);
  });
}

/**
 * Build the BullMQ receiver. A thrown error is a negative acknowledgement:
 * BullMQ retains/retries the job. The handler only resolves after a durable
 * manual/first-touch claim or a terminal no-send decision.
 */
export function createDurableWaOutboundHandler(
  opts: DurableWaOutboundHandlerOptions,
): (cmd: OutboundCommand) => Promise<void> {
  const jitter = opts.jitter ?? HUMAN_CADENCE_JITTER;
  return (cmd) => handleOutbound(cmd, opts, jitter, true);
}

/** Null when a non-durable command was dropped; a queued one throws to retry. */
async function connectedTransport(
  cmd: OutboundCommand,
  opts: DurableWaOutboundHandlerOptions,
  durableHandoff: boolean,
): Promise<WhatsappTransport | null> {
  const transport = await opts.getTransport(cmd);
  // Belt-and-suspenders: if the transport reports no own JID, it's not
  // actually paired yet — don't pretend to send.
  if (transport?.getOwnJid()) return transport;
  const reason = transport
    ? 'transport has no own JID (not paired)'
    : 'transport not connected';
  opts.logger?.warn?.(
    { userId: opts.userId, buyerJid: cmd.buyerJid },
    `outbound dropped: ${reason}`,
  );
  if (durableHandoff) throw new Error(`outbound ${reason}`);
  await markReplyFailed(cmd, opts);
  return null;
}

async function handleOutbound(
  cmd: OutboundCommand,
  opts: DurableWaOutboundHandlerOptions,
  jitter: JitterConfig,
  durableHandoff: boolean,
): Promise<void> {
  let reservation: FirstTouchReservation | null = null;
  let delivered = false;
  if (!(await connectedTransport(cmd, opts, durableHandoff))) return;
  await applyJitter(jitter);
  // Read again: a settings change can replace the transport during the wait.
  // Nothing is claimed yet, so a missing one just means the queue tries later.
  const transport = await connectedTransport(cmd, opts, durableHandoff);
  if (!transport) return;
  try {
    // Validate the immutable queued target AFTER jitter. A Team reassignment is
    // reflected in billing attribution, while an active-workspace switch can
    // never redirect persistence. Missing/JID-mismatched rows fail closed.
    const target = await opts.messages.loadOutboundConversation(
      cmd.conversationId,
      cmd.buyerJid,
    );
    if (!target) {
      opts.logger?.warn?.(
        {
          userId: opts.userId,
          conversationId: cmd.conversationId,
          buyerJid: cmd.buyerJid,
        },
        'outbound dropped: conversation no longer matches command',
      );
      await markReplyFailed(cmd, opts);
      return;
    }
    const targetScope = { userId: target.userId, orgId: target.orgId };
    if (cmd.kind === 'agent_reply' && cmd.messageId && opts.manualDelivery) {
      const manual = await opts.manualDelivery({
        target: {
          ...targetScope,
          conversationId: cmd.conversationId,
          buyerJid: cmd.buyerJid,
        },
        messageId: cmd.messageId,
        send: async () => {
          if (cmd.media) {
            if (cmd.media.kind === 'image') {
              if (transport.sendImageTracked) {
                return transport.sendImageTracked(
                  cmd.buyerJid,
                  cmd.media.url,
                  cmd.text || undefined,
                );
              }
              if (!transport.sendImage) {
                throw new Error('transport lacks sendImage');
              }
              await transport.sendImage(
                cmd.buyerJid,
                cmd.media.url,
                cmd.text || undefined,
              );
            } else {
              if (transport.sendAudioTracked) {
                return transport.sendAudioTracked(
                  cmd.buyerJid,
                  cmd.media.url,
                );
              }
              if (!transport.sendAudio) {
                throw new Error('transport lacks sendAudio');
              }
              await transport.sendAudio(cmd.buyerJid, cmd.media.url);
            }
            return { providerMessageId: null };
          }
          if (transport.sendTextTracked) {
            return transport.sendTextTracked(cmd.buyerJid, cmd.text);
          }
          await transport.sendText(cmd.buyerJid, cmd.text);
          return { providerMessageId: null };
        },
      });
      if (manual.status === 'legacy') {
        // Commands published before durable manual intents existed still get a
        // fresh Viewer/service-access recheck below immediately before send.
      } else {
        if (
          manual.status === 'failed' &&
          manual.errorCode === 'outside_window' &&
          opts.reengageTemplate &&
          transport.sendTemplate
        ) {
          try {
            await tryReengageTemplate({
              transport,
              buyerJid: cmd.buyerJid,
              text: cmd.text,
              template: opts.reengageTemplate,
            });
            if (
              cmd.messageId &&
              opts.messages.markOutboundRecoveredViaTemplate
            ) {
              await opts.messages.markOutboundRecoveredViaTemplate(
                cmd.messageId,
              );
            }
            opts.logger?.info?.(
              {
                userId: opts.userId,
                buyerJid: cmd.buyerJid,
                deliveryState: 'accepted',
                via: 'reengage_template',
              },
              'outbound: reengage template delivered after outside_window',
            );
            return;
          } catch (tplErr) {
            opts.logger?.warn?.(
              { err: tplErr, userId: opts.userId, buyerJid: cmd.buyerJid },
              'outbound: reengage template failed after outside_window',
            );
          }
        }
        opts.logger?.info?.(
          {
            userId: opts.userId,
            buyerJid: cmd.buyerJid,
            deliveryState: manual.status,
          },
          'outbound: manual delivery settled',
        );
        return;
      }
    }
    if (cmd.kind === 'first_touch' && opts.billing) {
      // The spend transaction is the linearization point. It re-checks the
      // durable Team/Personal target under the same entitlement lock used by
      // cancellation, so cancel-wins means no reservation/no send and
      // reserve-wins means any delivered message is already billed.
      // One greeting per buyer and listing, matching the outbox key.
      const logicalRef = `wa-first-touch:${cmd.conversationId}:${cmd.listingId}`;
      const reserved = await opts.billing.reserve(logicalRef, {
        conversationId: cmd.conversationId,
        buyerJid: cmd.buyerJid,
        ...targetScope,
      });
      if (!reserved) {
        opts.logger?.warn?.(
          { userId: opts.userId, buyerJid: cmd.buyerJid },
          'outbound dropped: first-touch reservation denied',
        );
        return;
      }
      reservation = reserved;
      await opts.billing.begin(reservation, {
        conversationId: cmd.conversationId,
        buyerJid: cmd.buyerJid,
        bodyText: cmd.text,
      });
    } else if (
      opts.hasServiceAccess &&
      !(await opts.hasServiceAccess(targetScope))
    ) {
      opts.logger?.warn?.(
        { userId: opts.userId, buyerJid: cmd.buyerJid },
        'outbound dropped: subscription inactive after jitter',
      );
      await markReplyFailed(cmd, opts);
      return;
    }
    // Media-bearing commands send the asset (image with text as caption, or a
    // voice note); plain commands send text. Media only arrives via agent_reply
    // from the web route, which already inserted the row — so recording below is
    // skipped for it exactly as for any agent_reply.
    // Fail loudly if the transport doesn't implement the required media method so
    // the error lands in the catch below instead of silently no-oping.
    if (reservation) await opts.billing?.providerStarted?.(reservation);
    if (cmd.media) {
      if (cmd.media.kind === 'image') {
        if (!transport.sendImage) throw new Error('transport lacks sendImage');
        await transport.sendImage(
          cmd.buyerJid,
          cmd.media.url,
          cmd.text || undefined,
        );
      } else {
        if (!transport.sendAudio) throw new Error('transport lacks sendAudio');
        await transport.sendAudio(cmd.buyerJid, cmd.media.url);
      }
    } else if (reservation && transport.sendTextTracked) {
      const receipt = await transport.sendTextTracked(cmd.buyerJid, cmd.text);
      delivered = true;
      if (opts.billing) {
        try {
          await opts.billing.succeed(reservation, receipt);
        } catch (settleErr) {
          // Delivery is already confirmed, so never turn a settlement write
          // failure into an immediate refund of a message the buyer received.
          opts.logger?.error?.(
            {
              err: settleErr,
              userId: opts.userId,
              buyerJid: cmd.buyerJid,
              operationKey: reservation.operationKey,
              providerMessageId: receipt.providerMessageId,
            },
            'outbound: first-touch delivery settlement failed',
          );
        }
      }
    } else {
      await transport.sendText(cmd.buyerJid, cmd.text);
    }
    if (!delivered) delivered = true;
    if (reservation && opts.billing && !transport.sendTextTracked) {
      try {
        await opts.billing.succeed(reservation, { providerMessageId: null });
      } catch (settleErr) {
        // Delivery is already confirmed, so never turn a settlement write
        // failure into an immediate refund of a message the buyer received.
        opts.logger?.error?.(
          {
            err: settleErr,
            userId: opts.userId,
            buyerJid: cmd.buyerJid,
            operationKey: reservation.operationKey,
          },
          'outbound: first-touch delivery settlement failed',
        );
      }
    }
    // IS-3: an agent_reply is already inserted into `messages` by the web
    // /api/whatsapp/send route, so recording it here would duplicate the row.
    // first_touch has no web-side insert, so the bridge remains its sole
    // recorder — and the sole place a first_touch credit is metered (BILL-1).
    if (cmd.kind !== 'agent_reply') {
      await opts.messages.recordOutboundInConversation(
        cmd.conversationId,
        cmd.buyerJid,
        cmd.text,
        'out',
        { source: 'ai_assist', firstTouch: true, deliveryState: 'accepted' },
        reservation?.operationKey ?? null,
      );
    }
    opts.logger?.info?.(
      { userId: opts.userId, buyerJid: cmd.buyerJid, listingId: cmd.listingId },
      'outbound: first-touch delivered',
    );
  } catch (err) {
    opts.logger?.error?.(
      { err, userId: opts.userId, buyerJid: cmd.buyerJid },
      'outbound: sendText failed',
    );
    const failureCode = outboundFailureCode(err);
    if (
      failureCode === 'outside_window' &&
      opts.reengageTemplate &&
      transport &&
      transport.sendTemplate &&
      !delivered
    ) {
      try {
        await tryReengageTemplate({
          transport,
          buyerJid: cmd.buyerJid,
          text: cmd.text,
          template: opts.reengageTemplate,
        });
        if (reservation && opts.billing) {
          try {
            await opts.billing.succeed(reservation, {
              providerMessageId: null,
            });
          } catch (settleErr) {
            opts.logger?.error?.(
              {
                err: settleErr,
                userId: opts.userId,
                buyerJid: cmd.buyerJid,
                operationKey: reservation.operationKey,
              },
              'outbound: first-touch reengage template settlement failed',
            );
          }
        }
        if (cmd.kind !== 'agent_reply') {
          await opts.messages.recordOutboundInConversation(
            cmd.conversationId,
            cmd.buyerJid,
            cmd.text,
            'out',
            {
              source: 'ai_assist',
              firstTouch: true,
              deliveryState: 'accepted',
              via: 'reengage_template',
            },
            reservation?.operationKey ?? null,
          );
        } else if (cmd.messageId) {
          if (opts.messages.markOutboundRecoveredViaTemplate) {
            await opts.messages.markOutboundRecoveredViaTemplate(cmd.messageId);
          }
        }
        opts.logger?.info?.(
          {
            userId: opts.userId,
            buyerJid: cmd.buyerJid,
            via: 'reengage_template',
          },
          'outbound: reengage template delivered after outside_window',
        );
        return;
      } catch (tplErr) {
        opts.logger?.warn?.(
          { err: tplErr, userId: opts.userId, buyerJid: cmd.buyerJid },
          'outbound: reengage template failed after outside_window',
        );
      }
    }
    if (
      reservation &&
      !delivered &&
      opts.billing &&
      err instanceof DeliveryUnknownError
    ) {
      try {
        await opts.billing.unknown?.(reservation, err.reason);
      } catch (unknownErr) {
        // begin() already persisted in_flight, which is itself quarantined from
        // stale refund/replay. A failed refinement to delivery_unknown is safe.
        opts.logger?.error?.(
          {
            err: unknownErr,
            userId: opts.userId,
            buyerJid: cmd.buyerJid,
            operationKey: reservation.operationKey,
          },
          'outbound: first-touch unknown-state settlement deferred',
        );
      }
      const lateReservation = reservation;
      const lateBilling = opts.billing;
      void err.outcome
        .then(async (outcome) => {
          if (outcome.status === 'accepted') {
            try {
              await lateBilling.succeed(
                lateReservation,
                outcome.receipt as OutboundTextReceipt,
              );
            } catch (settleErr) {
              opts.logger?.error?.(
                {
                  err: settleErr,
                  userId: opts.userId,
                  buyerJid: cmd.buyerJid,
                  operationKey: lateReservation.operationKey,
                  providerMessageId: outcome.receipt.providerMessageId,
                },
                'outbound: late first-touch success settlement deferred',
              );
            }
            await opts.messages.recordOutboundInConversation(
              cmd.conversationId,
              cmd.buyerJid,
              cmd.text,
              'out',
              { source: 'ai_assist', firstTouch: true, deliveryState: 'accepted' },
              lateReservation.operationKey,
            );
          } else if (outcome.status === 'failed') {
            await lateBilling.fail(lateReservation);
            await recordFirstTouchFailed(
              cmd,
              opts,
              outboundFailureCode(outcome.error),
              lateReservation.operationKey,
            );
          }
        })
        .catch((lateErr) => {
          opts.logger?.error?.(
            {
              err: lateErr,
              userId: opts.userId,
              buyerJid: cmd.buyerJid,
              operationKey: lateReservation.operationKey,
            },
            'outbound: first-touch late provider reconciliation failed',
          );
        });
    } else if (reservation && !delivered && opts.billing) {
      try {
        await opts.billing.fail(reservation);
      } catch (refundErr) {
        opts.logger?.error?.(
          {
            err: refundErr,
            userId: opts.userId,
            buyerJid: cmd.buyerJid,
            operationKey: reservation.operationKey,
          },
          'outbound: first-touch durable failure settlement deferred',
        );
      }
      await recordFirstTouchFailed(
        cmd,
        opts,
        failureCode,
        reservation.operationKey,
      );
    } else if (cmd.kind === 'first_touch' && !delivered) {
      await recordFirstTouchFailed(cmd, opts, failureCode, null);
    }
    await markReplyFailed(cmd, opts, failureCode);
    // No first-touch reservation means no durable domain claim exists yet.
    // Propagate so BullMQ retries instead of acknowledging a pre-claim crash.
    if (durableHandoff && reservation === null) throw err;
  }
}
