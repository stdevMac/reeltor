import type { RedisPublisher } from './notify-events';

/**
 * A plain-text message destined for the agent's OWN personal WhatsApp number
 * (agent_profile.personal_whatsapp_e164). The wa-runner is the SOLE subscriber
 * and WhatsApp sender; worker/web only publish. Shared by the daily briefing
 * (Lane C) and the morning deferred-escalation summary (Lane A).
 */
export interface AgentMessage {
  userId: string;
  text: string;
  /** The buyer thread the message is about, so it can be quoted to answer. */
  conversationId?: string;
}

/** Per-user channel the worker/web publish agent self-sends on. */
export function agentMessageChannel(userId: string): string {
  return `agent:message:${userId}`;
}

/** Wildcard the wa-runner pattern-subscribes to (one subscription, all agents). */
export function agentMessagePattern(): string {
  return 'agent:message:*';
}

/** Runtime guard for a decoded payload before the subscriber acts on it. */
export function isAgentMessage(x: unknown): x is AgentMessage {
  return (
    typeof x === 'object' &&
    x !== null &&
    typeof (x as { userId?: unknown }).userId === 'string' &&
    typeof (x as { text?: unknown }).text === 'string'
  );
}

/**
 * Publish an agent self-send on the per-user channel; returns the ioredis
 * subscriber count. 0 = wa-runner down / mid-reconnect → the message is
 * DROPPED (no durable backlog in Wave 0 — follow-up). Callers MUST act on 0:
 * the daily briefing releases its once-per-local-day `briefing_sends` marker so
 * a later cycle can re-claim (the hour===8 gate only matches once per morning,
 * so "re-sent next cycle" is NOT free); deferred-escalation durability lives in
 * the BullMQ delayed job + retries on `'dropped'`.
 */
export async function publishAgentMessage(
  redis: RedisPublisher,
  userId: string,
  text: string,
  conversationId?: string,
): Promise<number> {
  const msg: AgentMessage = { userId, text, conversationId };
  return redis.publish(agentMessageChannel(userId), JSON.stringify(msg));
}
