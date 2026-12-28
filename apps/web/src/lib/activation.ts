import { and, desc, eq } from 'drizzle-orm';
import {
  actorRecordPredicate,
  db,
  listings,
  agentProfile,
  loadWhatsappPairing,
  videos,
  resolveWorkspaceScope,
} from '@reeltor/db';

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
  const [profileRow, listingRow, pairing, videoRow, latestListingRow] =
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
            // Without a photo it is not published, and buyers do not see it.
            eq(listings.status, 'active'),
            eq(listings.isPublished, true),
          ),
        )
        .limit(1),
      loadWhatsappPairing(userId),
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
  const { usable: workWhatsapp, sameNumber } = pairing;
  const firstVideo = videoRow.length > 0;
  const latestListingId = latestListingRow[0]?.id ?? null;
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
