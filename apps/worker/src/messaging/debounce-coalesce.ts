/**
 * AI-2 / WS-11 R2: per-buyer debounce. Rapid WhatsApp bubbles (a buyer typing
 * three stanzas in two seconds) are coalesced into ONE handleBuyer turn so the
 * AI answers once, not thrice. This is a pure in-memory accumulator with NO DB
 * writes — it composes with the per-buyer mutex (the run() callback still wraps
 * the coalesced handleBuyer in the mutex) and with idempotency (the FIRST
 * bubble's providerMessageId is the dedup key for the coalesced row).
 */

import type { InboundMedia } from './transport/index';

export interface Bubble {
  text: string;
  providerMessageId: string | null;
  nonTextKind: string | null;
  /** B5: structured media for a non-text bubble; null for text bubbles. */
  media?: InboundMedia | null;
  /** Provider-supplied transcript for a voice note; last non-null wins. */
  providerTranscript?: string | null;
  /** CTWA ad referral from the first bubble (first ad wins). */
  adReferral?: import('./transport/index').IncomingMessage['adReferral'];
}

/** The coalesced batch handed to run(). */
export interface CoalescedBuyerMessage {
  /** Per-bubble texts joined with newline. */
  text: string;
  /** First bubble's id — the idempotency key for the coalesced DB row. */
  providerMessageId: string | null;
  /** Set when ANY coalesced bubble was non-text (R2). First non-text kind wins. */
  nonTextKind: string | null;
  /**
   * B5: the most recent NON-NULL media across the coalesced bubbles. Unlike
   * `nonTextKind` (first wins), we prefer the LAST non-null media so a trailing
   * text bubble can't erase an earlier audio/image bubble's media, while a later
   * media bubble (the freshest the buyer sent) takes precedence.
   */
  media: InboundMedia | null;
  /** Last non-null provider transcript across the coalesced bubbles. */
  providerTranscript: string | null;
  /** First non-null ad referral across the coalesced bubbles. */
  adReferral: import('./transport/index').IncomingMessage['adReferral'];
}

export interface BuyerDebouncer {
  push(
    buyerJid: string,
    bubble: Bubble,
    run: (coalesced: CoalescedBuyerMessage) => Promise<void>,
  ): void;
  dispose(): void;
}

interface Pending {
  bubbles: Bubble[];
  /** Generation counter so a stale timer that was superseded does not fire. */
  generation: number;
}

const realSleep = (ms: number): Promise<void> =>
  new Promise<void>((r) => setTimeout(r, ms));

export function createBuyerDebouncer(opts: {
  windowMs: number;
  sleep?: (ms: number) => Promise<void>;
  /**
   * WA-d (M7): the coalesced turn runs inside a detached IIFE. Without a sink,
   * a throw from `run()` (e.g. a DB blip inside handleBuyer's leading storage
   * calls) becomes an unhandledRejection that — when no Sentry DSN has
   * registered a process handler — terminates the whole wa-runner, taking down
   * WhatsApp for EVERY managed agent. The engine passes its `onSideEffectError`
   * here so a failed turn is surfaced for observability instead of crashing the
   * process. When omitted, the IIFE still swallows the rejection (never
   * propagates) so a missing handler can never crash the runner.
   */
  onError?: (err: unknown) => void;
}): BuyerDebouncer {
  const sleep = opts.sleep ?? realSleep;
  const pending = new Map<string, Pending>();
  let disposed = false;

  function coalesce(bubbles: Bubble[]): CoalescedBuyerMessage {
    const firstNonText = bubbles.find((b) => b.nonTextKind !== null);
    // B5: carry the LAST non-null media so a trailing text bubble doesn't erase
    // an audio/image bubble's media, while the freshest media the buyer sent
    // wins. (Mirrors nonTextKind's presence but with last-non-null precedence.)
    let media: InboundMedia | null = null;
    let providerTranscript: string | null = null;
    for (const b of bubbles) {
      if (b.media != null) media = b.media;
      if (b.providerTranscript != null && b.providerTranscript.trim() !== '') {
        providerTranscript = b.providerTranscript;
      }
    }
    const firstReferral = bubbles.find((b) => b.adReferral != null)?.adReferral ?? null;
    return {
      text: bubbles.map((b) => b.text).join('\n'),
      // First bubble's id is the idempotency key; later ids are intentionally
      // dropped — they share the single coalesced DB row.
      providerMessageId: bubbles[0]?.providerMessageId ?? null,
      nonTextKind: firstNonText?.nonTextKind ?? null,
      media,
      providerTranscript,
      adReferral: firstReferral,
    };
  }

  return {
    push(buyerJid, bubble, run) {
      if (disposed) return;
      const existing = pending.get(buyerJid);
      const generation = (existing?.generation ?? 0) + 1;
      const bubbles = existing ? [...existing.bubbles, bubble] : [bubble];
      pending.set(buyerJid, { bubbles, generation });

      void (async () => {
        await sleep(opts.windowMs);
        const current = pending.get(buyerJid);
        // A newer push superseded this timer, or dispose() ran — bail.
        if (disposed || !current || current.generation !== generation) return;
        pending.delete(buyerJid);
        // WA-d (M7): the coalesced turn is the hot inbound path. A throw here
        // (any storage/LLM failure inside handleBuyer) must NEVER escape the
        // detached IIFE as an unhandledRejection — route it to onError for
        // observability and otherwise swallow it so the runner can't crash.
        try {
          await run(coalesce(current.bubbles));
        } catch (err) {
          opts.onError?.(err);
        }
      })();
    },
    dispose() {
      disposed = true;
      pending.clear();
    },
  };
}
