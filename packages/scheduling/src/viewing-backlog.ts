import { isViewingNotification, type ViewingNotification } from './notify-events';

/**
 * Durable backlog for viewing notifications (M6).
 *
 * web/worker publish a ViewingNotification on `viewing:notify:<userId>`; the
 * wa-runner is the SOLE subscriber. Redis pub/sub is fire-and-forget, so a
 * notification published while the runner is down / mid-reconnect (0 receivers)
 * is LOST — the agent's "new viewing request" ping or the buyer's
 * confirmation/reminder silently never arrives. This mirrors the inbound-message
 * backlog (packages/wa-control WaInboundBacklog + apps/wa-runner
 * InboundBacklogDrainer): on a 0-subscriber publish we persist to a capped,
 * TTL'd per-user Redis list; the runner drains it on (re)subscribe and on a
 * short timer.
 */

/** Structural subset of an ioredis client the backlog needs. */
export interface RedisViewingListLike {
  lpush(key: string, value: string): Promise<number>;
  ltrim(key: string, start: number, stop: number): Promise<unknown>;
  expire(key: string, seconds: number): Promise<unknown>;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
}

/** Keep the newest N notifications per user (a deep outage shouldn't grow unbounded). */
export const VIEWING_BACKLOG_CAP = 100;
/** 7 days — long enough to survive a multi-day outage, short enough that a
 * stale-but-undelivered notice eventually self-expires. Re-armed on every push. */
export const VIEWING_BACKLOG_TTL_S = 7 * 24 * 60 * 60;

export function viewingBacklogKey(userId: string): string {
  return `viewing:backlog:${userId}`;
}

export class ViewingNotifyBacklog {
  constructor(private readonly redis: RedisViewingListLike) {}

  /**
   * Append one notification to the user's backlog. LPUSH prepends (newest at
   * head), LTRIM keeps the newest `cap`, EXPIRE (re)arms the TTL on every write
   * so an actively-filling backlog never expires mid-outage.
   */
  async push(n: ViewingNotification): Promise<void> {
    const key = viewingBacklogKey(n.userId);
    await this.redis.lpush(key, JSON.stringify(n));
    await this.redis.ltrim(key, 0, VIEWING_BACKLOG_CAP - 1);
    await this.redis.expire(key, VIEWING_BACKLOG_TTL_S);
  }

  /**
   * Drain the backlog oldest-first, invoking `handler` for each notification,
   * then remove exactly the entries we delivered. Returns the count delivered.
   *
   * Mirrors WaInboundBacklog.drain: snapshot with LRANGE, dispatch tail (oldest)
   * → head (newest), and remove only the oldest N we actually delivered via
   * LTRIM — so a notification pushed DURING the drain (at the head) survives for
   * the next pass instead of being lost to a blind DEL. If the handler reports a
   * message was NOT delivered (returns false — e.g. the agent's transport is
   * gone) or throws, STOP and leave that message plus every newer one for a
   * later drain (trimming an undelivered message would silently lose it — the
   * exact bug this backlog exists to prevent). A malformed/unrecognised row is
   * counted as delivered (it's otherwise unrecoverable).
   */
  async drain(
    userId: string,
    handler: (n: ViewingNotification) => boolean | void | Promise<boolean | void>,
  ): Promise<number> {
    const key = viewingBacklogKey(userId);
    const raw = await this.redis.lrange(key, 0, -1);
    if (raw.length === 0) return 0;
    let removable = 0;
    for (let i = raw.length - 1; i >= 0; i--) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw[i]!);
      } catch {
        removable++; // unparseable garbage — safe to drop
        continue;
      }
      if (!isViewingNotification(parsed)) {
        removable++; // unrecognised shape — safe to drop
        continue;
      }
      let delivered: boolean | void;
      try {
        delivered = await handler(parsed);
      } catch {
        break; // transient handler error — preserve this and newer messages
      }
      if (delivered === false) break; // not delivered — preserve from here on
      removable++;
    }
    if (removable === 0) return 0;
    // Remove exactly the oldest `removable` entries (the tail), keeping anything
    // newer/undelivered and anything pushed during the drain.
    await this.redis.ltrim(key, 0, -(removable + 1));
    return removable;
  }
}

/** Structural subset of ViewingNotifyBacklog the drainer needs (test-fakeable). */
export interface ViewingBacklogLike {
  drain(
    userId: string,
    handler: (n: ViewingNotification) => boolean | void | Promise<boolean | void>,
  ): Promise<number>;
}

export interface ViewingBacklogDrainerOptions {
  backlog: ViewingBacklogLike;
  /**
   * Deliver one backlogged notification for `userId` exactly as a live pub/sub
   * delivery would (through handleViewingNotification). MUST return `false` when
   * it could not be delivered (e.g. the runner doesn't manage that agent) so the
   * backlog preserves it; return `true`/void when delivered.
   */
  dispatch: (
    userId: string,
    n: ViewingNotification,
  ) => boolean | void | Promise<boolean | void>;
  /** Periodic drain cadence. Short so a missed notification recovers quickly. */
  intervalMs?: number;
  onError?: (err: unknown, ctx: { userId: string }) => void;
}

/**
 * Drains the durable viewing-notification backlog for every user this runner
 * manages, feeding each notification through the same dispatch path as a live
 * delivery. Two triggers: register(userId) (the instant an agent's senders
 * attach — covers messages queued while the runner was restarting) and a short
 * periodic timer (covers a transient 0-subscriber publish while the runner was
 * up). Per-user serialized: a userId already draining is skipped.
 *
 * Structurally identical to InboundBacklogDrainer; kept separate so the
 * scheduling package stays free of wa-runner inbound types.
 */
export class ViewingBacklogDrainer {
  private readonly opts: Required<Omit<ViewingBacklogDrainerOptions, 'onError'>> &
    Pick<ViewingBacklogDrainerOptions, 'onError'>;
  private readonly userIds = new Set<string>();
  private readonly draining = new Set<string>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: ViewingBacklogDrainerOptions) {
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

  /** Stop timer-draining a user (their transport closed). The backlog is left
   * intact — anything queued waits durably (TTL) until register() re-drains. */
  unregister(userId: string): void {
    this.userIds.delete(userId);
  }

  /** Drain one user's backlog now (no-op if a drain for it is already running). */
  async drainNow(userId: string): Promise<number> {
    if (this.draining.has(userId)) return 0;
    this.draining.add(userId);
    try {
      return await this.opts.backlog.drain(userId, (n) =>
        this.opts.dispatch(userId, n),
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
