/**
 * Agent-facing reporting: the four numbers an agent wants at renewal.
 *
 * Deliberately built ON TOP of packages/db/src/value-proof.ts rather than beside
 * it: response time reuses `loadFirstResponseSamples` + `summarizeSpeedToLead`
 * verbatim, so the dashboard hero card, the Monday WhatsApp digest, and this
 * report can never quote three different medians for the same week.
 *
 * Market-agnostic by construction: "source" is whatever `conversations.channel`
 * says, except leads from the public booking form: their thread is keyed to a
 * phone number (channel 'whatsapp') although they came from the web. A future channel (a portal webhook, a CTWA ad click) shows up as its own
 * row with no code change here and no market privileged over another.
 */
import { and, count, desc, eq, gte, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { db } from './client';
import { conversations, leads, viewings } from './schema';
import { visibleConversationsPredicate, visibleLeadsPredicate } from './lead-visibility';
import { resolveWorkspaceScope } from './workspace-scope';
import {
  BOOKED_VIEWING,
  loadFirstResponseSamples,
  summarizeSpeedToLead,
  type SpeedToLead,
} from './value-proof';

export interface LeadSourceCount {
  /** Raw `conversations.channel`, or 'direct' for a lead with no thread. */
  source: string;
  leads: number;
}

export interface AgentReport {
  leadsTotal: number;
  leadsBySource: LeadSourceCount[];
  viewingsBooked: number;
  /** Leads with at least one viewing: a lead that books twice counts once. */
  leadsWithViewing: number;
  /** Whole percent of leads that produced a viewing. Null when no leads. */
  leadToViewingPct: number | null;
  firstResponse: SpeedToLead;
  /** Viewings whose outcome the agent actually recorded (the denominator). */
  viewingsWithOutcome: number;
  noShows: number;
  /** Whole percent. Null when no outcome was ever recorded: never fake a 0. */
  noShowRatePct: number | null;
}

/** Whole percent, or null when the denominator is empty. Never returns 0/0. */
export function conversionPct(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 100);
}

export function noShowPct(s: { attended: number; noShow: number }): number | null {
  return conversionPct(s.noShow, s.attended + s.noShow);
}

/**
 * One window of agent-facing reporting. Every query is either an aggregate
 * (constant rows out) or already bounded by value-proof's
 * FIRST_RESPONSE_SAMPLE_LIMIT, so a brokerage with years of history cannot turn
 * this page into a slow query.
 */
export async function loadAgentReport(
  userId: string,
  opts: { since: Date; until: Date },
): Promise<AgentReport> {
  const scope = await resolveWorkspaceScope(userId);
  const leadWindow = and(
    await visibleLeadsPredicate(scope),
    isNull(leads.mergedIntoLeadId),
    gte(leads.createdAt, opts.since),
    lt(leads.createdAt, opts.until),
  );

  const source = sql<string>`CASE WHEN ${leads.preferences}->>'source' = 'viewing_request' THEN 'web' ELSE COALESCE(${conversations.channel}, 'direct') END`;

  const [bySource, viewingRows, outcomeRows, samples] = await Promise.all([
    db
      .select({
        source,
        leads: count(),
        withViewing: sql<number>`count(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM ${viewings} WHERE ${viewings.conversationId} = ${leads.conversationId}
            AND ${inArray(viewings.status, BOOKED_VIEWING)}
        ))::int`,
      })
      .from(leads)
      .leftJoin(conversations, eq(conversations.id, leads.conversationId))
      .where(leadWindow)
      .groupBy(source)
      .orderBy(desc(count())),
    db
      .select({ c: sql<number>`count(*)::int` })
      .from(viewings)
      .where(
        and(
          await visibleConversationsPredicate(scope, viewings),
          inArray(viewings.status, BOOKED_VIEWING),
          gte(viewings.createdAt, opts.since),
          lt(viewings.createdAt, opts.until),
        ),
      ),
    db
      .select({
        attended: sql<number>`count(*) FILTER (WHERE ${viewings.outcome} = 'attended')::int`,
        noShow: sql<number>`count(*) FILTER (WHERE ${viewings.outcome} = 'no_show')::int`,
      })
      .from(viewings)
      .where(
        and(
          await visibleConversationsPredicate(scope, viewings),
          isNotNull(viewings.outcome),
          gte(viewings.startAt, opts.since),
          lt(viewings.startAt, opts.until),
        ),
      ),
    loadFirstResponseSamples(userId, { since: opts.since }),
  ]);

  const leadsTotal = bySource.reduce((sum, r) => sum + Number(r.leads), 0);
  const leadsWithViewing = bySource.reduce((sum, r) => sum + r.withViewing, 0);
  const viewingsBooked = viewingRows[0]?.c ?? 0;
  const attended = outcomeRows[0]?.attended ?? 0;
  const noShows = outcomeRows[0]?.noShow ?? 0;

  return {
    leadsTotal,
    leadsBySource: bySource.map((r) => ({ source: r.source, leads: Number(r.leads) })),
    viewingsBooked,
    leadsWithViewing,
    leadToViewingPct: conversionPct(leadsWithViewing, leadsTotal),
    firstResponse: summarizeSpeedToLead(samples),
    viewingsWithOutcome: attended + noShows,
    noShows,
    noShowRatePct: noShowPct({ attended, noShow: noShows }),
  };
}
