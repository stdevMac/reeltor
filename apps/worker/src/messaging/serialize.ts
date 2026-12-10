/**
 * Per-key async serialization (AI-3 / TK-4).
 *
 * Each inbound WhatsApp message arrives on its own `messages.upsert` event and
 * the Baileys adapter dispatches them fire-and-forget (`void handle(...)`), so
 * two messages from the SAME buyer can run `handleBuyer` concurrently. That
 * races the mode read (a takeover landing between the two reads is missed) and
 * can double-reply. This mutex chains work per key so messages for one buyer are
 * processed strictly in order, while different buyers still run in parallel.
 */
export interface KeyedMutex {
  run<T>(key: string, fn: () => Promise<T>): Promise<T>;
}

export function createKeyedMutex(): KeyedMutex {
  // Per key, the promise that resolves when the currently-queued work is done.
  const tails = new Map<string, Promise<unknown>>();

  return {
    run<T>(key: string, fn: () => Promise<T>): Promise<T> {
      const prev = tails.get(key) ?? Promise.resolve();
      // Run fn after prev settles, regardless of whether prev resolved or threw
      // (one buyer's failure must not wedge the next message for that buyer).
      const result = prev.then(fn, fn);
      // The tail must never reject, or a rejection would propagate to the next
      // chained call's `prev`. Swallow it for chaining only — callers still see
      // the real result/rejection via `result`.
      const tail = result.then(
        () => undefined,
        () => undefined,
      );
      tails.set(key, tail);
      // Drop the entry once this is the last queued work, so the map doesn't
      // grow without bound across many buyers.
      void tail.finally(() => {
        if (tails.get(key) === tail) tails.delete(key);
      });
      return result;
    },
  };
}
