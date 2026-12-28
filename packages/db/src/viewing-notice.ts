import { eq } from 'drizzle-orm';
import { db } from './client';
import { agentProfile, listings, users, viewings } from './schema';

/** What an email to the agent of a visit says. Null once the visit is gone. */
export async function loadViewingNotice(viewingId: string) {
  const [row] = await db
    .select({
      email: users.email,
      agentName: users.name,
      locale: users.locale,
      timezone: agentProfile.timezone,
      buyerName: viewings.buyerName,
      listingLabel: listings.addressPublicPart,
      startAt: viewings.startAt,
    })
    .from(viewings)
    .innerJoin(users, eq(users.id, viewings.userId))
    .leftJoin(agentProfile, eq(agentProfile.userId, viewings.userId))
    .leftJoin(listings, eq(listings.id, viewings.listingId))
    .where(eq(viewings.id, viewingId))
    .limit(1);
  return row ?? null;
}
