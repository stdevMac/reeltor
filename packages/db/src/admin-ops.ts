import { and, eq, lt, isNotNull, desc, inArray, gte, sql } from 'drizzle-orm';
import { db } from './client';
import { wroteInAppSql } from './message-kind';
import { loadWhatsappPairings } from './whatsapp-session-state';
import {
  conversations,
  listingImports,
  messages,
  users,
  videos,
  whatsappSessions,
} from './schema';

export interface FailedVideoRow {
  id: string;
  userId: string;
  email: string | null;
  status: string;
  error: string | null;
  createdAt: Date;
}

export async function queryFailedVideos(limit = 50): Promise<FailedVideoRow[]> {
  return db
    .select({
      id: videos.id,
      userId: videos.userId,
      email: users.email,
      status: videos.status,
      error: videos.error,
      createdAt: videos.createdAt,
    })
    .from(videos)
    .leftJoin(users, eq(users.id, videos.userId))
    .where(eq(videos.status, 'failed'))
    .orderBy(desc(videos.createdAt))
    .limit(limit);
}

export async function queryStuckVideos(olderThanMinutes = 15, limit = 50): Promise<FailedVideoRow[]> {
  const cutoff = new Date(Date.now() - olderThanMinutes * 60 * 1000);
  return db
    .select({
      id: videos.id,
      userId: videos.userId,
      email: users.email,
      status: videos.status,
      error: videos.error,
      createdAt: videos.createdAt,
    })
    .from(videos)
    .leftJoin(users, eq(users.id, videos.userId))
    .where(and(inArray(videos.status, ['queued', 'processing']), lt(videos.createdAt, cutoff)))
    .orderBy(desc(videos.createdAt))
    .limit(limit);
}

export interface WaHealthRow {
  userId: string;
  email: string | null;
  lastConnectedAt: Date | null;
  lastDisconnectReason: string | null;
}

export async function queryWhatsappHealth(limit = 100): Promise<WaHealthRow[]> {
  const rows = await db
    .select({
      userId: whatsappSessions.userId,
      email: users.email,
      lastConnectedAt: whatsappSessions.lastConnectedAt,
      lastDisconnectReason: whatsappSessions.lastDisconnectReason,
    })
    .from(whatsappSessions)
    .leftJoin(users, eq(users.id, whatsappSessions.userId))
    .where(isNotNull(whatsappSessions.lastDisconnectReason))
    .limit(limit);
  // Not what the other transport left behind before the switch.
  const pairings = await loadWhatsappPairings(rows.map((r) => r.userId));
  return rows.filter((r) => pairings.get(r.userId)?.page === 'disconnected');
}

export interface WaInboundFreshnessRow {
  userId: string;
  connected: boolean;
  lastInboundAt: Date | null;
}

/**
 * Real WhatsApp health. `queryWhatsappHealth` keys off lastDisconnectReason,
 * which is only written by a MANUAL disconnect, so it reports zero during a real
 * outage. Inbound freshness is the signal that actually moves when Kapso pauses
 * a webhook or a number goes offline.
 *
 * `connected` is what the agent's own page says (whatsappPairing).
 */
export async function queryWhatsappInboundFreshness(
  limit = 200,
): Promise<WaInboundFreshnessRow[]> {
  // whatsapp_sessions.user_id is spelled out below because drizzle renders
  // ${whatsappSessions.userId} unqualified here, which would bind to c.user_id
  // and give every session the newest inbound message of the whole instance.
  const rows = await db
    .select({
      userId: whatsappSessions.userId,
      lastInboundAt: sql<Date | null>`(
        SELECT max(m.created_at)
        FROM ${messages} m
        JOIN ${conversations} c ON c.id = m.conversation_id
        WHERE c.user_id = whatsapp_sessions.user_id
          AND ${wroteInAppSql('m')}
      )`,
    })
    .from(whatsappSessions)
    .limit(limit);
  const pairings = await loadWhatsappPairings(rows.map((r) => r.userId));
  return rows.map((r) => ({
    userId: r.userId,
    connected: pairings.get(r.userId)?.usable ?? false,
    lastInboundAt: r.lastInboundAt ? new Date(r.lastInboundAt) : null,
  }));
}

export interface ImportHealthRow {
  source: string;
  total: number;
  failed: number;
}

/**
 * Per-portal import success over a window. The table has source_url, not a
 * discrete portal column, so group by hostname extracted from the URL.
 */
export async function queryImportHealth(sinceMs = 86_400_000): Promise<ImportHealthRow[]> {
  const since = new Date(Date.now() - sinceMs);
  const rows = await db
    .select({
      source: sql<string>`coalesce(nullif(split_part(split_part(${listingImports.sourceUrl}, '://', 2), '/', 1), ''), 'unknown')`,
      total: sql<number>`count(*)::int`,
      failed: sql<number>`count(*) FILTER (WHERE ${listingImports.status} = 'failed')::int`,
    })
    .from(listingImports)
    .where(gte(listingImports.createdAt, since))
    .groupBy(
      sql`coalesce(nullif(split_part(split_part(${listingImports.sourceUrl}, '://', 2), '/', 1), ''), 'unknown')`,
    );
  return rows;
}

export interface VideoOutcomeCounts {
  total: number;
  failed: number;
}

export async function queryVideoOutcomes(sinceMs = 86_400_000): Promise<VideoOutcomeCounts> {
  const since = new Date(Date.now() - sinceMs);
  const [row] = await db
    .select({
      total: sql<number>`count(*)::int`,
      failed: sql<number>`count(*) FILTER (WHERE ${videos.status} = 'failed')::int`,
    })
    .from(videos)
    .where(gte(videos.createdAt, since));
  return { total: row?.total ?? 0, failed: row?.failed ?? 0 };
}
