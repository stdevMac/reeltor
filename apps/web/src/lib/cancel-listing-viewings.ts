import { eq } from 'drizzle-orm';
import {
  agentProfile,
  conversations,
  db,
  insertOutbox,
  listings,
  lockBuyers,
  users,
  videos,
  type JobOutboxTransaction,
  type Listing,
  type Viewing,
} from '@reeltor/db';
import { viewingLabelForBuyer } from '@reeltor/listings';
import { cancelViewingsForListing } from '@reeltor/scheduling';

/**
 * Tell each buyer that their visit is off, and take it out of the reminders and
 * the calendar. The visit's agent need not be whoever cancelled it.
 */
export async function notifyViewingsCancelled(
  tx: JobOutboxTransaction,
  cancelled: Viewing[],
  cancelReason: 'agent' | 'listing_unavailable',
  /** Left out when the listing is about to be deleted. */
  listing?: Listing,
): Promise<void> {
  for (const viewing of cancelled) {
    const [agent] = await tx
      .select({ locale: users.locale })
      .from(users)
      .where(eq(users.id, viewing.userId))
      .limit(1);
    const [profile] = await tx
      .select({ timezone: agentProfile.timezone })
      .from(agentProfile)
      .where(eq(agentProfile.userId, viewing.userId))
      .limit(1);
    const [convo] = viewing.conversationId
      ? await tx
          .select({ buyerLocale: conversations.buyerLocale })
          .from(conversations)
          .where(eq(conversations.id, viewing.conversationId))
          .limit(1)
      : [];
    await insertOutbox(tx, {
      topic: 'viewing-notification',
      dedupeKey: `viewing-decision_${viewing.id}_cancelled`,
      payload: {
        notification: {
          kind: 'buyer_decision',
          userId: viewing.userId,
          viewingId: viewing.id,
          buyerJid: viewing.buyerJid,
          conversationId: viewing.conversationId,
          listingId: listing?.id ?? null,
          decision: 'cancelled',
          cancelReason,
          startAtIso: viewing.startAt.toISOString(),
          listingLabel: listing
            ? viewingLabelForBuyer(
                listing,
                false,
                convo?.buyerLocale ?? agent?.locale,
              )
            : null,
          agentTimezone: profile?.timezone ?? null,
          locale: agent?.locale ?? null,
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
}

/** Cancel future holds/bookings on a listing and enqueue notify + calendar. */
export async function cancelListingViewingsAndNotify(args: {
  userId: string;
  listingId: string;
}): Promise<void> {
  await db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ orgId: listings.orgId, userId: listings.userId })
      .from(listings)
      .where(eq(listings.id, args.listingId))
      .limit(1);
    if (!owner) return;
    await lockBuyers(tx, owner);
    const cancelled = await cancelViewingsForListing(
      args.userId,
      args.listingId,
      new Date(),
      tx,
    );
    if (cancelled.length === 0) return;
    const [listing] = await tx
      .select()
      .from(listings)
      .where(eq(listings.id, args.listingId))
      .limit(1);
    await notifyViewingsCancelled(tx, cancelled, 'listing_unavailable', listing);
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
