/**
 * Daily agent briefing (Lane C).
 *
 * Once per agent per LOCAL calendar morning we DM the agent's personal WhatsApp
 * a digest of today's viewings + overnight new leads + overnight buyer messages.
 * Skipped entirely when there is nothing to report (no empty briefings) and never
 * debited against any credit cap.
 *
 * `runDailyBriefing` is injected with its dependencies so it unit-tests with no
 * DB / Redis; `makeDefaultBriefingDeps(redis)` wires the real @reeltor/db queries
 * and the Wave-0 agent-self-send channel. The pure `formatBriefingMessage` and tz
 * helpers below carry zero side effects.
 */

import { needsAgentSql,
  db,
  agentProfile,
  users,
  viewings,
  leads,
  messages,
  conversations,
  listings,
  briefingSends,
  resolveWorkspaceScope,
  visibleConversationsPredicate,
  visibleLeadsPredicate,
} from '@reeltor/db';
import { and, eq, gte, lt, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { getMessages, isLocale, type Locale } from '@reeltor/i18n';
import { publishAgentMessage, type RedisPublisher } from '@reeltor/scheduling';

// ---------------------------------------------------------------------------
// Timezone helpers (pure) — "today" is the AGENT'S local day, not UTC.
// ---------------------------------------------------------------------------

/**
 * The agent's local calendar date (YYYY-MM-DD, the briefing_sends idempotency
 * key) and local hour (the briefing-hour gate) for `now` in IANA `tz`.
 */
export function zonedParts(now: Date, tz: string): { dateStr: string; hour: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  // Some Node/ICU builds render local midnight as hour '24'; normalize to 0.
  let hour = Number.parseInt(get('hour'), 10);
  if (hour === 24) hour = 0;
  return { dateStr: `${get('year')}-${get('month')}-${get('day')}`, hour };
}

/**
 * The UTC instant of the start (00:00) of the agent's local calendar day. Uses
 * the offset trick: render the same wall-clock date at 00:00Z in `tz` and in UTC
 * and correct by the difference. DST-exact for a morning briefing (the only
 * imprecision is the ~1h DST-transition window, which never lands on a day
 * boundary in the markets we serve).
 */
export function zonedDayStartUtc(now: Date, tz: string): Date {
  const { dateStr } = zonedParts(now, tz);
  const utcMidnight = new Date(`${dateStr}T00:00:00Z`);
  const asTz = new Date(utcMidnight.toLocaleString('en-US', { timeZone: tz }));
  const asUtc = new Date(utcMidnight.toLocaleString('en-US', { timeZone: 'UTC' }));
  const offsetMs = asUtc.getTime() - asTz.getTime();
  return new Date(utcMidnight.getTime() + offsetMs);
}

// ---------------------------------------------------------------------------
// Briefing content + bilingual renderer (pure)
// ---------------------------------------------------------------------------

export interface BriefingViewingItem {
  startAtIso: string;
  buyerName: string | null;
  listingLabel: string | null;
}

export interface BriefingContent {
  /** Today's pending/confirmed viewings, in the agent's local day, sorted by time. */
  todayViewings: BriefingViewingItem[];
  /** New leads created in the overnight (trailing-24h) window. */
  newLeads: number;
  /** New inbound buyer messages in the overnight window. */
  newMessages: number;
  /**
   * Threads sitting on the agent: escalated / awaiting_agent and last escalated
   * more than WAITING_THRESHOLD_MS ago. Rendered FIRST because it is the only
   * bucket where inaction costs a live lead.
   */
  waitingOnYou: number;
}

/** How long a thread must sit on the agent before the briefing calls it out. */
export const WAITING_THRESHOLD_MS = 4 * 60 * 60 * 1000;

/** True iff there is anything worth a briefing — empty content is never sent. */
export function hasBriefingContent(c: BriefingContent): boolean {
  return (
    c.waitingOnYou > 0 ||
    c.todayViewings.length > 0 ||
    c.newLeads > 0 ||
    c.newMessages > 0
  );
}

export type BriefingLocale = 'en' | 'es-AR' | 'pt-BR';

function normalizeLocale(locale: string | null | undefined): BriefingLocale {
  return locale === 'es-AR' || locale === 'pt-BR' || locale === 'en' ? locale : 'en';
}

function timeOnly(iso: string, tz: string, locale: BriefingLocale): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso));
}

// Per-locale copy. es-AR is VOSEO (tenés / revisá), never tuteo.
const BRIEFING_COPY: Record<
  BriefingLocale,
  {
    header: string;
    viewingsHeading: (n: number) => string;
    viewingLine: (when: string, who: string, where: string | null) => string;
    leadsLine: (n: number) => string;
    messagesLine: (n: number) => string;
  }
> = {
  en: {
    header: 'Good morning. Here is what you have today:',
    viewingsHeading: (n) => `${n} viewing${n === 1 ? '' : 's'} today:`,
    viewingLine: (when, who, where) => `  • ${when} · ${who}${where ? ` (${where})` : ''}`,
    leadsLine: (n) => `${n} new lead${n === 1 ? '' : 's'} overnight.`,
    messagesLine: (n) => `${n} new buyer message${n === 1 ? '' : 's'} overnight.`,
  },
  'es-AR': {
    header: 'Buen día. Esto es lo que tenés para hoy:',
    viewingsHeading: (n) => `${n} visita${n === 1 ? '' : 's'} hoy:`,
    viewingLine: (when, who, where) => `  • ${when} · ${who}${where ? ` (${where})` : ''}`,
    leadsLine: (n) => `${n} lead${n === 1 ? '' : 's'} nuevo${n === 1 ? '' : 's'} durante la noche.`,
    messagesLine: (n) =>
      `${n} mensaje${n === 1 ? '' : 's'} nuevo${n === 1 ? '' : 's'} de compradores. Revisá tu bandeja.`,
  },
  'pt-BR': {
    header: 'Bom dia. Veja o que você tem hoje:',
    viewingsHeading: (n) => `${n} visita${n === 1 ? '' : 's'} hoje:`,
    viewingLine: (when, who, where) => `  • ${when} · ${who}${where ? ` (${where})` : ''}`,
    leadsLine: (n) => `${n} lead${n === 1 ? '' : 's'} novo${n === 1 ? '' : 's'} durante a noite.`,
    messagesLine: (n) => `${n} mensage${n === 1 ? 'm' : 'ns'} nova${n === 1 ? '' : 's'} de compradores.`,
  },
};

/**
 * The agent-facing morning digest. Only non-empty buckets are rendered, so a
 * leads-only or viewings-only morning reads cleanly. Caller guarantees content
 * is non-empty (see `hasBriefingContent`).
 */
function waitingLine(loc: BriefingLocale, n: number): string {
  const key = (isLocale(loc) ? loc : 'en') as Locale;
  return getMessages(key).agentDigest.waitingLine.replace('{count}', String(n));
}

export function formatBriefingMessage(args: {
  locale: string | null;
  timezone: string;
  content: BriefingContent;
}): string {
  const loc = normalizeLocale(args.locale);
  const copy = BRIEFING_COPY[loc];
  const lines: string[] = [copy.header];

  // Priority order: what is waiting on the agent outranks everything else.
  if (args.content.waitingOnYou > 0) {
    lines.push('', waitingLine(loc, args.content.waitingOnYou));
  }

  if (args.content.todayViewings.length > 0) {
    lines.push('', copy.viewingsHeading(args.content.todayViewings.length));
    for (const v of args.content.todayViewings) {
      const who =
        v.buyerName ?? (loc === 'en' ? 'a buyer' : loc === 'pt-BR' ? 'um comprador' : 'un comprador');
      lines.push(copy.viewingLine(timeOnly(v.startAtIso, args.timezone, loc), who, v.listingLabel));
    }
  }
  if (args.content.newLeads > 0) {
    lines.push('', copy.leadsLine(args.content.newLeads));
  }
  if (args.content.newMessages > 0) {
    lines.push(copy.messagesLine(args.content.newMessages));
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Sweep orchestration (deps-injected; pure logic, no DB/Redis here)
// ---------------------------------------------------------------------------

/** Agent's local hour at which the morning briefing is sent (24h clock). */
export const BRIEFING_HOUR = 8;

/** Trailing window for "overnight" new leads / messages (24h since last briefing). */
const OVERNIGHT_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface BriefingAgent {
  userId: string;
  locale: string | null;
  /** IANA tz — non-null (listAgents filters out agents without one). */
  timezone: string;
  /** E.164 — non-null (listAgents filters; presence is the send gate). */
  personalWhatsappE164: string;
}

export interface BriefingDeps {
  now(): Date;
  /** Override the local briefing hour (default `BRIEFING_HOUR`). */
  briefingHour?: number;
  /** Agents eligible for a briefing: personal WhatsApp + timezone both set. */
  listAgents(): Promise<BriefingAgent[]>;
  /** Per-agent digest over the agent's local day + overnight window. */
  getContent(
    userId: string,
    window: { dayStart: Date; dayEnd: Date; since: Date },
  ): Promise<BriefingContent>;
  /**
   * Claim the once-per-local-day slot. Returns true iff newly inserted (send it);
   * false means a prior send already happened today (skip). Mirrors markNudged.
   */
  claimBriefingSend(userId: string, sentDate: string): Promise<boolean>;
  /**
   * Release a just-claimed marker so a later cycle can re-claim. Used when the
   * publish reached 0 receivers (wa-runner down / mid-reconnect) — without this
   * the once-per-local-morning slot burns forever (hour === 8 matches once).
   */
  releaseBriefingSend(userId: string, sentDate: string): Promise<void>;
  /**
   * Publish to the Wave-0 agent:message:<userId> channel (→ personal WhatsApp).
   * Returns the redis subscriber count; 0 means nobody received it.
   */
  publishAgentMessage(userId: string, text: string): Promise<number>;
}

/**
 * Run one briefing sweep. The hourly cron fires this for every agent; the
 * local-hour gate means each agent is only messaged at THEIR local morning, so a
 * single cron serves all timezones. Empty content is skipped BEFORE claiming the
 * idempotency slot (an empty morning never burns the marker). A per-agent throw
 * is logged and the loop continues.
 */
export async function runDailyBriefing(
  deps: BriefingDeps,
): Promise<{ sent: number; skipped: number }> {
  const now = deps.now();
  const briefingHour = deps.briefingHour ?? BRIEFING_HOUR;
  let sent = 0;
  let skipped = 0;

  for (const agent of await deps.listAgents()) {
    try {
      const { dateStr, hour } = zonedParts(now, agent.timezone);
      if (hour !== briefingHour) continue; // not this agent's local morning

      const dayStart = zonedDayStartUtc(now, agent.timezone);
      const dayEnd = new Date(dayStart.getTime() + OVERNIGHT_WINDOW_MS);
      const since = new Date(now.getTime() - OVERNIGHT_WINDOW_MS);

      const content = await deps.getContent(agent.userId, { dayStart, dayEnd, since });
      if (!hasBriefingContent(content)) {
        // Nothing to report — do NOT burn the once-per-day marker.
        skipped++;
        continue;
      }

      // Claim the (user_id, local_date) slot; a concurrent worker / restart loses
      // the race and skips, so the agent is never double-briefed in one local day.
      const claimed = await deps.claimBriefingSend(agent.userId, dateStr);
      if (!claimed) {
        skipped++;
        continue;
      }

      const text = formatBriefingMessage({
        locale: agent.locale,
        timezone: agent.timezone,
        content,
      });
      // agent:message:* is fire-and-forget with no durable backlog. When the
      // wa-runner is down / mid-reconnect, PUBLISH returns 0 receivers — release
      // the marker so the next hourly tick (still in the local morning window, or
      // more likely the same hour if we somehow re-enter) can re-claim. In practice
      // the hour gate means a same-day resend only happens if the sweep re-runs
      // while still at BRIEFING_HOUR; either way, burning the slot on a silent
      // drop is worse. Follow-up: durable backlog (mirrors viewing:notify).
      const receivers = await deps.publishAgentMessage(agent.userId, text);
      if (receivers === 0) {
        try {
          await deps.releaseBriefingSend(agent.userId, dateStr);
        } catch (rollbackErr) {
          console.error(
            '[daily-briefing] failed to roll back marker for',
            agent.userId,
            rollbackErr,
          );
        }
        skipped++;
        continue;
      }
      sent++;
    } catch (err) {
      // One agent's failure (tz lookup, content query, publish) must not strand
      // the rest of the sweep. Marker may already be claimed; leave it — a hard
      // throw is rare vs. the 0-receiver case handled above, and re-sending on a
      // partial failure risks double-DMs if the publish actually landed.
      console.error('[daily-briefing] failed for', agent.userId, err);
    }
  }

  return { sent, skipped };
}

// ---------------------------------------------------------------------------
// Real DB-backed deps + Wave-0 self-send wiring
// ---------------------------------------------------------------------------

/** Agents with BOTH a personal WhatsApp number and a timezone (briefing gate). */
async function listAgents(): Promise<BriefingAgent[]> {
  const rows = await db
    .select({
      userId: agentProfile.userId,
      timezone: agentProfile.timezone,
      personalWhatsappE164: agentProfile.personalWhatsappE164,
      locale: users.locale,
    })
    .from(agentProfile)
    .innerJoin(users, eq(users.id, agentProfile.userId))
    .where(
      and(
        isNotNull(agentProfile.personalWhatsappE164),
        isNotNull(agentProfile.timezone),
      ),
    );
  // The IS NOT NULL guards already exclude nulls; the filter narrows the type.
  return rows.flatMap((r) =>
    r.timezone && r.personalWhatsappE164
      ? [
          {
            userId: r.userId,
            timezone: r.timezone,
            personalWhatsappE164: r.personalWhatsappE164,
            locale: r.locale ?? null,
          },
        ]
      : [],
  );
}

/** Own digest query (no shared file with Lane D's dashboard "Hoy" reads). */
async function getContent(
  userId: string,
  window: { dayStart: Date; dayEnd: Date; since: Date },
): Promise<BriefingContent> {
  const scope = await resolveWorkspaceScope(userId);
  const todayViewings = await db
    .select({
      startAt: viewings.startAt,
      buyerName: viewings.buyerName,
      listingLabel: listings.addressPublicPart,
    })
    .from(viewings)
    .leftJoin(listings, eq(listings.id, viewings.listingId))
    .where(
      and(
        await visibleConversationsPredicate(scope, viewings),
        inArray(viewings.status, ['pending', 'confirmed'] as ('pending' | 'confirmed')[]),
        gte(viewings.startAt, window.dayStart),
        lt(viewings.startAt, window.dayEnd),
      ),
    )
    .orderBy(viewings.startAt);

  const leadCountRows = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(leads)
    .where(
      and(
        await visibleLeadsPredicate(scope),
        isNull(leads.mergedIntoLeadId),
        gte(leads.createdAt, window.since),
      ),
    );
  const newLeads = leadCountRows[0]?.c ?? 0;

  const msgCountRows = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(
      and(
        await visibleConversationsPredicate(scope),
        eq(messages.direction, 'in'), // inbound buyer messages
        // As in the inbox: visitors without a contact are not shown there.
        eq(conversations.pendingContact, false),
        eq(conversations.isDemo, false),
        gte(messages.createdAt, window.since),
      ),
    );
  const newMessages = msgCountRows[0]?.c ?? 0;

  const waitingRows = await db
    .select({ c: sql<number>`count(*)::int` })
    .from(conversations)
    .where(
      and(
        await visibleConversationsPredicate(scope),
        eq(conversations.pendingContact, false),
        eq(conversations.isDemo, false),
        needsAgentSql(),
        // A thread in the agent's hands, or with a draft for them, waits since the buyer last wrote.
        lt(
          sql`CASE WHEN ${conversations.mode} IN ('taken_over', 'paused', 'reply_pending_approval')
            THEN ${conversations.lastMessageAt}
            ELSE COALESCE(${conversations.lastEscalatedAt}, ${conversations.lastMessageAt}) END`,
          sql`${new Date(Date.now() - WAITING_THRESHOLD_MS).toISOString()}::timestamptz`,
        ),
      ),
    );

  return {
    todayViewings: todayViewings.map((v) => ({
      startAtIso: v.startAt.toISOString(),
      buyerName: v.buyerName,
      listingLabel: v.listingLabel ?? null,
    })),
    newLeads,
    newMessages,
    waitingOnYou: waitingRows[0]?.c ?? 0,
  };
}

/** Insert with ON CONFLICT DO NOTHING; true == newly claimed. Mirrors markNudged. */
async function claimBriefingSend(userId: string, sentDate: string): Promise<boolean> {
  const rows = await db
    .insert(briefingSends)
    .values({ userId, sentDate })
    .onConflictDoNothing({ target: [briefingSends.userId, briefingSends.sentDate] })
    .returning({ id: briefingSends.id });
  return rows.length > 0;
}

/** Keyed delete of a just-claimed (user_id, sent_date) marker so it can re-claim. */
async function releaseBriefingSend(userId: string, sentDate: string): Promise<void> {
  await db
    .delete(briefingSends)
    .where(and(eq(briefingSends.userId, userId), eq(briefingSends.sentDate, sentDate)));
}

/**
 * Production deps. Takes the worker's ioredis connection so the briefing publishes
 * on the SAME client BullMQ uses (one connection). The publish adapter wraps the
 * Wave-0 `publishAgentMessage(redis, userId, text)` helper into the deps' simpler
 * `(userId, text) => receivers` shape — the only line to touch if Wave-0 changes
 * its signature.
 */
export function makeDefaultBriefingDeps(redis: RedisPublisher): BriefingDeps {
  return {
    now: () => new Date(),
    listAgents,
    getContent,
    claimBriefingSend,
    releaseBriefingSend,
    publishAgentMessage: (userId, text) => publishAgentMessage(redis, userId, text),
  };
}
