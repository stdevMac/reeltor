import { and, asc, count, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { needsAgentSql,
  DEFAULT_BUSINESS_HOURS,
  actorRecordPredicate,
  aggregateRecordPredicate,
  visibleConversationsPredicate,
  visibleLeadsPredicate,
  agentProfile,
  conversations,
  db,
  leads,
  listings,
  loadFirstResponseSamples,
  loadHandledWithoutYou,
  messages,
  parseBusinessHours,
  resolveWorkspaceScope,
  summarizeSpeedToLead,
  viewings,
  type HandledWithoutYou,
  type Listing,
  type SpeedToLead,
} from '@reeltor/db';
import {
  messageKindSql,
  visibleMessageSql,
  type MessageKind,
} from '@reeltor/db/message-kind';
import { localDayRange } from './day-range';
import { extractEscalationAsk } from './inbox-format';
import { HOT_THRESHOLD_MS } from './lead-temperature';

export interface DashboardMetric {
  activeListings: number;
  awaitingReplyThreads: number;
  hotLeads: number;
  confirmedViewings: number;
  weekBookedViewings: number;
  weekNewLeads: number;
}

export interface ActivityConversation {
  id: string;
  buyerJid: string;
  // UX-REVIEW-2026-05-23 M4 — `buyerName` is what we display when it's
  // set; the raw JID is only the fallback. Pulled into the dashboard
  // shape so the dashboard component doesn't re-query the table.
  buyerName: string | null;
  listingTitle: string | null;
  lastMessagePreview: string | null;
  lastMessageAt: Date | null;
  // Sorting signal — true when the conversation is currently waiting on
  // the agent. The dashboard renders these first so the row is a triage
  // queue, not just "newest".
  awaitingReply: boolean;
  /** The assistant answers this one. */
  automatic: boolean;
  isDemo: boolean;
}

export interface DashboardRecent {
  conversations: ActivityConversation[];
  listings: Listing[];
  /** The newest listing the user can make posts and videos for. */
  ownListingId: string | null;
}

export interface TodayViewing {
  id: string;
  startAt: Date;
  buyerName: string | null;
  status: string;
  listingId: string | null;
  conversationId: string | null;
  listingLabel: string | null;
}

export interface DashboardToday {
  viewings: TodayViewing[];
  overnightLeads: number;
  overnightMessages: number;
}

export interface DashboardData {
  metrics: DashboardMetric;
  recent: DashboardRecent;
  hasListings: boolean;
  today: DashboardToday;
  valueProof: { speed: SpeedToLead; stats: HandledWithoutYou };
}

export async function getDashboardData(
  userId: string,
  timezone?: string | null,
): Promise<DashboardData> {
  const scope = await resolveWorkspaceScope(userId);
  const [visibleLeads, visibleConversations, visibleViewings] = await Promise.all([
    visibleLeadsPredicate(scope),
    visibleConversationsPredicate(scope),
    visibleConversationsPredicate(scope, viewings),
  ]);
  // HOT window is imported from lib/lead-temperature.ts (48h) so the
  // dashboard counter and the /app/leads row pill can never disagree.
  const hotCutoff = new Date(Date.now() - HOT_THRESHOLD_MS);
  const weekStart = new Date(Date.now() - 7 * 86_400_000);
  const { start: dayStart, end: dayEnd } = localDayRange(timezone ?? 'UTC');
  const windowEnd = new Date();
  const windowStart = new Date(windowEnd.getTime() - 7 * 24 * 60 * 60 * 1000);

  const [
    activeListingsResult,
    awaitingReplyResult,
    hotLeadsResult,
    recentConversations,
    recentListings,
    ownListingRows,
    totalListingsResult,
    todayViewingsResult,
    overnightLeadsResult,
    overnightMessagesResult,
    confirmedViewingsResult,
    weekBookedViewingsResult,
    weekNewLeadsResult,
    profileRowResult,
    samples,
  ] = await Promise.all([
    db
      .select({ value: count() })
      .from(listings)
      // Exclude the seeded EJEMPLO sample so the "active properties" stat
      // agrees with the activation checklist (status='active' + isSample=false)
      // and the public profile — a user with only the demo has 0 real
      // properties everywhere, not "1 active" here and "create your first"
      // there. (R10)
      .where(
        and(
          aggregateRecordPredicate(scope, listings),
          eq(listings.status, 'active'),
          eq(listings.isSample, false),
        ),
      ),
    db
      .select({ value: count() })
      .from(conversations)
      .where(
        and(
          visibleConversations,
          // Anonymous web sessions stay invisible until identified; never let
          // a pending web thread inflate the awaiting-reply counter.
          eq(conversations.pendingContact, false),
          needsAgentSql(),
        ),
      ),
    db
      .select({ value: count() })
      .from(leads)
      .where(
        and(
          visibleLeads,
          isNull(leads.mergedIntoLeadId),
          gte(leads.lastMessageAt, hotCutoff),
        ),
      ),
    // Triage-ordered recent conversations: anything waiting for the agent
    // floats to the top regardless of last_message_at; otherwise the
    // existing newest-first behaviour applies. The Postgres boolean
    // expression sorts TRUE > FALSE under DESC.
    db
      .select({
        id: conversations.id,
        buyerJid: conversations.buyerJid,
        buyerName: conversations.buyerName,
        mode: conversations.mode,
        isDemo: conversations.isDemo,
        awaitingReply: needsAgentSql(),
        listingName: listings.title,
        listingTitleFull: listings.addressFull,
        listingTitlePublic: listings.addressPublicPart,
        lastMessageAt: conversations.lastMessageAt,
        lastMessagePreview: sql<
          string | null
        >`(SELECT ${messages.bodyText} FROM ${messages} WHERE ${messages.conversationId} = ${conversations.id} AND ${visibleMessageSql()} ORDER BY ${messages.createdAt} DESC LIMIT 1)`,
        lastMessageKind: sql<
          MessageKind | null
        >`(SELECT ${messageKindSql()} FROM ${messages} WHERE ${messages.conversationId} = ${conversations.id} AND ${visibleMessageSql()} ORDER BY ${messages.createdAt} DESC LIMIT 1)`,
      })
      .from(conversations)
      .leftJoin(listings, eq(listings.id, conversations.listingId))
      // Anonymous web sessions stay invisible until identified; never surface a
      // pending web thread (preview + transcript link) in recent activity.
      .where(
        and(
          visibleConversations,
          eq(conversations.pendingContact, false),
        ),
      )
      .orderBy(
        sql`${needsAgentSql()} DESC`,
        desc(conversations.lastMessageAt),
      )
      .limit(5),
    db
      .select()
      .from(listings)
      // Exclude the onboarding sample so "Recent listings" matches the ACTIVE
      // LISTINGS count below (which already filters isSample=false). Otherwise
      // the sample shows as "Active" while the metric reads one fewer.
      .where(
        and(
          aggregateRecordPredicate(scope, listings),
          eq(listings.isSample, false),
        ),
      )
      .orderBy(desc(listings.createdAt))
      .limit(3),
    // Posts and videos can only be made for your own listing.
    db
      .select({ id: listings.id })
      .from(listings)
      .where(
        and(actorRecordPredicate(scope, listings), eq(listings.isSample, false)),
      )
      .orderBy(desc(listings.createdAt))
      .limit(1),
    db
      .select({ value: count() })
      .from(listings)
      .where(
        and(
          aggregateRecordPredicate(scope, listings),
          eq(listings.isSample, false),
        ),
      ),
    db
      .select({
        id: viewings.id,
        startAt: viewings.startAt,
        buyerName: viewings.buyerName,
        status: viewings.status,
        listingId: viewings.listingId,
        // Null when the thread is a teammate's and this user may not open it.
        conversationId: conversations.id,
        listingLabel: sql<string | null>`COALESCE(${listings.title}, ${listings.addressPublicPart}, ${listings.addressFull})`,
      })
      .from(viewings)
      .leftJoin(listings, eq(listings.id, viewings.listingId))
      .leftJoin(
        conversations,
        and(eq(conversations.id, viewings.conversationId), visibleConversations),
      )
      .where(
        and(
          visibleViewings,
          inArray(viewings.status, ['pending', 'confirmed']),
          gte(viewings.startAt, dayStart),
          lt(viewings.startAt, dayEnd),
        ),
      )
      .orderBy(asc(viewings.startAt)),
    db
      .select({ value: count() })
      .from(leads)
      .where(
        and(
          visibleLeads,
          isNull(leads.mergedIntoLeadId),
          gte(leads.createdAt, dayStart),
        ),
      ),
    db
      .select({ value: count() })
      .from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .where(
        and(
          visibleConversations,
          eq(conversations.pendingContact, false),
          eq(messages.direction, 'in'),
          gte(messages.createdAt, dayStart),
        ),
      ),
    db
      .select({ value: count() })
      .from(viewings)
      .where(
        and(
          visibleViewings,
          eq(viewings.status, 'confirmed'),
        ),
      ),
    db
      .select({ value: count() })
      .from(viewings)
      .where(
        and(
          visibleViewings,
          inArray(viewings.status, ['pending', 'confirmed']),
          gte(viewings.startAt, weekStart),
        ),
      ),
    db
      .select({ value: count() })
      .from(leads)
      .where(
        and(
          visibleLeads,
          isNull(leads.mergedIntoLeadId),
          gte(leads.createdAt, weekStart),
        ),
      ),
    db
      .select({ businessHours: agentProfile.businessHours })
      .from(agentProfile)
      .where(eq(agentProfile.userId, userId))
      .limit(1),
    loadFirstResponseSamples(userId, { since: windowStart }),
  ]);

  // A sample-only account is treated as empty so the "no real listings yet"
  // onboarding/empty state matches the activeListings metric (which also
  // excludes isSample=true). 0 real + 1 sample → hasListings=false.
  const hasListings = (totalListingsResult[0]?.value ?? 0) > 0;

  const [profileRow] = profileRowResult;
  const stats = await loadHandledWithoutYou(userId, {
    since: windowStart,
    until: windowEnd,
    timezone: timezone ?? null,
    businessHours: parseBusinessHours(profileRow?.businessHours) ?? DEFAULT_BUSINESS_HOURS,
  });

  return {
    metrics: {
      activeListings: activeListingsResult[0]?.value ?? 0,
      awaitingReplyThreads: awaitingReplyResult[0]?.value ?? 0,
      hotLeads: hotLeadsResult[0]?.value ?? 0,
      confirmedViewings: confirmedViewingsResult[0]?.value ?? 0,
      weekBookedViewings: weekBookedViewingsResult[0]?.value ?? 0,
      weekNewLeads: weekNewLeadsResult[0]?.value ?? 0,
    },
    recent: {
      conversations: recentConversations.map((r) => ({
        id: r.id,
        buyerJid: r.buyerJid,
        buyerName: r.buyerName,
        listingTitle: r.listingName ?? r.listingTitlePublic ?? r.listingTitleFull,
        // An alert is stored with its reply code and links.
        lastMessagePreview:
          r.lastMessageKind === 'agent_alert' && r.lastMessagePreview
            ? extractEscalationAsk(r.lastMessagePreview)
            : r.lastMessagePreview,
        lastMessageAt: r.lastMessageAt,
        awaitingReply: r.awaitingReply === true,
        automatic: r.mode === 'auto',
        isDemo: r.isDemo,
      })),
      listings: recentListings,
      ownListingId: ownListingRows[0]?.id ?? null,
    },
    hasListings,
    today: {
      viewings: todayViewingsResult.map((v) => ({
        id: v.id,
        startAt: v.startAt,
        buyerName: v.buyerName,
        status: v.status,
        listingId: v.listingId,
        conversationId: v.conversationId,
        listingLabel: v.listingLabel,
      })),
      overnightLeads: overnightLeadsResult[0]?.value ?? 0,
      overnightMessages: overnightMessagesResult[0]?.value ?? 0,
    },
    valueProof: { speed: summarizeSpeedToLead(samples), stats },
  };
}

// `total leads` is used in tests + future dashboard rows. Pulled out so the
// query is reusable.
export async function countLeads(userId: string): Promise<number> {
  const scope = await resolveWorkspaceScope(userId);
  const [row] = await db
    .select({ value: count() })
    .from(leads)
    .where(and(await visibleLeadsPredicate(scope), isNull(leads.mergedIntoLeadId)));
  return row?.value ?? 0;
}
