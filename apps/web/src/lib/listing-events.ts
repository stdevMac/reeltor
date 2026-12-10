/**
 * Per-listing analytics queries (Track 11).
 *
 * Three lightweight event kinds — 'view', 'wa_click', 'contact_open' —
 * accumulate on the public listing page. This module:
 *
 *   1. Computes a stable per-visitor hash so the API endpoint can dedupe
 *      view events from the same browser within a 1h window without
 *      storing PII (we hash ip + user-agent + listing_id + a process-local
 *      salt — opaque enough that the rows on disk reveal nothing).
 *   2. Inserts events with a COARSE per-(listing, visitor, kind) 1h dedupe
 *      window applied to every kind. 'view' was always deduped; the CTA
 *      kinds (wa_click/contact_open/...) now share the same window (L21) so a
 *      1 req/s prober can't inflate the agent's private analytics, while
 *      legitimately distinct taps — a different visitor, a later window, or a
 *      different kind — still count.
 *   3. Aggregates the events for the analytics panel: 30d counts per kind
 *      and a per-day view sparkline in the agent's timezone (UTC if unset).
 *
 * Why no per-user-id partitioning on the table queries: the foreign-key
 * already roots the data to `listings`, and the panel is rendered from
 * `/app/listings/[id]/page.tsx` which already gates on `getListingPrivate
 * (user.id, id)`. Re-asserting userId in the queries would just be
 * defensive duplication of the same check.
 */
import { createHash } from 'node:crypto';
import { and, eq, gte, sql } from 'drizzle-orm';
import {
  db,
  listingEvents,
  LISTING_EVENT_KINDS,
  type ListingEventKind,
} from '@reeltor/db';
import { resolvedTimeZone, sparklineDateKeys } from './day-range';

export { LISTING_EVENT_KINDS };
export type { ListingEventKind };

export const VIEW_DEDUPE_WINDOW_MS = 60 * 60 * 1000; // 1h

// Process-local salt. If LISTING_EVENT_SALT isn't set we fall back to a
// stable per-process random string. That's fine — the salt is only a
// rainbow-table hardener; the dedupe correctness only depends on the salt
// being stable within a single Node process for the 1h window.
const SALT =
  process.env.LISTING_EVENT_SALT ??
  process.env.AUTH_SECRET ??
  'reeltor-listing-events-fallback-salt';

export function computeVisitorHash(parts: {
  ip: string;
  userAgent: string;
  listingId: string;
}): string {
  return createHash('sha256')
    .update(`${SALT}::${parts.ip}::${parts.userAgent}::${parts.listingId}`)
    .digest('hex');
}

export function isValidKind(value: unknown): value is ListingEventKind {
  return (
    typeof value === 'string' &&
    (LISTING_EVENT_KINDS as readonly string[]).includes(value)
  );
}

export interface RecordListingEventInput {
  listingId: string;
  userId: string;
  kind: ListingEventKind;
  visitorHash: string;
  locale?: string | null;
  /** Injection seam for tests. */
  now?: Date;
}

export interface RecordListingEventResult {
  /** 'inserted' | 'deduped' — deduped means the dedupe window suppressed it. */
  status: 'inserted' | 'deduped';
}

/**
 * Insert an event row, applying the 1h coarse dedupe window per
 * (listingId, visitorHash, kind) to every event kind.
 *
 * We deliberately run two statements rather than one cute upsert: the
 * dedupe check is cheap (the composite index covers it) and the resulting
 * code is much easier to reason about than a partial-unique-index trick.
 */
export async function recordListingEvent(
  input: RecordListingEventInput,
): Promise<RecordListingEventResult> {
  const now = input.now ?? new Date();
  // Dedupe within a 1h window per (listingId, visitorHash, kind). 'view' was
  // always deduped; CTA kinds (wa_click/contact_open/share/video_play) used to
  // insert unconditionally, which let a 1 req/s prober inflate the agent's
  // private analytics (L21). A COARSE per-kind window collapses trivial
  // inflation while still counting legitimately distinct taps — a different
  // visitor, a later window, or a different kind from the same visitor.
  {
    const cutoff = new Date(now.getTime() - VIEW_DEDUPE_WINDOW_MS);
    const existing = await db
      .select({ id: listingEvents.id })
      .from(listingEvents)
      .where(
        and(
          eq(listingEvents.listingId, input.listingId),
          eq(listingEvents.kind, input.kind),
          eq(listingEvents.visitorHash, input.visitorHash),
          gte(listingEvents.occurredAt, cutoff),
        ),
      )
      .limit(1);
    if (existing.length > 0) {
      return { status: 'deduped' };
    }
  }
  await db.insert(listingEvents).values({
    listingId: input.listingId,
    userId: input.userId,
    kind: input.kind,
    visitorHash: input.visitorHash,
    locale: input.locale ?? null,
    occurredAt: now,
  });
  return { status: 'inserted' };
}

export interface ListingAnalyticsCounts {
  view: number;
  wa_click: number;
  contact_open: number;
}

export interface ListingAnalyticsDaily {
  /** ISO yyyy-mm-dd in UTC. */
  date: string;
  views: number;
}

export interface ListingAnalytics {
  /** Inclusive window start; the caller's "since" date. */
  since: Date;
  counts: ListingAnalyticsCounts;
  daily: ListingAnalyticsDaily[];
}

/**
 * 30d-by-default aggregates for the panel.
 *
 * One round-trip for the three counts (single SELECT with FILTER), one
 * for the daily view buckets in the agent's IANA zone (UTC when unset).
 * Both are tiny: the composite index covers (listing_id, kind, occurred_at
 * DESC), so each query is a range scan over the matching slice.
 */
export async function getListingAnalytics(
  listingId: string,
  options: { sinceDays?: number; now?: Date; timeZone?: string | null } = {},
): Promise<ListingAnalytics> {
  const now = options.now ?? new Date();
  const sinceDays = options.sinceDays ?? 30;
  const since = new Date(now.getTime() - sinceDays * 24 * 60 * 60 * 1000);
  const zone = resolvedTimeZone(options.timeZone);

  const countsRows = await db
    .select({
      view: sql<number>`coalesce(sum(case when ${listingEvents.kind} = 'view' then 1 else 0 end), 0)::int`,
      wa: sql<number>`coalesce(sum(case when ${listingEvents.kind} = 'wa_click' then 1 else 0 end), 0)::int`,
      contact: sql<number>`coalesce(sum(case when ${listingEvents.kind} = 'contact_open' then 1 else 0 end), 0)::int`,
    })
    .from(listingEvents)
    .where(
      and(
        eq(listingEvents.listingId, listingId),
        gte(listingEvents.occurredAt, since),
      ),
    );

  const counts: ListingAnalyticsCounts = {
    view: countsRows[0]?.view ?? 0,
    wa_click: countsRows[0]?.wa ?? 0,
    contact_open: countsRows[0]?.contact ?? 0,
  };

  // Bucket by the agent's local calendar date, not UTC. A 9pm Buenos Aires
  // view used to land on the next UTC day and disappear from "today".
  const dailyRows = await db
    .select({
      day: sql<string>`to_char(date_trunc('day', ${listingEvents.occurredAt} at time zone ${zone}), 'YYYY-MM-DD')`,
      views: sql<number>`count(*)::int`,
    })
    .from(listingEvents)
    .where(
      and(
        eq(listingEvents.listingId, listingId),
        eq(listingEvents.kind, 'view'),
        gte(listingEvents.occurredAt, since),
      ),
    )
    .groupBy(sql`1`)
    .orderBy(sql`1`);

  const byDay = new Map(dailyRows.map((r) => [r.day, r.views]));
  const daily: ListingAnalyticsDaily[] = sparklineDateKeys(
    zone,
    now,
    sinceDays,
  ).map((date) => ({ date, views: byDay.get(date) ?? 0 }));

  return { since, counts, daily };
}
