/**
 * Track 06 — Sample listing seeder.
 *
 * Activation lever: when a new agent finishes onboarding, drop one
 * pre-rendered sample listing into their account so /app/listings is
 * never empty on first sign-in. The agent can immediately share it,
 * test the contact form, and see a real lead land in their inbox.
 *
 * Contract:
 *   - Idempotent. `seed(userId)` keeps the existing tenant-scoped sample id,
 *     repairing legacy metadata/media to the canonical bundle in one
 *     transaction. This matters because onboarding is at-least-once: a user
 *     can re-submit the form or an upstream retry can replay the path. We must
 *     never create two samples or leave old facts paired with new media.
 *   - Best-effort. Called from the onboarding action; any failure is
 *     swallowed so it never blocks profile creation. The agent ends up
 *     on /app/listings either way.
 *   - Capped like every other listing. The sample is written `active`, so it
 *     draws on the WORKSPACE's active-listing allowance; at a full workspace it
 *     is created as a `draft` instead (settleSampleListingSlot below). The
 *     sample always exists — the cap only decides whether it takes a slot.
 *   - Media points at the immutable, publicly hosted Palermo Soho demo bundle.
 *
 * Slug format: `sample-listing-<rand6>` keeps the listings.user_slug
 * unique index satisfied without coordination — collision odds at 6
 * lowercase-base36 chars are ~1 in 2^31 even over a million users.
 */
import { and, eq, sql } from 'drizzle-orm';
import {
  actorRecordPredicate,
  db,
  listingPhotos,
  listings,
  lockWorkspaceTransition,
  resolveWorkspaceScope,
  users,
  videos,
  WorkspaceMutationViewerError,
  workspaceOrgId,
  type NewListing,
  type NewListingPhoto,
  type NewVideo,
  type WorkspaceScope,
} from '@reeltor/db';
import {
  CANONICAL_SAMPLE_COPY_BY_LOCALE,
  CANONICAL_SAMPLE_PHOTO_KEYS,
  CANONICAL_SAMPLE_VIDEO_KEYS,
  canonicalSampleCopy,
  canonicalSampleLocale,
  type CanonicalSampleCopy,
} from './canonical-sample-media';
import { settleActiveListingSlot } from './listing-cap';

const SAMPLE_R2_KEYS = {
  photos: CANONICAL_SAMPLE_PHOTO_KEYS,
  video: CANONICAL_SAMPLE_VIDEO_KEYS.en,
} as const;

const sampleCopyForLocale = canonicalSampleCopy;

export interface SeedResult {
  /** The listing id we either created or already had. */
  listingId: string;
  /** True iff this call actually inserted rows; false on the idempotency path. */
  created: boolean;
}

/** Resolves true iff the R2 object behind `r2Key` is fetchable. */
export type AssetExists = (r2Key: string) => Promise<boolean>;

export interface SeedOptions {
  /**
   * @deprecated The canonical bundle is public and immutable, so seeding no
   * longer performs private R2 reachability probes. Kept for caller compatibility.
   */
  assetExists?: AssetExists;
  /**
   * Selects localized Palermo Soho copy and its matching video language.
   */
  locale?: string | null;
}

/** crypto.randomUUID is overkill for the slug suffix; base36 is shorter and obviously sample-ish. */
function randomSuffix(): string {
  // 6 chars of base36, padded so we never produce a leading-zero ambiguous slug.
  return Math.random().toString(36).slice(2, 8).padStart(6, '0');
}

function canonicalListingMetadata(copy: CanonicalSampleCopy) {
  return {
    status: 'active' as const,
    market: copy.market,
    addressFull: copy.addressFull,
    addressPublicPart: copy.addressPublicPart,
    priceCents: copy.priceCents,
    currency: copy.currency,
    beds: copy.beds,
    baths: copy.baths,
    m2: copy.m2,
    descriptionLong: copy.descriptionLong,
    operationType: 'sale' as const,
    propertyType: 'apartment' as const,
    neighborhood: copy.neighborhood,
    parkingSpots: null,
    amenities: [...copy.amenities],
  };
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function repairExistingSample(
  tx: Transaction,
  userId: string,
  scope: WorkspaceScope,
  listingId: string,
  copy: CanonicalSampleCopy,
  locale: string | null | undefined,
): Promise<void> {
  const [repaired] = await tx
    .update(listings)
    .set(canonicalListingMetadata(copy))
    .where(
      and(
        eq(listings.id, listingId),
        actorRecordPredicate(scope, listings),
        eq(listings.isSample, true),
      ),
    )
    .returning({ id: listings.id });
  if (!repaired)
    throw new Error(
      'sample-listing-seeder: tenant-scoped repair target missing',
    );

  await tx.delete(listingPhotos).where(eq(listingPhotos.listingId, listingId));
  await tx
    .delete(videos)
    .where(
      and(actorRecordPredicate(scope, videos), eq(videos.listingId, listingId)),
    );
  await tx.insert(listingPhotos).values(
    CANONICAL_SAMPLE_PHOTO_KEYS.map((r2Key, orderIndex) => ({
      listingId,
      orderIndex,
      r2Key,
      isPublic: true,
    })),
  );
  const language = canonicalSampleLocale(locale);
  await tx.insert(videos).values({
    userId,
    orgId: workspaceOrgId(scope),
    listingId,
    status: 'ready',
    inputType: 'url',
    language,
    outputMasterR2Key: CANONICAL_SAMPLE_VIDEO_KEYS[language],
    listingMeta: { sample: true, listingId },
    completedAt: new Date(),
  });
}

/**
 * Settle the sample against the WORKSPACE's active-listing cap.
 *
 * The sample is written `status: 'active'` (both the create and the repair
 * path, since canonicalListingMetadata re-asserts it), so it occupies one of
 * the plan's active-listing slots exactly like any listing the agent creates by
 * hand. Without this, a member finishing onboarding at a full workspace pushed
 * the shared pool permanently over cap — the one create path that skipped the
 * gate every other one honours. The shipped imports-at-cap policy applies here
 * too: the sample is still CREATED, just demoted to `draft`, so the agent keeps
 * their example listing and can publish it once a slot frees up.
 *
 * Runs AFTER the seed transaction commits, never inside it: settleActiveListingSlot
 * opens its own transaction on another pooled connection and takes the same
 * workspace-transition advisory lock this seeder holds, so calling it from
 * inside would self-deadlock across connections. It is also a no-op when the
 * row is gone or is no longer slot-occupying, which makes the post-commit call
 * safe on the repair/idempotency paths.
 *
 * The plan is the ACTOR'S ENTITLED plan resolved the way listings/_actions.ts
 * resolves it — `getAppAccess().entitledPlan`, which inherits the org owner's
 * tier for a team member and is null (Solo floor) whenever access is not live.
 * The seeder's callers (the onboarding actions) never carry a plan, so it is
 * resolved here rather than added to the signature.
 */
async function settleSampleListingSlot(
  userId: string,
  listingId: string,
): Promise<void> {
  try {
    await settleActiveListingSlot({
      userId,
      listingId,
      fallbackStatus: 'draft',
    });
  } catch (err) {
    // The sample is already committed; a failed settlement must not turn a
    // successful seed into a failure. Same trade-off createListing takes: the
    // rare failure leaves one row unreconciled rather than losing the listing.
    // eslint-disable-next-line no-console -- one-shot observability, as below.
    console.warn('[sample-listing-seeder] active-slot settlement failed', err);
  }
}

/**
 * Seed exactly one is_sample=true listing for the user (or no-op if
 * one already exists). Returns the listing id on either path so the
 * caller can log / route to it if desired.
 */
export async function seed(
  userId: string,
  options: SeedOptions = {},
): Promise<SeedResult> {
  const copy = sampleCopyForLocale(options.locale);
  const slug = `sample-listing-${randomSuffix()}`;

  // ONB-01: listing + photos + video in one transaction so a mid-seed failure
  // never leaves an empty sample shell without media. Resolve the workspace
  // only after taking the same transition lock as Team creation, and keep it
  // through the idempotency check plus every root write. Otherwise an owner
  // can create a Team after a Personal preflight and receive a late, invisible
  // Personal sample after the migration already finished.
  const result = await db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, userId);
    const scope = await resolveWorkspaceScope(userId, tx);
    if (scope.kind === 'organization' && scope.role === 'viewer') {
      throw new WorkspaceMutationViewerError();
    }
    // Account erasure owns this barrier and then locks users before cascading
    // into listings/videos. Keep the same transition -> deletion barrier ->
    // user -> child order here so repairing a sample can never hold a listing
    // while waiting for the video's user FK, deadlocking the inverse cascade.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`account-delete:${userId}`}, 0))`,
    );
    const [lockedUser] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for('key share')
      .limit(1);
    if (!lockedUser) {
      throw new Error(`sample-listing-seeder: user not found: ${userId}`);
    }
    const [existing] = await tx
      .select({ id: listings.id })
      .from(listings)
      .where(
        and(actorRecordPredicate(scope, listings), eq(listings.isSample, true)),
      )
      .limit(1);
    if (existing) {
      await repairExistingSample(
        tx,
        userId,
        scope,
        existing.id,
        copy,
        options.locale,
      );
      return { listingId: existing.id, created: false };
    }

    const listingValues: NewListing = {
      userId,
      orgId: workspaceOrgId(scope),
      slug,
      ...canonicalListingMetadata(copy),
      isSample: true,
    };
    const [listingRow] = await tx
      .insert(listings)
      .values(listingValues)
      // Race-proof against the UNIQUE partial index listings_user_is_sample_idx
      // (migration 0040): a concurrent submit that lost the check-then-insert
      // gate hits the constraint instead of creating a second sample.
      .onConflictDoNothing()
      .returning();

    if (!listingRow) {
      const [winner] = await tx
        .select({ id: listings.id })
        .from(listings)
        .where(
          and(
            actorRecordPredicate(scope, listings),
            eq(listings.isSample, true),
          ),
        )
        .limit(1);
      if (!winner) {
        throw new Error('sample-listing-seeder: failed to insert listing');
      }
      await repairExistingSample(
        tx,
        userId,
        scope,
        winner.id,
        copy,
        options.locale,
      );
      return { listingId: winner.id, created: false };
    }

    const photoValues: NewListingPhoto[] = SAMPLE_R2_KEYS.photos.map(
      (r2Key, orderIndex) => ({
        listingId: listingRow.id,
        orderIndex,
        r2Key,
        isPublic: true,
      }),
    );
    await tx.insert(listingPhotos).values(photoValues);

    const videoValues: NewVideo = {
      userId,
      orgId: workspaceOrgId(scope),
      listingId: listingRow.id,
      status: 'ready',
      inputType: 'url',
      language: canonicalSampleLocale(options.locale),
      outputMasterR2Key:
        CANONICAL_SAMPLE_VIDEO_KEYS[canonicalSampleLocale(options.locale)],
      listingMeta: { sample: true, listingId: listingRow.id },
      completedAt: new Date(),
    };
    await tx.insert(videos).values(videoValues);
    return { listingId: listingRow.id, created: true };
  });

  // Both paths land the sample in `active` (the repair path re-asserts it from
  // canonicalListingMetadata, which would otherwise silently re-activate a
  // sample an earlier settlement demoted), so both settle.
  await settleSampleListingSlot(userId, result.listingId);
  return result;
}

/**
 * Best-effort wrapper for use from server actions. Logs but never
 * throws — the onboarding flow must always succeed even if the seeder
 * blows up (e.g. transient DB error). The agent ends up on /app/listings
 * either way; in the failure case they just see an empty state.
 */
export async function seedSilent(
  userId: string,
  locale?: string | null,
): Promise<void> {
  try {
    await seed(userId, { locale });
  } catch (err) {
    // eslint-disable-next-line no-console -- one-shot observability;
    // we don't want to wire structured logging just for this best-effort
    // path. If it fails, the welcome card still works as a fallback.
    console.warn('[sample-listing-seeder] silent failure', err);
  }
}

export const __testing = {
  SAMPLE_R2_KEYS,
  SAMPLE_LISTING_COPY_BY_MARKET: CANONICAL_SAMPLE_COPY_BY_LOCALE,
  sampleCopyForLocale,
};
