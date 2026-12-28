/**
 * Escalation SLA re-ping.
 *
 * An escalation is a single fire-and-forget WhatsApp ping. If the agent misses
 * it, the buyer waits forever and nothing in the product notices. This sweep
 * re-pings the agent's PERSONAL WhatsApp for threads still sitting in
 * 'escalated' / 'awaiting_agent' after RE_PING_AFTER_MS, at most
 * ESCALATION_MAX_PINGS times and only in their business hours, so the agent is
 * reminded and never nagged. The count also feeds the daily briefing's "N
 * waiting for your reply" line.
 */
import { passedOnUnansweredSql,
  agentProfile,
  conversations,
  db,
  isWithinBusinessHours,
  parseBusinessHours,
  users,
} from '@reeltor/db';
import { and, asc, eq, isNotNull, lt, lte, or, sql, inArray } from 'drizzle-orm';
import { getMessages, isLocale, type Locale } from '@reeltor/i18n';
import { publishAgentMessage, type RedisPublisher } from '@reeltor/scheduling';
import type { AgentAlert } from './messaging/agent-alerts.js';

/** Silence after this many reminders. 2 = the original ping plus two nudges. */
export const ESCALATION_MAX_PINGS = 2;
/** How stale an unanswered escalation must be before the first reminder. */
export const RE_PING_AFTER_MS = 4 * 60 * 60 * 1000;
/** Never remind about more than this per tick. */
export const RE_PING_BATCH = 100;

export function formatRepingMessage(locale: string | null, buyerLabel: string): string {
  const key: Locale = isLocale(locale) ? locale : 'en';
  return getMessages(key).agentDigest.repingLine.replace('{buyer}', buyerLabel);
}

export interface StaleEscalation {
  conversationId: string;
  userId: string;
  locale: string | null;
  buyerLabel: string;
  pingCount: number;
}

export interface EscalationRepingDeps {
  now(): Date;
  listStaleEscalations(now: Date): Promise<StaleEscalation[]>;
  /** Bump escalation_ping_count + stamp escalation_last_ping_at. */
  recordPing(conversationId: string, at: Date): Promise<boolean>;
  publishAgentMessage(
    userId: string,
    text: string,
    conversationId: string,
  ): Promise<number>;
}

export async function runEscalationReping(
  deps: EscalationRepingDeps,
): Promise<{ pinged: number; skipped: number }> {
  const now = deps.now();
  let pinged = 0;
  let skipped = 0;
  for (const t of await deps.listStaleEscalations(now)) {
    try {
      if (t.pingCount >= ESCALATION_MAX_PINGS) {
        skipped++;
        continue;
      }
      const receivers = await deps.publishAgentMessage(
        t.userId,
        formatRepingMessage(t.locale, t.buyerLabel),
        t.conversationId,
      );
      if (receivers === 0) {
        // Nobody was listening, so this attempt never reached the agent. Do NOT
        // consume one of the bounded pings for a message that did not exist.
        skipped++;
        continue;
      }
      await deps.recordPing(t.conversationId, now);
      pinged++;
    } catch (err) {
      console.error('[escalation-reping] failed for', t.conversationId, err);
    }
  }
  return { pinged, skipped };
}

export function makeDefaultEscalationRepingDeps(
  redis: RedisPublisher,
  /**
   * With every messaging channel off nobody listens on Redis, and the agent is
   * told by email. Throws while messaging is only restarting.
   */
  emailInstead: (alert: AgentAlert) => Promise<void>,
): EscalationRepingDeps {
  return {
    now: () => new Date(),
    listStaleEscalations: async (now) => {
      const cutoff = new Date(now.getTime() - RE_PING_AFTER_MS);
      const rows = await db
        .select({
          conversationId: conversations.id,
          userId: conversations.userId,
          buyerName: conversations.buyerName,
          buyerJid: conversations.buyerJid,
          pingCount: conversations.escalationPingCount,
          locale: users.locale,
          businessHours: agentProfile.businessHours,
          timezone: agentProfile.timezone,
        })
        .from(conversations)
        .innerJoin(users, eq(users.id, conversations.userId))
        .innerJoin(agentProfile, eq(agentProfile.userId, conversations.userId))
        .where(
          and(
            // Only agents who actually gave us a personal number to ping.
            isNotNull(agentProfile.personalWhatsappE164),
            eq(conversations.pendingContact, false),
            eq(conversations.isDemo, false),
            or(
              inArray(conversations.mode, ['escalated', 'awaiting_agent']),
              passedOnUnansweredSql(),
            ),
            isNotNull(conversations.lastEscalatedAt),
            lt(conversations.lastEscalatedAt, cutoff),
            lt(conversations.escalationPingCount, ESCALATION_MAX_PINGS),
            or(
              sql`${conversations.escalationLastPingAt} IS NULL`,
              lte(conversations.escalationLastPingAt, cutoff),
            ),
          ),
        )
        .orderBy(asc(conversations.lastEscalatedAt));
      const awake = rows.filter((r) =>
        isWithinBusinessHours(now, parseBusinessHours(r.businessHours), r.timezone),
      );
      return awake.slice(0, RE_PING_BATCH).map((r) => ({
        conversationId: r.conversationId,
        userId: r.userId,
        locale: r.locale ?? null,
        buyerLabel: r.buyerName?.trim() || r.buyerJid.split('@')[0] || 'lead',
        pingCount: r.pingCount,
      }));
    },
    recordPing: async (conversationId, at) => {
      // Guarded UPDATE: the cap is re-checked in SQL so two overlapping ticks
      // can never push a thread past ESCALATION_MAX_PINGS.
      const rows = await db
        .update(conversations)
        .set({
          escalationPingCount: sql`${conversations.escalationPingCount} + 1`,
          escalationLastPingAt: at,
        })
        .where(
          and(
            eq(conversations.id, conversationId),
            lt(conversations.escalationPingCount, ESCALATION_MAX_PINGS),
          ),
        )
        .returning({ id: conversations.id });
      return rows.length > 0;
    },
    publishAgentMessage: async (userId, text, conversationId) => {
      const heard = await publishAgentMessage(redis, userId, text, conversationId);
      if (heard > 0) return heard;
      await emailInstead({ userId, summary: text, conversationId });
      return 1;
    },
  };
}
