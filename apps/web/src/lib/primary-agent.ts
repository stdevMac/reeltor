import { asc, eq } from 'drizzle-orm';
import { agentProfile, db, getSettings } from '@reeltor/db';

/**
 * Agent that owns instance-wide inbound channels (the shared Telegram bot, the
 * configured Meta number before anyone pairs it). Follows the worker, which
 * gives PRIMARY_AGENT the shared inbound; otherwise the oldest profile.
 */
export async function resolvePrimaryAgentUserId(): Promise<string | null> {
  const { PRIMARY_AGENT } = await getSettings(['PRIMARY_AGENT']);
  const slug = PRIMARY_AGENT?.trim();
  if (slug) {
    const [primary] = await db
      .select({ userId: agentProfile.userId })
      .from(agentProfile)
      .where(eq(agentProfile.slug, slug))
      .limit(1);
    if (primary) return primary.userId;
  }
  const [oldest] = await db
    .select({ userId: agentProfile.userId })
    .from(agentProfile)
    .orderBy(asc(agentProfile.createdAt))
    .limit(1);
  return oldest?.userId ?? null;
}
