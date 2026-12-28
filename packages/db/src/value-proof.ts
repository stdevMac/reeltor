/**
 * Value proof: the numbers that prove the AI worked while the agent was away.
 *
 * ONE module owns them so the dashboard (apps/web) and the weekly WhatsApp
 * digest (apps/worker) can never print different figures for the same week.
 * Everything here is market-agnostic: windows come from the caller, business
 * hours and timezone come from the agent's own profile.
 */
import { isWithinBusinessHours, type BusinessHours } from './business-hours';

/**
 * Published industry benchmark for a first response to an online property
 * enquiry: 917 minutes (Inman, 2025). Displayed as the comparison bar next to
 * the agent's own AI median. Kept as a named constant so the claim is auditable.
 */
export const INDUSTRY_FIRST_RESPONSE_SECONDS = 917 * 60;

export interface FirstResponseSample {
  /** Seconds from the buyer's first inbound to the first reply that went out. */
  seconds: number;
  by: 'ai' | 'human';
}

export interface SpeedToLead {
  aiMedianSeconds: number | null;
  humanMedianSeconds: number | null;
  sampleSize: number;
}

export interface HandledWithoutYou {
  /** Conversations that received at least one buyer message in the window. */
  enquiries: number;
  /** Of those, the ones the assistant answered and nobody waits for the agent. */
  resolvedWithoutAgent: number;
  /** AI replies sent outside the agent's configured hours. */
  answeredOffHours: number;
  viewingsBooked: number;
}

export function medianSeconds(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function summarizeSpeedToLead(samples: FirstResponseSample[]): SpeedToLead {
  return {
    aiMedianSeconds: medianSeconds(
      samples.filter((s) => s.by === 'ai').map((s) => s.seconds),
    ),
    humanMedianSeconds: medianSeconds(
      samples.filter((s) => s.by === 'human').map((s) => s.seconds),
    ),
    sampleSize: samples.length,
  };
}

/** Whole-percent share of enquiries the agent never had to touch. 0 when none. */
export function resolvedWithoutYouPct(s: HandledWithoutYou): number {
  if (s.enquiries <= 0) return 0;
  return Math.round((s.resolvedWithoutAgent / s.enquiries) * 100);
}

/**
 * How many of `timestamps` fall outside the agent's hours. A null tz returns 0:
 * we never guess a timezone, because "answered while you slept" has to be true.
 */
export function countOutsideBusinessHours(
  timestamps: Date[],
  hours: BusinessHours | null,
  tz: string | null,
): number {
  if (!tz || !hours) return 0;
  return timestamps.filter((t) => !isWithinBusinessHours(t, hours, tz)).length;
}

export type DurationUnit = 'seconds' | 'minutes' | 'hours';

/** Display unit for a duration. Sub-minute stays in seconds so "2s" reads big. */
export function durationUnit(seconds: number): { unit: DurationUnit; value: number } {
  if (seconds < 60) return { unit: 'seconds', value: Math.max(0, Math.round(seconds)) };
  if (seconds < 3600) return { unit: 'minutes', value: Math.round(seconds / 60) };
  return { unit: 'hours', value: Math.round(seconds / 3600) };
}

import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { db } from './client';
import {
  aiReplySql,
  messageDeliveredSql,
  messageKindIn,
  messageKindSql,
  type MessageKind,
} from './message-kind';
import { conversations, messages, viewings } from './schema';
import { needsAgentSql } from './waits-for-agent';
import { visibleConversationsPredicate } from './lead-visibility';
import { resolveWorkspaceScope } from './workspace-scope';

/** A request the agent declined or let expire, or one called off, is no booking. */
export const BOOKED_VIEWING = ['confirmed', 'completed'] as const;

/** Hard ceilings so a busy brokerage can never turn this into a slow query. */
export const FIRST_RESPONSE_SAMPLE_LIMIT = 300;
export const OFF_HOURS_SAMPLE_LIMIT = 2000;

/** What can count as the first response, and what shows the agent wrote first. */
const FIRST_OUT = sql`${messageKindIn(
  ['agent_inbox', 'agent_phone', 'first_touch', 'ai', 'holding'],
  'm',
)} AND ${messageDeliveredSql('m')}`;

/**
 * First-response samples for the agent's most recent threads since `since`.
 * One sample per conversation: first inbound to first outbound. Threads the
 * agent started (first outbound precedes the buyer) are dropped, and so are
 * demo / still-anonymous web threads.
 *
 * Correlated subqueries use an explicit `m` alias so column names never collide
 * with the outer `conversations` row (drizzle otherwise emits bare `"id"`).
 */
export async function loadFirstResponseSamples(
  userId: string,
  opts: { since: Date; limit?: number },
): Promise<FirstResponseSample[]> {
  const scope = await resolveWorkspaceScope(userId);
  // NOTE: correlated refs MUST be bare `conversations.id` strings. Drizzle's
  // `${conversations.id}` expands to unqualified `"id"`, which binds to
  // messages.id inside the subquery and always misses.
  const rows = await db
    .select({
      firstIn: sql<Date | null>`(
        SELECT m.created_at FROM messages m
        WHERE m.conversation_id = conversations.id
          AND m.direction = 'in'
        ORDER BY m.created_at ASC LIMIT 1
      )`,
      firstOut: sql<Date | null>`(
        SELECT m.created_at FROM messages m
        WHERE m.conversation_id = conversations.id
          AND ${FIRST_OUT}
        ORDER BY m.created_at ASC LIMIT 1
      )`,
      firstOutKind: sql<MessageKind | null>`(
        SELECT ${messageKindSql('m')}
        FROM messages m
        WHERE m.conversation_id = conversations.id
          AND ${FIRST_OUT}
        ORDER BY m.created_at ASC LIMIT 1
      )`,
    })
    .from(conversations)
    .where(
      and(
        await visibleConversationsPredicate(scope),
        eq(conversations.isDemo, false),
        eq(conversations.pendingContact, false),
        gte(conversations.createdAt, opts.since),
      ),
    )
    .orderBy(desc(conversations.createdAt))
    .limit(opts.limit ?? FIRST_RESPONSE_SAMPLE_LIMIT);

  const samples: FirstResponseSample[] = [];
  for (const r of rows) {
    if (!r.firstIn || !r.firstOut) continue;
    const seconds = (new Date(r.firstOut).getTime() - new Date(r.firstIn).getTime()) / 1000;
    // Agent-initiated, not a response.
    if (seconds <= 0 || r.firstOutKind === 'first_touch') continue;
    const byAi = r.firstOutKind === 'ai' || r.firstOutKind === 'holding';
    samples.push({ seconds, by: byAi ? 'ai' : 'human' });
  }
  return samples;
}

/** The four renewal numbers for one window, in the agent's own timezone. */
export async function loadHandledWithoutYou(
  userId: string,
  opts: {
    since: Date;
    until: Date;
    timezone: string | null;
    businessHours: BusinessHours | null;
  },
): Promise<HandledWithoutYou> {
  const scope = await resolveWorkspaceScope(userId);
  const scoped = await visibleConversationsPredicate(scope);
  // ISO strings bind cleanly inside nested SQL; raw Date objects do not.
  const sinceIso = opts.since.toISOString();
  const untilIso = opts.until.toISOString();

  const threads = await db
    .select({
      humanReplies: sql<number>`(
        SELECT COUNT(*)::int FROM messages m
        WHERE m.conversation_id = conversations.id
          AND ${messageKindIn(['agent_inbox', 'agent_phone'], 'm')}
          AND ${messageDeliveredSql('m')}
          AND m.created_at >= ${sinceIso}::timestamptz
          AND m.created_at < ${untilIso}::timestamptz
      )`,
      answeredByAi: sql<boolean>`EXISTS (
        SELECT 1 FROM messages m
        WHERE m.conversation_id = conversations.id
          AND ${aiReplySql('m')}
          AND m.created_at >= ${sinceIso}::timestamptz
          AND m.created_at < ${untilIso}::timestamptz
      )`,
      waiting: needsAgentSql(),
    })
    .from(conversations)
    .where(
      and(
        scoped,
        eq(conversations.isDemo, false),
        eq(conversations.pendingContact, false),
        sql`EXISTS (
          SELECT 1 FROM messages m
          WHERE m.conversation_id = conversations.id
            AND m.direction = 'in'
            AND m.created_at >= ${sinceIso}::timestamptz
            AND m.created_at < ${untilIso}::timestamptz
        )`,
      ),
    );

  const aiOutbounds = await db
    .select({ createdAt: messages.createdAt })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(
      and(
        scoped,
        eq(conversations.isDemo, false),
        aiReplySql(),
        gte(messages.createdAt, opts.since),
        lt(messages.createdAt, opts.until),
      ),
    )
    .limit(OFF_HOURS_SAMPLE_LIMIT);

  const bookedRows = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(viewings)
    .where(
      and(
        await visibleConversationsPredicate(scope, viewings),
        inArray(viewings.status, BOOKED_VIEWING),
        gte(viewings.createdAt, opts.since),
        lt(viewings.createdAt, opts.until),
      ),
    );

  return {
    enquiries: threads.length,
    resolvedWithoutAgent: threads.filter(
      (t) => Number(t.humanReplies) === 0 && t.answeredByAi && !t.waiting,
    ).length,
    answeredOffHours: countOutsideBusinessHours(
      aiOutbounds.map((m) => new Date(m.createdAt)),
      opts.businessHours,
      opts.timezone,
    ),
    viewingsBooked: bookedRows[0]?.c ?? 0,
  };
}
