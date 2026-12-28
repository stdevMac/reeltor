/**
 * Per-buyer debounce. Rapid bubbles (a buyer typing three stanzas in two
 * seconds) are answered in ONE turn so the AI replies once, not thrice. This is
 * a pure in-memory accumulator: each bubble is already in the transcript before
 * it is pushed here, so losing the process loses at most the reply.
 */
export interface BuyerDebouncer<T> {
  push(buyerJid: string, item: T): void;
  /** The turn still waiting for this buyer, or null. */
  peek(buyerJid: string): readonly T[] | null;
  /**
   * Run every waiting turn now and resolve once all turns have finished. Later
   * pushes run without waiting, so nothing is left behind a timer.
   */
  flush(): Promise<void>;
}

const realSleep = (ms: number): Promise<void> =>
  new Promise<void>((r) => setTimeout(r, ms));

export function createBuyerDebouncer<T>(opts: {
  windowMs: number;
  run: (buyerJid: string, items: T[]) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  /**
   * Turns run detached from the push. A throw is reported here and otherwise
   * swallowed: an unhandled rejection would take down messaging for every agent.
   */
  onError?: (err: unknown) => void;
}): BuyerDebouncer<T> {
  const sleep = opts.sleep ?? realSleep;
  // Replaced on every push, so a superseded timer sees a different object.
  const pending = new Map<string, { items: T[] }>();
  const running = new Set<Promise<void>>();
  let flushing = false;

  function fire(buyerJid: string): void {
    const turn = pending.get(buyerJid);
    if (!turn) return;
    pending.delete(buyerJid);
    const done = (async () => {
      try {
        await opts.run(buyerJid, turn.items);
      } catch (err) {
        opts.onError?.(err);
      }
    })().finally(() => running.delete(done));
    running.add(done);
  }

  return {
    push(buyerJid, item) {
      const turn = { items: [...(pending.get(buyerJid)?.items ?? []), item] };
      pending.set(buyerJid, turn);
      if (flushing) {
        fire(buyerJid);
        return;
      }
      void sleep(opts.windowMs).then(() => {
        if (pending.get(buyerJid) === turn) fire(buyerJid);
      });
    },
    peek(buyerJid) {
      return pending.get(buyerJid)?.items ?? null;
    },
    async flush() {
      flushing = true;
      for (const buyerJid of [...pending.keys()]) fire(buyerJid);
      while (running.size > 0) await Promise.all(running);
    },
  };
}
