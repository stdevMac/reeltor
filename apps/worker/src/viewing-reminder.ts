import { eq } from 'drizzle-orm';
import {
  db,
  viewings,
  agentProfile,
  users,
  conversations,
  listings,
  insertOutbox,
} from '@reeltor/db';
import { viewingLabelForBuyer } from '@reeltor/listings';

export async function runViewingReminder(deps: {
  viewingId: string;
  now?: Date;
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [v] = await tx
      .select()
      .from(viewings)
      .where(eq(viewings.id, deps.viewingId))
      .for('update')
      .limit(1);
    if (!v || v.status !== 'confirmed') return false;
    // A worker that was down past the visit still drains the delayed job on
    // boot; "reminder: your viewing is at 10:00" at 15:00 is worse than none.
    if (v.startAt.getTime() <= (deps.now ?? new Date()).getTime()) return false;
    const [profile] = await tx
      .select({
        timezone: agentProfile.timezone,
        personalE164: agentProfile.personalWhatsappE164,
        displayName: agentProfile.displayName,
      })
      .from(agentProfile)
      .where(eq(agentProfile.userId, v.userId))
      .limit(1);
    const [owner] = await tx
      .select({ locale: users.locale })
      .from(users)
      .where(eq(users.id, v.userId))
      .limit(1);
    const [convo] = v.conversationId
      ? await tx
          .select({ buyerLocale: conversations.buyerLocale })
          .from(conversations)
          .where(eq(conversations.id, v.conversationId))
          .limit(1)
      : [{ buyerLocale: null as string | null }];
    const [listing] = v.listingId
      ? await tx.select().from(listings).where(eq(listings.id, v.listingId)).limit(1)
      : [];
    await insertOutbox(tx, {
      topic: 'viewing-notification',
      dedupeKey: `viewing-reminder-delivery_${v.id}`,
      payload: {
        notification: {
          kind: 'buyer_reminder',
          userId: v.userId,
          viewingId: v.id,
          buyerJid: v.buyerJid,
          conversationId: v.conversationId,
          listingId: v.listingId,
          startAtIso: v.startAt.toISOString(),
          listingLabel: listing
            ? viewingLabelForBuyer(listing, true, convo?.buyerLocale ?? owner?.locale)
            : null,
          agentTimezone: profile?.timezone ?? null,
          locale: owner?.locale ?? null,
          buyerLocale: convo?.buyerLocale ?? null,
        },
      },
    });
    // Agent-facing nudge on the same tick. A separate dedupe key so the two
    // deliveries retry independently, and skipped entirely when there is no
    // personal number to reach (the subscriber would no-op anyway).
    if (profile?.personalE164) {
      await insertOutbox(tx, {
        topic: 'viewing-notification',
        dedupeKey: `viewing-agent-reminder_${v.id}`,
        payload: {
          notification: {
            kind: 'agent_reminder',
            userId: v.userId,
            viewingId: v.id,
            buyerName: v.buyerName,
            startAtIso: v.startAt.toISOString(),
            listingLabel:
              listing?.title?.trim() ||
              listing?.addressPublicPart ||
              listing?.addressFull ||
              null,
            agentPersonalJid: `${profile.personalE164.replace(/[^0-9]/g, '')}@s.whatsapp.net`,
            agentTimezone: profile?.timezone ?? null,
            locale: owner?.locale ?? null,
          },
        },
      });
    }
    return true;
  });
}
