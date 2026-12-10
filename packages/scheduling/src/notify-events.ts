export interface RedisPublisher {
  publish(channel: string, message: string): Promise<number>;
}

// i18n: every notification carries the AGENT's `locale` (for agent-facing
// strings like the "new viewing request" ping + locale-formatted dates in
// agent messages) and, for buyer-facing kinds, the buyer's chat locale via
// `buyerLocale`. Both are loose strings normalized by the wa-runner subscriber
// to one of 'en' | 'es-AR' | 'pt-BR' (es-AR is the default Spanish market).
// `buyerLocale` is optional: when the publisher can't source the buyer's real
// chat locale cleanly, it omits it and the subscriber falls back to the agent
// `locale`. Old payloads without these fields decode with both undefined and
// the subscriber defaults them to 'en' (prior behaviour) — forward-compatible.
/**
 * Why a viewing was cancelled. Buyer-facing copy branches on this so we stop
 * telling every buyer the property is gone. Optional so outbox rows written
 * before this shipped still decode; the renderer defaults to
 * 'listing_unavailable' (the previous, always-used wording).
 */
export type ViewingCancelReason = 'agent' | 'buyer' | 'listing_unavailable';

export type ViewingNotification =
  | {
      kind: 'agent_new_request';
      userId: string; viewingId: string; buyerName: string | null;
      startAtIso: string; listingLabel: string | null;
      agentPersonalJid: string | null; inboxUrl: string;
      agentTimezone: string | null;
      locale: string | null;
      /** Stable job_outbox dedupe key, injected by the durable publisher. */
      deliveryKey?: string;
    }
  | {
      kind: 'buyer_decision';
      userId: string; viewingId: string; buyerJid: string | null;
      conversationId: string | null; listingId: string | null;
      decision: 'confirmed' | 'declined' | 'expired' | 'cancelled';
      cancelReason?: ViewingCancelReason;
      /** Buyer manage URL, only set on confirmed decisions after token mint. */
      manageUrl?: string | null;
      startAtIso: string; listingLabel: string | null;
      agentTimezone: string | null;
      locale: string | null; buyerLocale?: string | null;
    }
  | {
      kind: 'buyer_reminder';
      userId: string; viewingId: string; buyerJid: string | null;
      conversationId: string | null; listingId: string | null;
      startAtIso: string; listingLabel: string | null;
      agentTimezone: string | null;
      locale: string | null; buyerLocale?: string | null;
    }
  | {
      /**
       * Agent-facing nudge shortly before a confirmed viewing, delivered to the
       * agent's personal WhatsApp. Rides the SAME reminder job as the buyer
       * reminder (one delayed job, two outbox rows) so there is a single lead
       * time to reason about: scheduling_settings.reminderLeadMin.
       */
      kind: 'agent_reminder';
      userId: string; viewingId: string; buyerName: string | null;
      startAtIso: string; listingLabel: string | null;
      agentPersonalJid: string | null;
      agentTimezone: string | null;
      locale: string | null;
      deliveryKey?: string;
    }
  | {
      /**
       * Post-viewing outcome prompt on the agent's personal WhatsApp. Numbered
       * options; the agent's reply is parsed by parseOutcomeReply and written
       * by recordViewingOutcome.
       */
      kind: 'agent_outcome_prompt';
      userId: string; viewingId: string; buyerName: string | null;
      startAtIso: string; listingLabel: string | null;
      agentPersonalJid: string | null;
      agentTimezone: string | null;
      locale: string | null;
      deliveryKey?: string;
    };

export function viewingNotifyChannel(userId: string): string {
  return `viewing:notify:${userId}`;
}

/** Runtime guard for a decoded backlog row (M6 drain validates JSON before dispatch). */
export function isViewingNotification(x: unknown): x is ViewingNotification {
  if (typeof x !== 'object' || x === null) return false;
  const k = (x as { kind?: unknown }).kind;
  const userId = (x as { userId?: unknown }).userId;
  return (
    (k === 'agent_new_request' ||
      k === 'buyer_decision' ||
      k === 'buyer_reminder' ||
      k === 'agent_reminder' ||
      k === 'agent_outcome_prompt') &&
    typeof userId === 'string'
  );
}

/**
 * Optional list ops a real ioredis client carries; when present, a 0-subscriber
 * publish is preserved in the durable backlog (M6) instead of being lost. Pure
 * publish-only fakes (tests / legacy callers) simply skip the backlog.
 */
export type ViewingNotifyRedis = RedisPublisher &
  Partial<{
    lpush(key: string, value: string): Promise<number>;
    ltrim(key: string, start: number, stop: number): Promise<unknown>;
    expire(key: string, seconds: number): Promise<unknown>;
    lrange(key: string, start: number, stop: number): Promise<string[]>;
  }>;

function hasBacklogOps(
  r: ViewingNotifyRedis,
): r is RedisPublisher & import('./viewing-backlog').RedisViewingListLike {
  return (
    typeof r.lpush === 'function' &&
    typeof r.ltrim === 'function' &&
    typeof r.expire === 'function' &&
    typeof r.lrange === 'function'
  );
}

/**
 * Publish a ViewingNotification on the per-user channel and RETURN the number of
 * subscribers that received it (ioredis' PUBLISH contract). On a 0-subscriber
 * publish (wa-runner down / mid-reconnect) the notification is routed to the
 * durable backlog (M6) so it's delivered when the subscriber (re)attaches — a
 * backlog failure is swallowed and must never break the already-committed
 * viewing mutation that triggered the notification.
 */
export async function publishViewingNotification(
  redis: ViewingNotifyRedis,
  n: ViewingNotification,
): Promise<number> {
  const receivers = await redis.publish(viewingNotifyChannel(n.userId), JSON.stringify(n));
  if (receivers === 0 && hasBacklogOps(redis)) {
    try {
      const { ViewingNotifyBacklog } = await import('./viewing-backlog');
      await new ViewingNotifyBacklog(redis).push(n);
    } catch {
      // best-effort durability — never throw back into the caller
    }
  }
  return receivers;
}
