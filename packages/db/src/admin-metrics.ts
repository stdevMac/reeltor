import { sql } from 'drizzle-orm';
import { db } from './client';
import { visibleMessageSql } from './message-kind';
import {
  conversations,
  leads,
  listings,
  marketingPosts,
  messages,
  users,
  videos,
  viewings,
  whatsappSessions,
} from './schema';
import type { WhatsappPairing } from './whatsapp-pairing';
import { loadWhatsappPairings } from './whatsapp-session-state';

export interface CommandCenterMetrics {
  since: Date | null;
  users: { total: number; newInWindow: number; demo: number };
  listings: {
    total: number;
    newInWindow: number;
    active: number;
    draft: number;
    published: number;
    samples: number;
  };
  videos: {
    total: number;
    newInWindow: number;
    queued: number;
    processing: number;
    ready: number;
    failed: number;
    failedInWindow: number;
    stuck: number;
  };
  conversations: {
    total: number;
    newInWindow: number;
    whatsapp: number;
    web: number;
    pendingContact: number;
    awaitingOperator: number;
  };
  messages: {
    inWindow: number;
    inboundInWindow: number;
    outboundInWindow: number;
  };
  leads: { total: number; newInWindow: number; qualified: number };
  marketing: {
    total: number;
    inWindow: number;
    ready: number;
    scheduled: number;
    published: number;
    archived: number;
  };
  viewings: {
    total: number;
    newInWindow: number;
    pending: number;
    confirmed: number;
    upcomingConfirmed: number;
    expired: number;
    cancelled: number;
  };
  whatsapp: {
    paired: number;
    connected: number;
    disconnected: number;
    neverConnected: number;
  };
}

function n(value: number | string | null | undefined): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Number(value) || 0;
  return 0;
}

export async function queryCommandCenterMetrics(args?: {
  since?: Date;
  stuckVideoMinutes?: number;
}): Promise<CommandCenterMetrics> {
  const since = args?.since ?? null;
  const stuckCutoff = new Date(
    Date.now() - (args?.stuckVideoMinutes ?? 15) * 60_000,
  );
  const now = new Date();
  const sinceExpr = since ? sql`${since.toISOString()}::timestamptz` : null;
  const stuckCutoffExpr = sql`${stuckCutoff.toISOString()}::timestamptz`;
  const nowExpr = sql`${now.toISOString()}::timestamptz`;

  const [
    userRows,
    listingRows,
    videoRows,
    conversationRows,
    messageRows,
    leadRows,
    marketingRows,
    viewingRows,
    whatsapp,
  ] = await Promise.all([
    db
      .select({
        total: sql<number>`COUNT(*)::int`,
        newInWindow: since
          ? sql<number>`COUNT(*) FILTER (WHERE ${users.createdAt} >= ${sinceExpr})::int`
          : sql<number>`COUNT(*)::int`,
        demo: sql<number>`COUNT(*) FILTER (WHERE ${users.isDemo} = true)::int`,
      })
      .from(users),
    db
      .select({
        total: sql<number>`COUNT(*)::int`,
        newInWindow: since
          ? sql<number>`COUNT(*) FILTER (WHERE ${listings.createdAt} >= ${sinceExpr})::int`
          : sql<number>`COUNT(*)::int`,
        active: sql<number>`COUNT(*) FILTER (WHERE ${listings.status} = 'active')::int`,
        draft: sql<number>`COUNT(*) FILTER (WHERE ${listings.status} = 'draft')::int`,
        published: sql<number>`COUNT(*) FILTER (WHERE ${listings.isPublished} = true)::int`,
        samples: sql<number>`COUNT(*) FILTER (WHERE ${listings.isSample} = true)::int`,
      })
      .from(listings),
    db
      .select({
        total: sql<number>`COUNT(*)::int`,
        newInWindow: since
          ? sql<number>`COUNT(*) FILTER (WHERE ${videos.createdAt} >= ${sinceExpr})::int`
          : sql<number>`COUNT(*)::int`,
        queued: sql<number>`COUNT(*) FILTER (WHERE ${videos.status} = 'queued')::int`,
        processing: sql<number>`COUNT(*) FILTER (WHERE ${videos.status} = 'processing')::int`,
        ready: sql<number>`COUNT(*) FILTER (WHERE ${videos.status} = 'ready')::int`,
        failed: sql<number>`COUNT(*) FILTER (WHERE ${videos.status} = 'failed')::int`,
        failedInWindow: since
          ? sql<number>`COUNT(*) FILTER (WHERE ${videos.status} = 'failed' AND ${videos.createdAt} >= ${sinceExpr})::int`
          : sql<number>`COUNT(*) FILTER (WHERE ${videos.status} = 'failed')::int`,
        stuck: sql<number>`COUNT(*) FILTER (WHERE ${videos.status} IN ('queued', 'processing') AND ${videos.createdAt} < ${stuckCutoffExpr})::int`,
      })
      .from(videos),
    db
      .select({
        total: sql<number>`COUNT(*)::int`,
        newInWindow: since
          ? sql<number>`COUNT(*) FILTER (WHERE ${conversations.createdAt} >= ${sinceExpr})::int`
          : sql<number>`COUNT(*)::int`,
        whatsapp: sql<number>`COUNT(*) FILTER (WHERE ${conversations.channel} = 'whatsapp')::int`,
        web: sql<number>`COUNT(*) FILTER (WHERE ${conversations.channel} = 'web')::int`,
        pendingContact: sql<number>`COUNT(*) FILTER (WHERE ${conversations.pendingContact} = true)::int`,
        awaitingOperator: sql<number>`COUNT(*) FILTER (WHERE ${conversations.mode} IN ('awaiting_agent', 'escalated', 'reply_pending_approval'))::int`,
      })
      .from(conversations),
    db
      .select({
        inWindow: since
          ? sql<number>`COUNT(*) FILTER (WHERE ${messages.createdAt} >= ${sinceExpr})::int`
          : sql<number>`COUNT(*)::int`,
        inboundInWindow: since
          ? sql<number>`COUNT(*) FILTER (WHERE ${messages.createdAt} >= ${sinceExpr} AND ${messages.direction} = 'in')::int`
          : sql<number>`COUNT(*) FILTER (WHERE ${messages.direction} = 'in')::int`,
        outboundInWindow: since
          ? sql<number>`COUNT(*) FILTER (WHERE ${messages.createdAt} >= ${sinceExpr} AND ${messages.direction} IN ('out', 'escalation_out'))::int`
          : sql<number>`COUNT(*) FILTER (WHERE ${messages.direction} IN ('out', 'escalation_out'))::int`,
      })
      .from(messages)
      .where(visibleMessageSql()),
    db
      .select({
        total: sql<number>`COUNT(*)::int`,
        newInWindow: since
          ? sql<number>`COUNT(*) FILTER (WHERE ${leads.createdAt} >= ${sinceExpr})::int`
          : sql<number>`COUNT(*)::int`,
        qualified: sql<number>`COUNT(*) FILTER (WHERE ${leads.state} = 'qualified')::int`,
      })
      .from(leads),
    db
      .select({
        total: sql<number>`COUNT(*)::int`,
        inWindow: since
          ? sql<number>`COUNT(*) FILTER (WHERE ${marketingPosts.createdAt} >= ${sinceExpr})::int`
          : sql<number>`COUNT(*)::int`,
        ready: sql<number>`COUNT(*) FILTER (WHERE ${marketingPosts.status} = 'ready')::int`,
        scheduled: sql<number>`COUNT(*) FILTER (WHERE ${marketingPosts.status} = 'scheduled')::int`,
        published: sql<number>`COUNT(*) FILTER (WHERE ${marketingPosts.status} = 'published')::int`,
        archived: sql<number>`COUNT(*) FILTER (WHERE ${marketingPosts.status} = 'archived')::int`,
      })
      .from(marketingPosts),
    db
      .select({
        total: sql<number>`COUNT(*)::int`,
        newInWindow: since
          ? sql<number>`COUNT(*) FILTER (WHERE ${viewings.createdAt} >= ${sinceExpr})::int`
          : sql<number>`COUNT(*)::int`,
        pending: sql<number>`COUNT(*) FILTER (WHERE ${viewings.status} = 'pending')::int`,
        confirmed: sql<number>`COUNT(*) FILTER (WHERE ${viewings.status} = 'confirmed')::int`,
        upcomingConfirmed: sql<number>`COUNT(*) FILTER (WHERE ${viewings.status} = 'confirmed' AND ${viewings.startAt} >= ${nowExpr})::int`,
        expired: sql<number>`COUNT(*) FILTER (WHERE ${viewings.status} = 'expired')::int`,
        cancelled: sql<number>`COUNT(*) FILTER (WHERE ${viewings.status} = 'cancelled')::int`,
      })
      .from(viewings),
    countWhatsapp(),
  ]);

  const u = userRows[0];
  const l = listingRows[0];
  const v = videoRows[0];
  const c = conversationRows[0];
  const m = messageRows[0];
  const lead = leadRows[0];
  const marketing = marketingRows[0];
  const viewing = viewingRows[0];

  return {
    since,
    users: {
      total: n(u?.total),
      newInWindow: n(u?.newInWindow),
      demo: n(u?.demo),
    },
    listings: {
      total: n(l?.total),
      newInWindow: n(l?.newInWindow),
      active: n(l?.active),
      draft: n(l?.draft),
      published: n(l?.published),
      samples: n(l?.samples),
    },
    videos: {
      total: n(v?.total),
      newInWindow: n(v?.newInWindow),
      queued: n(v?.queued),
      processing: n(v?.processing),
      ready: n(v?.ready),
      failed: n(v?.failed),
      failedInWindow: n(v?.failedInWindow),
      stuck: n(v?.stuck),
    },
    conversations: {
      total: n(c?.total),
      newInWindow: n(c?.newInWindow),
      whatsapp: n(c?.whatsapp),
      web: n(c?.web),
      pendingContact: n(c?.pendingContact),
      awaitingOperator: n(c?.awaitingOperator),
    },
    messages: {
      inWindow: n(m?.inWindow),
      inboundInWindow: n(m?.inboundInWindow),
      outboundInWindow: n(m?.outboundInWindow),
    },
    leads: {
      total: n(lead?.total),
      newInWindow: n(lead?.newInWindow),
      qualified: n(lead?.qualified),
    },
    marketing: {
      total: n(marketing?.total),
      inWindow: n(marketing?.inWindow),
      ready: n(marketing?.ready),
      scheduled: n(marketing?.scheduled),
      published: n(marketing?.published),
      archived: n(marketing?.archived),
    },
    viewings: {
      total: n(viewing?.total),
      newInWindow: n(viewing?.newInWindow),
      pending: n(viewing?.pending),
      confirmed: n(viewing?.confirmed),
      upcomingConfirmed: n(viewing?.upcomingConfirmed),
      expired: n(viewing?.expired),
      cancelled: n(viewing?.cancelled),
    },
    whatsapp,
  };
}

async function countWhatsapp(): Promise<CommandCenterMetrics['whatsapp']> {
  const rows = await db
    .select({ userId: whatsappSessions.userId })
    .from(whatsappSessions);
  const pairings = [
    ...(await loadWhatsappPairings(rows.map((r) => r.userId))).values(),
  ];
  const count = (page: WhatsappPairing['page']) =>
    pairings.filter((p) => p.page === page).length;
  return {
    paired: rows.length,
    connected: count('connected'),
    disconnected: count('disconnected'),
    neverConnected: count('no_session'),
  };
}
