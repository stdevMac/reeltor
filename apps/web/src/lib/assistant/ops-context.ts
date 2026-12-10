import { getActivationState } from '@/lib/activation';
import { isWhatsappPaired } from '@/app/[locale]/app/listings/[id]/_pairing';
import {
  aggregateRecordPredicate,
  agentProfile,
  db,
  resolveWorkspaceScope,
  videos,
  whatsappSessions,
  users,
} from '@reeltor/db';
import { desc, eq } from 'drizzle-orm';
import { sanitizeBuyerText } from '@reeltor/conversation';
import { loadAgenda } from '@/lib/agenda';
import { countLeads, queryLeads, PAGE_SIZE } from '@/lib/leads';

export async function loadOpsSetupStatus(userId: string) {
  const state = await getActivationState(userId);
  return {
    profile: state.profile,
    personalWhatsapp: state.personalWhatsapp,
    listing: state.listing,
    workWhatsapp: state.workWhatsapp,
    complete:
      state.profile &&
      state.personalWhatsapp &&
      state.listing &&
      state.workWhatsapp,
  };
}

export async function loadOpsBusinessContext(userId: string) {
  const activation = await getActivationState(userId);
  return {
    hasAccess: true,
    activationComplete: activation.complete,
  };
}

export async function loadOpsBusinessProfile(userId: string) {
  const [profile, user] = await Promise.all([
    db.select().from(agentProfile).where(eq(agentProfile.userId, userId)).limit(1),
    db.select({ name: users.name, email: users.email, locale: users.locale }).from(users).where(eq(users.id, userId)).limit(1),
  ]);
  return {
    name: user[0]?.name,
    email: user[0]?.email,
    locale: user[0]?.locale,
    displayName: profile[0]?.displayName,
    city: profile[0]?.city,
    specialty: profile[0]?.specialty,
    slug: profile[0]?.slug,
  };
}

/** Hard ceiling the tool layer also clamps to; keeps one prompt payload small. */
export const OPS_RECENT_VIDEOS_MAX = 10;
export const OPS_RECENT_VIDEOS_DEFAULT = 5;
export const OPS_UPCOMING_VIEWINGS_LIMIT = 5;
/** How far ahead "upcoming" reaches. Long enough to answer "what's next?" for a
 *  quiet week, short enough to stay a handful of rows. */
export const OPS_UPCOMING_VIEWINGS_WINDOW_DAYS = 30;
/**
 * Row ceiling pushed into the agenda query, ALONGSIDE a `status: ['confirmed']`
 * filter also pushed into SQL (see `loadAgenda`'s `options.status`) — the
 * ceiling bounds confirmed rows directly rather than bounding the raw window
 * and filtering afterward. `loadAgenda` orders ascending by start time and we
 * keep only the first {@link OPS_UPCOMING_VIEWINGS_LIMIT} of those, so a
 * brokerage with a busy month no longer streams hundreds of rows out of
 * Postgres to throw nearly all of them away. Because the confirmed filter now
 * runs in SQL before this ceiling (not after, in JS), a workspace whose
 * soonest 25 window rows are all pending/cancelled no longer reports an empty
 * agenda — only genuinely confirmed rows ever count against the ceiling. The
 * remaining tradeoff is a brokerage with more than 25 confirmed viewings in
 * the window, which still only sees the soonest 25 — a fair trade for a
 * bounded read on a context probe that already degrades to an empty list.
 */
export const OPS_UPCOMING_VIEWINGS_FETCH_LIMIT = 25;

/** Cap for the buyer display name (WhatsApp pushName) reaching the prompt. */
export const OPS_BUYER_NAME_MAX_CHARS = 40;
/** Cap for listing labels / video titles reaching the prompt. */
export const OPS_LABEL_MAX_CHARS = 64;

/**
 * Defang a third-party string before it can be embedded in the ops-assistant
 * prompt via the tool-result summary.
 *
 * `buyerName` is the WhatsApp profile name — fully attacker-controlled — and
 * listing labels/video titles can be scraped from a third-party portal, so both
 * are untrusted. Collapse newlines to a space BEFORE sanitizing (same order and
 * for the same reason as buildPrompt's buyer-name handling): sanitizeBuyerText
 * strips role labels per line and its confidential-marker regex does not span a
 * newline, so a marker or a forged "SYSTEM:" turn split across a line break
 * would survive a sanitize-then-collapse order and be reassembled into a clean
 * one-line forgery. Collapsing first lets the strip see the whole line; benign
 * text passes through unchanged. Empty after sanitizing → null.
 */
function sanitizeOpsPromptText(raw: unknown, maxChars: number): string | null {
  if (typeof raw !== 'string' || !raw) return null;
  const collapsed = raw
    .replace(/\s*[\n\r]+\s*/g, ' ')
    // Remaining C0/C7F control characters (tabs, bells) would also let a value
    // fake structure inside the prompt block.
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim();
  if (!collapsed) return null;
  const safe = sanitizeBuyerText(collapsed).trim();
  if (!safe) return null;
  return safe.length > maxChars ? safe.slice(0, maxChars).trim() : safe;
}

export type OpsRecentVideo = {
  /** Listing address captured on the job, or null when the job has no address. */
  title: string | null;
  status: string;
  createdAt: string;
  /** Stable failure bucket (videos.error_display), only set for failed jobs. */
  failureReason: string | null;
};

export type OpsLeadCount = {
  count: number;
  /** True when the count hit the list page ceiling and is a floor, not a total. */
  atLeast: boolean;
};

export type OpsLeadSummary = {
  total: number | null;
  new: OpsLeadCount | null;
  qualified: OpsLeadCount | null;
};

export type OpsUpcomingViewing = {
  listingLabel: string | null;
  buyerName: string | null;
  startsAt: string;
};

/**
 * Recent video jobs for the CURRENT workspace.
 *
 * Authorization mirrors the videos page exactly: resolve the workspace scope and
 * read through `aggregateRecordPredicate`, never a raw `user_id` filter — a
 * manager asking the assistant about the brokerage's renders must see the same
 * rows the page shows them, and a Personal workspace must never see org rows.
 */
export async function loadOpsRecentVideos(
  userId: string,
  limit: number = OPS_RECENT_VIDEOS_DEFAULT,
): Promise<OpsRecentVideo[]> {
  const take = Math.min(
    Math.max(1, Math.trunc(Number.isFinite(limit) ? limit : OPS_RECENT_VIDEOS_DEFAULT)),
    OPS_RECENT_VIDEOS_MAX,
  );
  try {
    const scope = await resolveWorkspaceScope(userId);
    const rows = await db
      .select({
        status: videos.status,
        createdAt: videos.createdAt,
        listingMeta: videos.listingMeta,
        errorDisplay: videos.errorDisplay,
      })
      .from(videos)
      .where(aggregateRecordPredicate(scope, videos))
      .orderBy(desc(videos.createdAt))
      .limit(take);
    return rows.map((v) => {
      const address = (v.listingMeta as { address?: unknown } | null)?.address;
      return {
        // The address can come from a scraped third-party portal, so it is
        // defanged and capped before it can reach the prompt. No `id`: the ops
        // assistant is read-only and no tool consumes a video id, and dropping
        // 36 uuid chars per row is what keeps the payload inside the tool-data
        // truncation budget.
        title: sanitizeOpsPromptText(address, OPS_LABEL_MAX_CHARS),
        status: v.status,
        createdAt: v.createdAt.toISOString(),
        // errorDisplay is a stable bucket key, not a raw provider message — safe
        // to hand to the model; the raw `error` column never leaves the server.
        failureReason: v.status === 'failed' ? (v.errorDisplay ?? null) : null,
      };
    });
  } catch {
    // The tool layer renders an empty list as "nothing to report"; an assistant
    // turn must never 500 because a read-only context probe failed.
    return [];
  }
}

/**
 * Lead counts for the CURRENT workspace, through the leads helpers so the
 * lead-visibility predicate (org vs assigned), the merge-tombstone filter and
 * the sample-listing exclusion all match the Leads page.
 *
 * `total` is exact. The stage/state buckets come from the list helper, which
 * pages at PAGE_SIZE, so a full page is reported as a floor (`atLeast: true`)
 * rather than a wrong total.
 */
export async function loadOpsLeadSummary(
  userId: string,
): Promise<OpsLeadSummary> {
  try {
    const [total, newPage, qualifiedPage] = await Promise.all([
      countLeads(userId),
      queryLeads(userId, {
        q: '',
        filters: { stage: 'new' },
        sort: 'recency',
        cursor: null,
      }),
      queryLeads(userId, {
        q: '',
        filters: { state: 'qualified' },
        sort: 'recency',
        cursor: null,
      }),
    ]);
    const bucket = (rows: { length: number }): OpsLeadCount => ({
      count: rows.length,
      atLeast: rows.length >= PAGE_SIZE,
    });
    return {
      total,
      new: bucket(newPage.rows),
      qualified: bucket(qualifiedPage.rows),
    };
  } catch {
    return { total: null, new: null, qualified: null };
  }
}

/**
 * The next few confirmed viewings for the CURRENT workspace.
 *
 * Reuses the agenda loader (aggregate predicate, listing label join) so a
 * manager sees the whole brokerage's calendar exactly as the agenda page shows
 * it. Only `confirmed` is "approved" — pending holds are still requests.
 */
export async function loadOpsUpcomingViewings(
  userId: string,
): Promise<OpsUpcomingViewing[]> {
  try {
    const scope = await resolveWorkspaceScope(userId);
    const start = new Date();
    const end = new Date(
      start.getTime() + OPS_UPCOMING_VIEWINGS_WINDOW_DAYS * 24 * 60 * 60 * 1000,
    );
    // dayStartsIso only feeds the calendar's column headers; this window is a
    // plain "from now" range, so it stays empty.
    const rows = await loadAgenda(
      scope,
      { start, end, dayStartsIso: [] },
      { limit: OPS_UPCOMING_VIEWINGS_FETCH_LIMIT, status: ['confirmed'] },
    );
    // The SQL where-clause now does the real filtering (via `options.status`
    // above) so the ceiling bounds confirmed rows directly — the fix for the
    // empty-agenda bug. This JS filter is a harmless, redundant second layer
    // kept as defense-in-depth against a future caller that widens the SQL
    // status set without updating this consumer.
    return rows
      .filter((v) => v.status === 'confirmed')
      .slice(0, OPS_UPCOMING_VIEWINGS_LIMIT)
      .map((v) => ({
        // buyerName is the WhatsApp pushName — attacker-controlled — and the
        // listing label is agent/portal text; both are defanged and capped
        // before they can reach the prompt. No `id`: nothing downstream reads
        // it and the uuids blew the tool-data truncation budget.
        listingLabel: sanitizeOpsPromptText(v.listingLabel, OPS_LABEL_MAX_CHARS),
        buyerName: sanitizeOpsPromptText(v.buyerName, OPS_BUYER_NAME_MAX_CHARS),
        startsAt: v.startAt.toISOString(),
      }));
  } catch {
    return [];
  }
}

export async function loadOpsIntegrationStatus(userId: string) {
  const [wa] = await db
    .select({
      workJid: whatsappSessions.workJid,
      lastConnectedAt: whatsappSessions.lastConnectedAt,
      lastDisconnectReason: whatsappSessions.lastDisconnectReason,
      displayPhoneNumber: whatsappSessions.displayPhoneNumber,
    })
    .from(whatsappSessions)
    .where(eq(whatsappSessions.userId, userId))
    .limit(1);
  return {
    whatsappPaired: isWhatsappPaired(wa ?? null),
    displayPhoneNumber: wa?.displayPhoneNumber ?? null,
    lastConnectedAt: wa?.lastConnectedAt?.toISOString() ?? null,
  };
}
