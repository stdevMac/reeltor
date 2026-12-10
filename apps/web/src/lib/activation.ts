import { and, desc, eq } from 'drizzle-orm';
import {
  actorRecordPredicate,
  db,
  listings,
  agentProfile,
  whatsappSessions,
  videos,
  resolveWorkspaceScope,
} from '@reeltor/db';
import { isWhatsappPaired } from '@/app/[locale]/app/listings/[id]/_pairing';
import { phonesMatch } from '@/app/[locale]/app/settings/schema';

export interface ActivationState {
  profile: boolean;
  personalWhatsapp: boolean;
  listing: boolean;
  firstVideo: boolean;
  workWhatsapp: boolean;
  /**
   * Work number equals the personal number. Escalations then go to email,
   * so the checklist must not celebrate as if two-number coverage is live.
   */
  sameNumber: boolean;
  /** Most recent non-sample listing id; deep-link target for firstVideo. */
  latestListingId: string | null;
  complete: boolean;
}

/**
 * Read the activation milestones for the dashboard checklist.
 */
export async function getActivationState(
  userId: string,
): Promise<ActivationState> {
  const scope = await resolveWorkspaceScope(userId);
  const [profileRow, listingRow, waRow, videoRow, latestListingRow] =
    await Promise.all([
      db
        .select({
          id: agentProfile.id,
          personalWhatsappE164: agentProfile.personalWhatsappE164,
        })
        .from(agentProfile)
        .where(eq(agentProfile.userId, userId))
        .limit(1),
      db
        .select({ id: listings.id })
        .from(listings)
        .where(
          and(
            actorRecordPredicate(scope, listings),
            eq(listings.isSample, false),
            eq(listings.status, 'active'),
          ),
        )
        .limit(1),
      db
        .select({
          workJid: whatsappSessions.workJid,
          displayPhoneNumber: whatsappSessions.displayPhoneNumber,
          lastConnectedAt: whatsappSessions.lastConnectedAt,
          lastDisconnectReason: whatsappSessions.lastDisconnectReason,
        })
        .from(whatsappSessions)
        .where(eq(whatsappSessions.userId, userId))
        .limit(1),
      db
        .select({ id: videos.id })
        .from(videos)
        .innerJoin(listings, eq(videos.listingId, listings.id))
        .where(
          and(
            actorRecordPredicate(scope, videos),
            actorRecordPredicate(scope, listings),
            eq(videos.status, 'ready'),
            eq(listings.isSample, false),
          ),
        )
        .limit(1),
      db
        .select({ id: listings.id })
        .from(listings)
        .where(
          and(
            actorRecordPredicate(scope, listings),
            eq(listings.isSample, false),
          ),
        )
        .orderBy(desc(listings.createdAt))
        .limit(1),
    ]);
  const profile = profileRow.length > 0;
  const personalWhatsapp = Boolean(profileRow[0]?.personalWhatsappE164);
  const listing = listingRow.length > 0;
  const workWhatsapp = isWhatsappPaired(waRow[0] ?? null);
  const firstVideo = videoRow.length > 0;
  const latestListingId = latestListingRow[0]?.id ?? null;
  const sameNumber = phonesMatch(
    profileRow[0]?.personalWhatsappE164,
    waRow[0]?.displayPhoneNumber ?? waRow[0]?.workJid,
  );
  return {
    profile,
    personalWhatsapp,
    listing,
    firstVideo,
    workWhatsapp,
    sameNumber,
    latestListingId,
    complete:
      profile && personalWhatsapp && listing && workWhatsapp && !sameNumber,
  };
}
