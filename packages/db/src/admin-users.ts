import { sql, eq, and, ilike, desc, or } from 'drizzle-orm';
import { db } from './client';
import {
  conversations,
  leads,
  listings,
  users,
  videos,
  whatsappSessions,
} from './schema';

export interface DirectoryRow {
  id: string;
  email: string;
  role: 'admin' | 'member';
  createdAt: Date;
  counts: {
    listings: number;
    videos: number;
    failedVideos: number;
    conversations: number;
    leads: number;
  };
  whatsapp: {
    paired: boolean;
    connected: boolean;
    lastDisconnectReason: string | null;
  };
}

export interface DirectoryArgs {
  search?: string;
  limit?: number;
  offset?: number;
}

export async function queryUserDirectory(
  args: DirectoryArgs,
): Promise<{ rows: DirectoryRow[]; total: number }> {
  const limit = Math.min(args.limit ?? 50, 200);
  const offset = args.offset ?? 0;
  const conds = [];
  if (args.search) {
    const needle = `%${args.search}%`;
    conds.push(
      or(
        ilike(users.email, needle),
        sql`CAST(${users.id} AS text) ILIKE ${needle}`,
      ),
    );
  }
  const where = conds.length ? and(...conds) : undefined;

  const raw = await db
    .select({
      id: users.id,
      email: users.email,
      role: users.role,
      createdAt: users.createdAt,
      waUserId: whatsappSessions.userId,
      waWorkJid: whatsappSessions.workJid,
      waLastConnectedAt: whatsappSessions.lastConnectedAt,
      waLastDisconnectReason: whatsappSessions.lastDisconnectReason,
      listingsCount: sql<number>`(SELECT COUNT(*)::int FROM ${listings} WHERE ${listings.userId} = ${users.id})`,
      videosCount: sql<number>`(SELECT COUNT(*)::int FROM ${videos} WHERE ${videos.userId} = ${users.id})`,
      failedVideosCount: sql<number>`(SELECT COUNT(*)::int FROM ${videos} WHERE ${videos.userId} = ${users.id} AND ${videos.status} = 'failed')`,
      conversationsCount: sql<number>`(SELECT COUNT(*)::int FROM ${conversations} WHERE ${conversations.userId} = ${users.id})`,
      leadsCount: sql<number>`(SELECT COUNT(*)::int FROM ${leads} WHERE ${leads.userId} = ${users.id})`,
    })
    .from(users)
    .leftJoin(whatsappSessions, eq(whatsappSessions.userId, users.id))
    .where(where)
    .orderBy(desc(users.createdAt))
    .limit(limit)
    .offset(offset);

  const rows: DirectoryRow[] = raw.map((r) => ({
    id: r.id,
    email: r.email,
    role: r.role,
    createdAt: r.createdAt,
    counts: {
      listings: r.listingsCount,
      videos: r.videosCount,
      failedVideos: r.failedVideosCount,
      conversations: r.conversationsCount,
      leads: r.leadsCount,
    },
    whatsapp: {
      paired: Boolean(r.waUserId),
      connected: Boolean(
        r.waWorkJid && r.waLastConnectedAt && !r.waLastDisconnectReason,
      ),
      lastDisconnectReason: r.waLastDisconnectReason,
    },
  }));

  const countRes = await db
    .select({ total: sql<number>`count(DISTINCT ${users.id})::int` })
    .from(users)
    .where(where);
  return { rows, total: countRes[0]?.total ?? 0 };
}
