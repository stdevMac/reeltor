import type { InboundWireMessage } from '@reeltor/messaging';

/** Structural subset of WaInboundBacklog the drainer needs (test-fakeable). */
export interface BacklogLike {
  drain(
    userId: string,
    handler: (
      message: InboundWireMessage,
    ) => boolean | void | Promise<boolean | void>,
  ): Promise<number>;
}

export interface InboundBacklogDrainerOptions {
  backlog: BacklogLike;
  /**
   * Dispatch a backlogged inbound for `userId` exactly as a live pub/sub
   * delivery would — i.e. through the same handler the WaInboundSubscriber
   * invokes — so recordInbound's providerMessageId idempotency collapses any
   * pub/sub-plus-backlog double delivery to a single stored row.
   *
   * MUST return `false` when the message could not actually be delivered (e.g.
   * the agent's transport is gone) so the backlog preserves it instead of
   * trimming it; return `true` (or void) when delivered.
   */
  dispatch: (
    userId: string,
    message: InboundWireMessage,
  ) => boolean | void | Promise<boolean | void>;
  /** Periodic drain cadence. Short so a missed/late message recovers quickly. */
  intervalMs?: number;
  /** Error sink (already wired to the runner's pino logger in main.ts). */
  onError?: (err: unknown, ctx: { userId: string }) => void;
}

/**
 * Drains the durable inbound backlog (filled by apps/web's Kapso webhook when a
 * live pub/sub publish reached zero subscribers) for every user this runner
 * manages, and feeds each message through the same dispatch path as a live
 * delivery. Two triggers:
 *   1. drainNow(userId) — called the instant a user subscribes (covers the
 *      common case: messages that arrived while the runner was restarting/
 *      deploying or in the connect→subscribe race).
 *   2. a short periodic timer — covers a publish that reached 0 subscribers
 *      transiently while the runner was up (e.g. mid-reconnect) and anything
 *      that slipped past drainNow.
 *
 * The drain is per-user and serialized: a userId already being drained is
 * skipped (the in-flight pass already covers its current contents, and the next
 * tick re-checks), so overlapping timer ticks can't double-process.
 */
export class InboundBacklogDrainer {
  private readonly opts: Required<Omit<InboundBacklogDrainerOptions, 'onError'>> &
    Pick<InboundBacklogDrainerOptions, 'onError'>;
  private readonly userIds = new Set<string>();
  private readonly draining = new Set<string>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: InboundBacklogDrainerOptions) {
    this.opts = {
      backlog: options.backlog,
      dispatch: options.dispatch,
      intervalMs: options.intervalMs ?? 10_000,
      onError: options.onError,
    };
  }

  /** Register a user and immediately drain anything queued for it. */
  async register(userId: string): Promise<void> {
    this.userIds.add(userId);
    await this.drainNow(userId);
  }

  /**
   * Stop timer-draining a user (call when their transport closes). The backlog
   * itself is left intact — anything queued waits durably (7d TTL) until the
   * user reconnects and register() re-drains it. Without this the periodic
   * timer would keep draining a user whose transport is gone; the drain now
   * preserves undelivered messages, but unregistering also avoids the wasted
   * work and keeps the timer scoped to live transports.
   */
  unregister(userId: string): void {
    this.userIds.delete(userId);
  }

  /** Drain one user's backlog now (no-op if a drain for it is already running). */
  async drainNow(userId: string): Promise<number> {
    if (this.draining.has(userId)) return 0;
    this.draining.add(userId);
    try {
      return await this.opts.backlog.drain(userId, (m) =>
        this.opts.dispatch(userId, m),
      );
    } catch (err) {
      this.opts.onError?.(err, { userId });
      return 0;
    } finally {
      this.draining.delete(userId);
    }
  }

  /** Start the periodic drain over all registered users. Idempotent. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.opts.intervalMs);
    // Don't keep the process alive solely for this timer.
    this.timer.unref?.();
  }

  /** Drain every registered user once (one timer tick). Exposed for tests. */
  async tick(): Promise<void> {
    // Snapshot: register()/unregister() can mutate userIds from a connection
    // event mid-drain (we await drainNow per user). Iterating the live Set would
    // let a concurrent delete skip an as-yet-unvisited user.
    for (const userId of Array.from(this.userIds)) {
      await this.drainNow(userId);
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
