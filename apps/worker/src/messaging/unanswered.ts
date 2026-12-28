import { messageDelivered, messageKind } from '@reeltor/db/message-kind';
import {
  buyerOwnWords,
  buyerTurnText,
  isMediaPlaceholder,
} from './buyer-turn-text';
import { isCourtesy, type SaidAfter } from './reply-token';

export interface TranscriptRow {
  direction: string;
  waMessageId: string | null;
  bodyText: string | null;
  aiMeta: unknown;
  hasMedia: boolean;
}

/** A buyer message nobody has answered yet. */
export interface OpenMessage {
  providerMessageId: string | null;
  ownWords: string;
  text: string;
  /** An attachment nobody turned into text. */
  unreadable: boolean;
  /** "Ok gracias": there is nothing in it to answer. */
  courtesy: boolean;
  /** The last thing the buyer had read came from a person, not the AI. */
  afterPerson: boolean;
  /** The agent was sent it. */
  forwarded: boolean;
  /** In an alert that waits for business hours. */
  held: boolean;
  /** The agent answered something else after it, without having seen it. */
  passedOver: boolean;
}

export interface OpenThread {
  /** Oldest first. */
  open: OpenMessage[];
  /** The alert that waits for business hours, while its question is open. */
  heldAlert: { alertId: string | null; until: number } | null;
}

/** What the AI, or an alert, still has to deal with. */
export function isOpenQuestion(message: OpenMessage): boolean {
  return !message.courtesy;
}

/**
 * The one place that decides what is still open in a thread.
 *
 * Markers in `aiMeta`, written by the engine:
 *  - `coversThrough`: this reply, alert or draft is about everything up to that
 *    buyer message. Later ones arrived while it was being written.
 *  - `heldUntil`: an alert the agent has not been sent yet, so it settles
 *    nothing. Removed on delivery.
 *  - `forwardedThrough`: the agent was sent everything up to that message, so
 *    an alert still held for it is not needed any more.
 *  - `afterAlert`: the agent's answer from their phone, where they only see what
 *    was forwarded, or an approved draft, which answers no more than its alert.
 *  - none at all on an alert or draft: v1.4 stored it, and it covers everything
 *    before it.
 * Nobody read the thread to send a holding message, viewing notice or first
 * touch, so those settle nothing. A failed delivery is as if it was not there.
 * Any other message to the buyer answers all that came before.
 */
export function readOpenThread(oldestFirst: TranscriptRow[]): OpenThread {
  let open: Array<{ row: TranscriptRow; state: OpenMessage }> = [];
  let heldAlert: OpenThread['heldAlert'] = null;
  /** Everything they were sent since they last wrote. */
  let lastToBuyer: SaidAfter = { person: false, asks: false };
  let buyerSpoke = false;
  const upTo = (id: unknown) =>
    typeof id === 'string'
      ? open.slice(0, open.findIndex(({ row }) => row.waMessageId === id) + 1)
      : open;
  const close = (messages: typeof open) => {
    open = open.filter((message) => !messages.includes(message));
    if (!open.some(({ state }) => state.held)) heldAlert = null;
  };

  for (const row of oldestFirst) {
    const kind = messageKind(row);
    if (kind === 'buyer') {
      buyerSpoke = true;
      open.push({ row, state: describe(row, lastToBuyer) });
      continue;
    }
    const meta = (row.aiMeta ?? {}) as Record<string, unknown>;
    const toBuyer = row.direction === 'out' || row.direction === 'agent_reply_in';
    if (toBuyer && !messageDelivered(row)) continue;

    if ('forwardedThrough' in meta) {
      for (const { state } of upTo(meta.forwardedThrough)) {
        state.forwarded = true;
        state.held = false;
      }
      if (!open.some(({ state }) => state.held)) heldAlert = null;
    } else if (typeof meta.heldUntil === 'number') {
      for (const { state } of upTo(meta.coversThrough)) state.held = true;
      heldAlert = {
        alertId: typeof meta.alertId === 'string' ? meta.alertId : null,
        until: meta.heldUntil,
      };
    } else if (
      'coversThrough' in meta ||
      (kind === 'agent_alert' && (row.aiMeta == null || meta.proposal === true))
    ) {
      close(upTo(meta.coversThrough));
    } else if (kind === 'agent_phone' && meta.afterAlert) {
      close(open.filter(({ state }) => state.forwarded));
      for (const { state } of open) state.passedOver = true;
    } else if (
      !meta.afterAlert &&
      (kind === 'agent_inbox' || kind === 'agent_phone' || kind === 'ai')
    ) {
      close(open);
    }

    if (toBuyer) {
      const before = buyerSpoke ? null : lastToBuyer;
      buyerSpoke = false;
      lastToBuyer = {
        person:
          before?.person ||
          kind === 'agent_inbox' ||
          kind === 'agent_phone' ||
          kind === 'first_touch',
        asks: before?.asks || (row.bodyText ?? '').includes('?'),
      };
    }
  }
  return { open: open.map(({ state }) => state), heldAlert };
}

function describe(
  row: TranscriptRow,
  lastToBuyer: SaidAfter,
): OpenMessage {
  const meta = (row.aiMeta ?? {}) as Record<string, unknown>;
  const ownWords = buyerOwnWords(row);
  const unreadable =
    !meta.transcript &&
    !meta.mediaDescription &&
    (row.hasMedia || isMediaPlaceholder(row.bodyText ?? ''));
  return {
    providerMessageId: row.waMessageId,
    ownWords,
    text: buyerTurnText(row) ?? '',
    unreadable,
    courtesy:
      isCourtesy(ownWords, lastToBuyer) && !unreadable && !meta.mediaDescription,
    afterPerson: lastToBuyer.person,
    forwarded: false,
    held: false,
    passedOver: false,
  };
}
