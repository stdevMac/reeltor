import { eq } from 'drizzle-orm';
import {
  agentProfile,
  conversations,
  db,
  insertOutbox,
  listings,
  users,
  videos,
} from '@reeltor/db';
import { cancelViewingsForListing } from '@reeltor/scheduling';

/** Cancel future holds/bookings on a listing and enqueue notify + calendar. */
export async function cancelListingViewingsAndNotify(args: {
  userId: string;
  listingId: string;
}): Promise<void> {
  await db.transaction(async (tx) => {
    const cancelled = await cancelViewingsForListing(
      args.userId,
      args.listingId,
      new Date(),
      tx,
    );
    if (cancelled.length === 0) return;
    const [profile] = await tx
      .select({ timezone: agentProfile.timezone })
      .from(agentProfile)
      .where(eq(agentProfile.userId, args.userId))
      .limit(1);
    const [listing] = await tx
      .select({ label: listings.addressPublicPart })
      .from(listings)
      .where(eq(listings.id, args.listingId))
      .limit(1);
    const [owner] = await tx
      .select({ locale: users.locale })
      .from(users)
      .where(eq(users.id, args.userId))
      .limit(1);
    for (const viewing of cancelled) {
      const [convo] = viewing.conversationId
        ? await tx
            .select({ buyerLocale: conversations.buyerLocale })
            .from(conversations)
            .where(eq(conversations.id, viewing.conversationId))
            .limit(1)
        : [{ buyerLocale: null as string | null }];
      await insertOutbox(tx, {
        topic: 'viewing-notification',
        dedupeKey: `viewing-decision_${viewing.id}_cancelled`,
        payload: {
          notification: {
            kind: 'buyer_decision',
            userId: args.userId,
            viewingId: viewing.id,
            buyerJid: viewing.buyerJid,
            conversationId: viewing.conversationId,
            listingId: args.listingId,
            decision: 'cancelled',
            cancelReason: 'listing_unavailable',
            startAtIso: viewing.startAt.toISOString(),
            listingLabel: listing?.label?.trim() || null,
            agentTimezone: profile?.timezone ?? null,
            locale: owner?.locale ?? null,
            buyerLocale: convo?.buyerLocale ?? null,
          },
        },
      });
      await insertOutbox(tx, {
        topic: 'viewing-reminder-cancel',
        dedupeKey: `viewing-reminder-cancel_${viewing.id}`,
        payload: { viewingId: viewing.id },
      });
      await insertOutbox(tx, {
        topic: 'calendar-event-sync',
        dedupeKey: `calendar-event-sync_${viewing.id}_cancelled`,
        payload: { viewingId: viewing.id },
      });
    }
  });
}

export async function publicSlugsForListing(
  listingId: string,
): Promise<string[]> {
  const rows = await db
    .select({ publicSlug: videos.publicSlug })
    .from(videos)
    .where(eq(videos.listingId, listingId));
  return rows.map((v) => v.publicSlug).filter((s): s is string => !!s);
}
