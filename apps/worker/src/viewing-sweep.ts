import { eq } from 'drizzle-orm';
import {
  db,
  agentProfile,
  users,
  conversations,
  listings,
  insertOutbox,
} from '@reeltor/db';
import { expireHolds } from '@reeltor/scheduling';

const FALLBACK_BUYER = {
  en: 'A buyer',
  'es-AR': 'Un comprador',
  'pt-BR': 'Um comprador',
} as const;

/** Same wording the booking routes put in the request email. */
function agentWhenText(
  startAt: Date,
  locale: keyof typeof FALLBACK_BUYER,
  timeZone: string | null,
): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: timeZone ?? 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(startAt);
}

export async function runViewingSweep(deps: { now: Date }): Promise<number> {
  return db.transaction(async (tx) => {
    const expired = await expireHolds(deps.now, tx);
    for (const v of expired) {
      const [profile] = await tx
        .select({
          timezone: agentProfile.timezone,
          displayName: agentProfile.displayName,
        })
        .from(agentProfile)
        .where(eq(agentProfile.userId, v.userId))
        .limit(1);
      const [owner] = await tx
        .select({ locale: users.locale, email: users.email })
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
      // Same omission as the reminder path: the hold row knows its listing, so
      // resolve the public address part instead of letting the locale label
      // fallback render "en tu visita" inside a sentence about a visit. Only
      // addressPublicPart is used, so nothing beyond the public listing leaks.
      const [listing] = v.listingId
        ? await tx
            .select({ label: listings.addressPublicPart })
            .from(listings)
            .where(eq(listings.id, v.listingId))
            .limit(1)
        : [{ label: null as string | null }];
      const agentLocale =
        owner?.locale === 'es-AR' || owner?.locale === 'pt-BR'
          ? owner.locale
          : 'en';
      const inboxHref = `${process.env.APP_URL ?? ''}/${agentLocale}/app/inbox`;
      await insertOutbox(tx, {
        topic: 'viewing-notification',
        dedupeKey: `viewing-decision_${v.id}_expired`,
        payload: {
          notification: {
            kind: 'buyer_decision',
            userId: v.userId,
            viewingId: v.id,
            buyerJid: v.buyerJid,
            conversationId: v.conversationId,
            listingId: v.listingId,
            decision: 'expired',
            startAtIso: v.startAt.toISOString(),
            listingLabel: listing?.label ?? null,
            agentTimezone: profile?.timezone ?? null,
            locale: owner?.locale ?? null,
            buyerLocale: convo?.buyerLocale ?? null,
          },
          ...(owner?.email
            ? {
                email: {
                  to: owner.email,
                  agentDisplayName: profile?.displayName?.trim() || 'there',
                  agentLocale,
                  buyerName: v.buyerName?.trim() || FALLBACK_BUYER[agentLocale],
                  whenText: agentWhenText(
                    v.startAt,
                    agentLocale,
                    profile?.timezone ?? null,
                  ),
                  listingLabel: listing?.label ?? null,
                  inboxHref,
                  calendar: {
                    viewingId: v.id,
                    startAtIso: v.startAt.toISOString(),
                    endAtIso: (v.endAt ?? v.startAt).toISOString(),
                    method: 'CANCEL' as const,
                    sequence: 1,
                  },
                },
                emailDelivery: {
                  state: 'pending' as const,
                  idempotencyKey: `viewing-cancel-ics_${v.id}`,
                },
              }
            : {}),
        },
      });
      // Hold emails attach a TENTATIVE ICS. Expire must pull that event off
      // the agent's calendar the same way cancel/decline do.
      await insertOutbox(tx, {
        topic: 'calendar-event-sync',
        dedupeKey: `calendar-event-sync_${v.id}_expired`,
        payload: { viewingId: v.id },
      });
    }
    return expired.length;
  });
}
