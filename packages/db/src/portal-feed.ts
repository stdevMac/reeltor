/**
 * Storage for the outbound portal feed: the per-agent on/off switch and a
 * bounded log of portal pulls.
 *
 * Deliberately portal-agnostic: `portalId` is an opaque string supplied by
 * PortalFeedRegistry. Nothing in this module knows any portal name, so adding
 * a portal never touches the database layer.
 */
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from './client';
import { agentProfile, portalFeedPulls, type PortalFeedPull } from './schema';

export interface PortalFeedSettings {
  userId: string;
  slug: string;
  enabled: boolean;
}

/** Resolve the feed owner by their CANONICAL public slug. */
export async function getPortalFeedSettings(
  slug: string,
): Promise<PortalFeedSettings | null> {
  const [row] = await db
    .select({
      userId: agentProfile.userId,
      slug: agentProfile.slug,
      enabled: agentProfile.portalFeedEnabled,
    })
    .from(agentProfile)
    .where(eq(agentProfile.slug, slug))
    .limit(1);
  return row ?? null;
}

export async function setPortalFeedEnabled(
  userId: string,
  enabled: boolean,
): Promise<void> {
  await db
    .update(agentProfile)
    .set({ portalFeedEnabled: enabled })
    .where(eq(agentProfile.userId, userId));
}

export interface RecordPortalFeedPullInput {
  userId: string;
  portalId: string;
  listingCount: number;
  rejectedCount: number;
  statusCode: number;
  userAgent: string | null;
  at?: Date;
}

/** Truncate to the UTC minute so repeat pulls collapse onto one row. */
function minuteBucket(at: Date): Date {
  const d = new Date(at);
  d.setUTCSeconds(0, 0);
  return d;
}

export async function recordPortalFeedPull(
  input: RecordPortalFeedPullInput,
): Promise<void> {
  const at = input.at ?? new Date();
  await db
    .insert(portalFeedPulls)
    .values({
      userId: input.userId,
      portalId: input.portalId,
      minuteBucket: minuteBucket(at),
      pullCount: 1,
      listingCount: input.listingCount,
      rejectedCount: input.rejectedCount,
      statusCode: input.statusCode,
      // Bounded: a crawler UA header is attacker-controlled free text.
      userAgent: input.userAgent ? input.userAgent.slice(0, 200) : null,
      lastPulledAt: at,
    })
    .onConflictDoUpdate({
      target: [
        portalFeedPulls.userId,
        portalFeedPulls.portalId,
        portalFeedPulls.minuteBucket,
      ],
      set: {
        pullCount: sql`${portalFeedPulls.pullCount} + 1`,
        listingCount: input.listingCount,
        rejectedCount: input.rejectedCount,
        statusCode: input.statusCode,
        lastPulledAt: at,
      },
    });
}

export async function listRecentPortalFeedPulls(
  userId: string,
  limit = 20,
): Promise<PortalFeedPull[]> {
  return db
    .select()
    .from(portalFeedPulls)
    .where(eq(portalFeedPulls.userId, userId))
    .orderBy(desc(portalFeedPulls.lastPulledAt))
    .limit(limit);
}

/** Most recent pull per portal, for the health page's "last pulled" column. */
export async function lastPullByPortal(
  userId: string,
): Promise<Record<string, Date>> {
  const rows = await db
    .selectDistinctOn([portalFeedPulls.portalId], {
      portalId: portalFeedPulls.portalId,
      lastPulledAt: portalFeedPulls.lastPulledAt,
    })
    .from(portalFeedPulls)
    .where(and(eq(portalFeedPulls.userId, userId)))
    .orderBy(portalFeedPulls.portalId, desc(portalFeedPulls.lastPulledAt));
  const out: Record<string, Date> = {};
  for (const r of rows) out[r.portalId] = r.lastPulledAt;
  return out;
}
