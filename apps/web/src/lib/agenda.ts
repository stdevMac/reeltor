import { and, asc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import {
  conversations,
  db,
  listings,
  viewings,
  viewingStatusEnum,
  visibleConversationsPredicate,
  type WorkspaceScope,
} from '@reeltor/db';

/** The `viewing_status` Postgres enum's value type, for `inArray` filtering. */
type ViewingStatus = (typeof viewingStatusEnum.enumValues)[number];

export interface AgendaWindow {
  start: Date;
  end: Date;
  /** UTC instants of each local midnight in the window, for column headers. */
  dayStartsIso: string[];
}

function tzOffsetMs(timeZone: string, date: Date): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const p = Object.fromEntries(
    dtf.formatToParts(date).map((x) => [x.type, x.value]),
  ) as Record<string, string>;
  const hour = p.hour === '24' ? 0 : Number(p.hour);
  const asUTC = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    hour,
    Number(p.minute),
    Number(p.second),
  );
  return asUTC - date.getTime();
}

function zonedMidnightUtc(
  y: number,
  m: number,
  d: number,
  timeZone: string,
): Date {
  const guess = Date.UTC(y, m - 1, d, 0, 0, 0);
  const offset = tzOffsetMs(timeZone, new Date(guess));
  // Correct once more at the refined instant (DST edges).
  const refined = new Date(guess - offset);
  const offset2 = tzOffsetMs(timeZone, refined);
  return new Date(guess - offset2);
}

function localYmd(
  timeZone: string,
  date: Date,
): { y: number; m: number; d: number; weekday: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const y = Number(map.year);
  const m = Number(map.month);
  const d = Number(map.day);
  // ISO weekday: Mon=1 ... Sun=7. en-CA short weekday names.
  const wdMap: Record<string, number> = {
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
    Sun: 7,
  };
  const weekday = wdMap[map.weekday ?? 'Mon'] ?? 1;
  return { y, m, d, weekday };
}

/**
 * Week (or day) window anchored in the AGENT's timezone.
 *
 * Week starts Monday: every market this product serves reads a work week that
 * way. Day stepping uses calendar dates, never an exact 24h duration, so a
 * DST week is still 7 columns.
 */
export function agendaWindow(args: {
  anchor: Date;
  timezone: string;
  days: 1 | 7;
}): AgendaWindow {
  const local = localYmd(args.timezone, args.anchor);
  let y = local.y;
  let m = local.m;
  let d = local.d;
  if (args.days === 7) {
    // ISO week: back to Monday.
    const back = local.weekday - 1;
    const mon = new Date(Date.UTC(y, m - 1, d - back));
    y = mon.getUTCFullYear();
    m = mon.getUTCMonth() + 1;
    d = mon.getUTCDate();
  }
  const first = zonedMidnightUtc(y, m, d, args.timezone);
  const dayStartsIso: string[] = [];
  for (let i = 0; i < args.days; i++) {
    const day = zonedMidnightUtc(y, m, d + i, args.timezone);
    dayStartsIso.push(day.toISOString());
  }
  const end = zonedMidnightUtc(y, m, d + args.days, args.timezone);
  return {
    start: first,
    end,
    dayStartsIso,
  };
}

/** Bucket viewings by `yyyy-MM-dd` in the agent timezone, ascending. */
export function groupByLocalDay<T extends { startAt: Date }>(
  rows: T[],
  timezone: string,
): Record<string, T[]> {
  const out: Record<string, T[]> = {};
  for (const r of [...rows].sort(
    (a, b) => a.startAt.getTime() - b.startAt.getTime(),
  )) {
    const key = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(r.startAt);
    (out[key] ??= []).push(r);
  }
  return out;
}

export interface AgendaViewing {
  id: string;
  userId: string;
  startAt: Date;
  endAt: Date;
  status: string;
  outcome: string | null;
  buyerName: string | null;
  buyerJid: string | null;
  buyerWhatsappE164: string | null;
  /** Null too when the thread is a teammate's and this user may not open it. */
  conversationId: string | null;
  listingId: string | null;
  listingLabel: string | null;
}

/**
 * Statuses the agenda page shows by default. Declined/expired holds are noise
 * on a calendar; the agent cares about what is booked, what happened, and
 * what they called off.
 */
const DEFAULT_AGENDA_STATUSES: readonly ViewingStatus[] = [
  'pending',
  'confirmed',
  'completed',
  'cancelled',
];

/**
 * Every viewing in the window for the CURRENT workspace. Uses the aggregate
 * predicate (not the actor one) so a manager sees the whole brokerage's week,
 * matching the dashboard's today strip.
 *
 * `options.limit` is opt-in and defaults to unbounded, so the agenda page keeps
 * loading the full week exactly as before. Rows are ordered by start time, so a
 * caller that only wants the next few (the assistant's upcoming-viewings probe)
 * can push the ceiling into SQL instead of paging a brokerage's whole month
 * through Node.
 *
 * `options.status` narrows the status set pushed into the SQL where-clause
 * (defaults to the same four the agenda page shows). Combine it with
 * `options.limit` when a caller wants only a subset (e.g. confirmed-only) —
 * filtering AFTER a SQL LIMIT instead would silently under-report whenever
 * the soonest rows in the window happen to fall outside the wanted subset,
 * even though matching rows exist further down.
 */
export async function loadAgenda(
  scope: WorkspaceScope,
  window: AgendaWindow,
  options: { limit?: number; status?: readonly ViewingStatus[] } = {},
): Promise<AgendaViewing[]> {
  const statuses = options.status ?? DEFAULT_AGENDA_STATUSES;
  const query = db
    .select({
      id: viewings.id,
      userId: viewings.userId,
      startAt: viewings.startAt,
      endAt: viewings.endAt,
      status: viewings.status,
      outcome: viewings.outcome,
      buyerName: viewings.buyerName,
      buyerJid: viewings.buyerJid,
      buyerWhatsappE164: viewings.buyerWhatsappE164,
      conversationId: conversations.id,
      listingId: viewings.listingId,
      listingLabel: sql<string | null>`COALESCE(${listings.title}, ${listings.addressPublicPart}, ${listings.addressFull})`,
    })
    .from(viewings)
    .leftJoin(listings, eq(listings.id, viewings.listingId))
    .leftJoin(
      conversations,
      and(
        eq(conversations.id, viewings.conversationId),
        await visibleConversationsPredicate(scope),
      ),
    )
    .where(
      and(
        await visibleConversationsPredicate(scope, viewings),
        inArray(viewings.status, statuses),
        gte(viewings.startAt, window.start),
        lt(viewings.startAt, window.end),
      ),
    )
    .orderBy(asc(viewings.startAt));
  const rows = await (typeof options.limit === 'number'
    ? query.limit(Math.max(1, Math.trunc(options.limit)))
    : query);
  return rows;
}
