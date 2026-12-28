/**
 * Weekly owner report.
 *
 * Every agent-local Monday we build, per OPTED-IN listing, a short owner update
 * (views, enquiries, enquiries the assistant answered, viewings booked) plus one
 * AI-written paragraph, and email the whole thing TO THE AGENT so they can
 * forward it under their own name. Realtor never contacts the owner: they have
 * never messaged us and a business-initiated message to them would need a
 * template we do not have and consent we do not hold.
 *
 * Cost control: commentary is the only paid part. Each call is capped by
 * OWNER_REPORT_MAX_COST_USD and the whole run is capped by runBudgetUsd. Once
 * the run budget is gone, reports still go out with their numbers and no
 * paragraph, which is the correct degradation for a value-add feature.
 *
 * Idempotency: one owner_reports row per (listing, agent-local week), claimed
 * BEFORE any spend, so a worker restart cannot double-bill or double-send.
 */
import {
  db,
  agentProfile,
  listingEvents,
  listings,
  BOOKED_VIEWING,
  conversations,
  messages,
  ownerReports,
  users,
  viewings,
  liveAppUrl,
} from '@reeltor/db';
import { and, desc, eq, gte, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import { messageDeliveredSql, messageKindIn } from '@reeltor/db/message-kind';
import { getMessages, isLocale, type Locale } from '@reeltor/i18n';
import {
  createLlmClientAsync,
  generateOwnerReportCommentary,
  type OwnerReportStats,
} from '@reeltor/conversation';
import { sendComposedEmail } from '@reeltor/storage-notify/notify';
import { zonedParts } from './daily-briefing.js';
import { localWeekStart } from './weekly-digest.js';

/** Agent-local hour for the Monday send. Matches the weekly digest. */
export const OWNER_REPORT_HOUR = 9;
/** Listings past this many get their numbers without the paid paragraph. */
export const OWNER_REPORT_MAX_COMMENTARIES = 10;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function normalizeLocale(locale: string | null | undefined): Locale {
  return isLocale(locale) ? locale : 'en';
}

export interface OwnerReportListing {
  listingId: string;
  label: string;
}

export interface OwnerReportAgent {
  userId: string;
  email: string;
  locale: string | null;
  timezone: string;
  agentName: string;
  listings: OwnerReportListing[];
}

export interface RenderedReport {
  stats: OwnerReportStats;
  commentary: string | null;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function formatOwnerReportEmail(args: {
  locale: string | null;
  agentName: string;
  reports: RenderedReport[];
}): { subject: string; bodyHtml: string } {
  const m = getMessages(normalizeLocale(args.locale)).ownerReport;
  const blocks = args.reports
    .map((r) => {
      const rows = [
        [m.views, r.stats.views],
        [m.enquiries, r.stats.enquiries],
        [m.answered, r.stats.answeredByAssistant],
        [m.viewings, r.stats.viewingsBooked],
      ]
        .map(
          ([label, value]) =>
            `<tr><td style="padding:4px 12px 4px 0;color:#666;">${label}</td><td style="padding:4px 0;font-weight:600;">${value}</td></tr>`,
        )
        .join('');
      const note = r.commentary
        ? `<p style="color:#333;margin:10px 0 0;">${escapeHtml(r.commentary)}</p>`
        : '';
      return `
        <div style="border:1px solid #eee;border-radius:12px;padding:16px;margin:0 0 14px;">
          <h2 style="margin:0 0 2px;font-size:16px;">${escapeHtml(r.stats.listingLabel)}</h2>
          <p style="margin:0 0 10px;color:#999;font-size:12px;">${r.stats.periodLabel}</p>
          <table style="border-collapse:collapse;font-size:14px;">${rows}</table>
          ${note}
          <p style="margin:12px 0 0;color:#999;font-size:12px;">${m.prepared.replace('{agent}', () => escapeHtml(args.agentName))}</p>
        </div>`;
    })
    .join('');
  const bodyHtml = `
      <p style="color:#444">${m.intro}</p>
      ${blocks}
      <p style="color:#999;font-size:12px;">${m.footer}</p>
    `;
  return { subject: m.subject, bodyHtml };
}

export interface OwnerReportSweepDeps {
  now(): Date;
  /** USD ceiling for ALL commentary generated in one run. */
  runBudgetUsd: number;
  listAgents(): Promise<OwnerReportAgent[]>;
  loadStats(
    userId: string,
    listing: OwnerReportListing,
    window: { since: Date; until: Date; locale: string | null; timezone: string },
  ): Promise<OwnerReportStats>;
  /** Insert the (listing, period) row. false = already generated this week. */
  claimReport(
    userId: string,
    listingId: string,
    periodKey: string,
    stats: OwnerReportStats,
  ): Promise<boolean>;
  saveCommentary(
    listingId: string,
    periodKey: string,
    commentary: string | null,
    costUsd: number,
  ): Promise<void>;
  generateCommentary(
    stats: OwnerReportStats,
    locale: string,
  ): Promise<{ commentary: string | null; costUsd: number }>;
  sendEmail(args: {
    to: string;
    userId: string;
    locale: string | null;
    subject: string;
    bodyHtml: string;
  }): Promise<{ sent: boolean }>;
  appUrl: string;
}

export async function runOwnerReportSweep(
  deps: OwnerReportSweepDeps,
): Promise<{ sent: number; listings: number; costUsd: number }> {
  const now = deps.now();
  let sent = 0;
  let listingCount = 0;
  let costUsd = 0;

  for (const agent of await deps.listAgents()) {
    try {
      const parts = zonedParts(now, agent.timezone);
      if (parts.hour !== OWNER_REPORT_HOUR) continue;
      const weekStart = localWeekStart(now, agent.timezone);
      if (weekStart !== parts.dateStr) continue; // agent-local Monday only

      const since = new Date(now.getTime() - WEEK_MS);
      const rendered: RenderedReport[] = [];

      for (const listing of agent.listings) {
        const stats = await deps.loadStats(agent.userId, listing, {
          since,
          until: now,
          locale: agent.locale,
          timezone: agent.timezone,
        });
        // Silence rule: a dead week is not worth an owner's attention and is
        // certainly not worth an LLM call.
        if (stats.views === 0 && stats.enquiries === 0 && stats.viewingsBooked === 0) {
          continue;
        }
        if (!(await deps.claimReport(agent.userId, listing.listingId, weekStart, stats))) {
          continue;
        }
        listingCount++;
        let commentary: string | null = null;
        let reportCost = 0;
        if (
          rendered.length < OWNER_REPORT_MAX_COMMENTARIES &&
          costUsd < deps.runBudgetUsd
        ) {
          const gen = await deps.generateCommentary(stats, normalizeLocale(agent.locale));
          costUsd += gen.costUsd;
          reportCost = gen.costUsd;
          commentary = gen.commentary;
        }
        await deps.saveCommentary(listing.listingId, weekStart, commentary, reportCost);
        rendered.push({ stats, commentary });
      }

      if (rendered.length === 0) continue;
      const mail = formatOwnerReportEmail({
        locale: agent.locale,
        agentName: agent.agentName,
        reports: rendered,
      });
      const res = await deps.sendEmail({
        to: agent.email,
        userId: agent.userId,
        locale: agent.locale,
        subject: mail.subject,
        bodyHtml: mail.bodyHtml,
      });
      if (res.sent) sent++;
    } catch (err) {
      console.error('[owner-report] failed for', agent.userId, err);
    }
  }
  return { sent, listings: listingCount, costUsd };
}

async function listAgents(): Promise<OwnerReportAgent[]> {
  const rows = await db
    .select({
      userId: listings.userId,
      listingId: listings.id,
      label: sql<string>`COALESCE(${listings.addressPublicPart}, ${listings.addressFull})`,
      email: users.email,
      locale: users.locale,
      timezone: agentProfile.timezone,
      agentName: agentProfile.displayName,
    })
    .from(listings)
    .innerJoin(users, eq(users.id, listings.userId))
    .innerJoin(agentProfile, eq(agentProfile.userId, listings.userId))
    .where(
      and(
        eq(listings.ownerReportEnabled, true),
        // The Reports page only lists these, so only these can be switched off.
        eq(listings.status, 'active'),
        eq(listings.isSample, false),
        isNotNull(agentProfile.timezone),
      ),
    )
    .orderBy(desc(listings.createdAt), listings.id);

  const byUser = new Map<string, OwnerReportAgent>();
  for (const r of rows) {
    if (!r.timezone) continue;
    const existing = byUser.get(r.userId);
    if (existing) {
      existing.listings.push({ listingId: r.listingId, label: r.label });
      continue;
    }
    byUser.set(r.userId, {
      userId: r.userId,
      email: r.email,
      locale: r.locale ?? null,
      timezone: r.timezone,
      agentName: r.agentName,
      listings: [{ listingId: r.listingId, label: r.label }],
    });
  }
  return [...byUser.values()];
}

/** Human week label in the agent's own locale, e.g. "20 to 26 July". */
function periodLabel(since: Date, until: Date, locale: Locale): string {
  const fmt = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' });
  return `${fmt.format(since)} / ${fmt.format(new Date(until.getTime() - 1))}`;
}

export function makeDefaultOwnerReportDeps(): OwnerReportSweepDeps {
  return {
    now: () => new Date(),
    runBudgetUsd: Number(process.env.OWNER_REPORT_RUN_BUDGET_USD ?? '1') || 1,
    listAgents,
    loadStats: async (_userId, listing, window) => {
      const [viewsRow] = await db
        .select({ c: sql<number>`count(*)::int` })
        .from(listingEvents)
        .where(
          and(
            eq(listingEvents.listingId, listing.listingId),
            eq(listingEvents.kind, 'view'),
            gte(listingEvents.occurredAt, window.since),
            lt(listingEvents.occurredAt, window.until),
          ),
        );
      // Whoever in the team handled the buyer or the visit.
      const sinceIso = window.since.toISOString();
      const untilIso = window.until.toISOString();
      const [enquiryRow] = await db
        .select({
          enquiries: sql<number>`count(*)::int`,
          answered: sql<number>`count(*) FILTER (WHERE (
            SELECT count(*) FROM messages m2
            WHERE m2.conversation_id = conversations.id
              AND ${messageKindIn(['ai'], 'm2')}
              AND ${messageDeliveredSql('m2')}
              AND m2.created_at >= ${sinceIso}::timestamptz AND m2.created_at < ${untilIso}::timestamptz
          ) > 0)::int`,
        })
        .from(conversations)
        .where(
          and(
            eq(conversations.listingId, listing.listingId),
            eq(conversations.isDemo, false),
            eq(conversations.pendingContact, false),
            sql`EXISTS (
              SELECT 1 FROM messages m1
              WHERE m1.conversation_id = conversations.id
                AND m1.direction = 'in'
                AND m1.created_at >= ${sinceIso}::timestamptz AND m1.created_at < ${untilIso}::timestamptz
            )`,
          ),
        );
      const [viewingRow] = await db
        .select({ c: sql<number>`count(*)::int` })
        .from(viewings)
        .where(
          and(
            eq(viewings.listingId, listing.listingId),
            inArray(viewings.status, BOOKED_VIEWING),
            gte(viewings.createdAt, window.since),
            lt(viewings.createdAt, window.until),
          ),
        );
      return {
        listingLabel: listing.label,
        views: viewsRow?.c ?? 0,
        enquiries: enquiryRow?.enquiries ?? 0,
        answeredByAssistant: enquiryRow?.answered ?? 0,
        viewingsBooked: viewingRow?.c ?? 0,
        periodLabel: periodLabel(window.since, window.until, normalizeLocale(window.locale)),
      };
    },
    claimReport: async (userId, listingId, periodKey, stats) => {
      const rows = await db
        .insert(ownerReports)
        .values({
          userId,
          listingId,
          periodKey,
          stats: {
            views: stats.views,
            enquiries: stats.enquiries,
            answeredByAssistant: stats.answeredByAssistant,
            viewingsBooked: stats.viewingsBooked,
            listingLabel: stats.listingLabel,
          },
        })
        .onConflictDoNothing({
          target: [ownerReports.listingId, ownerReports.periodKey],
        })
        .returning({ id: ownerReports.id });
      return rows.length > 0;
    },
    saveCommentary: async (listingId, periodKey, commentary, costUsd) => {
      await db
        .update(ownerReports)
        .set({ commentary, costUsd: costUsd.toFixed(6) })
        .where(
          and(eq(ownerReports.listingId, listingId), eq(ownerReports.periodKey, periodKey)),
        );
    },
    generateCommentary: async (stats, locale) => {
      const llm = await createLlmClientAsync('chat', {
        ...(process.env.OWNER_REPORT_MODEL
          ? { model: process.env.OWNER_REPORT_MODEL }
          : {}),
      });
      if (!llm) return { commentary: null, costUsd: 0 };
      const res = await generateOwnerReportCommentary(llm, { stats, locale });
      return { commentary: res.commentary, costUsd: res.costUsd };
    },
    sendEmail: async (args) => sendComposedEmail({ ...args, promotional: false }),
    appUrl: liveAppUrl(),
  };
}
