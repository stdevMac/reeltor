/**
 * Collect and enqueue durable R2 cleanup when listings / photos are deleted.
 *
 * Account erasure uses a sibling collector in account-deletion.ts. This module
 * covers the partial-delete paths (single listing, single photo) so object
 * bytes never outlive the Postgres rows that pointed at them.
 *
 * Safety properties:
 *   1. Keys are deduplicated and validated against the owner's namespace or a
 *      known legacy/system prefix before enqueue (defense against poisoned rows).
 *   2. DB row deletion and cleanup enqueue share one transaction — enqueue
 *      failure rolls the delete back; worker later retries the durable job.
 *   3. R2 payloads are bounded to {@link R2_DELETE_BATCH_SIZE} keys per job.
 */

import { eq, inArray } from 'drizzle-orm';
import {
  db,
  enqueueCleanupJobs,
  listingPhotos,
  marketingPostAssets,
  marketingPosts,
  videos,
  type NewCleanupJob,
  type Tx,
} from '@reeltor/db';

/** Max keys per `r2_delete` cleanup job payload. */
export const R2_DELETE_BATCH_SIZE = 1000;

/**
 * System / legacy prefixes that are not `users/<id>/…` or `uploads/<id>/…`
 * but are still minted by our writers (ingest, video pipeline, early seeds).
 * Ownership is established by the DB row that referenced the key.
 */
export const LEGACY_MEDIA_PREFIXES = [
  'photos/',
  'videos/',
  'marketing/',
] as const;

/**
 * True iff `key` is safe to schedule for deletion on behalf of `userId`.
 * Rejects traversal and foreign tenant namespaces.
 */
export function isAllowedMediaKey(userId: string, key: string): boolean {
  if (!userId || !key) return false;
  if (key.includes('..') || key.includes('\\') || key.includes('\0')) return false;
  if (key.startsWith(`uploads/${userId}/`)) return true;
  if (key.startsWith(`users/${userId}/`)) return true;
  for (const prefix of LEGACY_MEDIA_PREFIXES) {
    if (key.startsWith(prefix)) return true;
  }
  return false;
}

/**
 * Deduplicate non-empty keys and drop anything outside the allowed namespaces.
 */
export function sanitizeMediaKeys(
  userId: string,
  keys: Array<string | null | undefined>,
): string[] {
  const out = new Set<string>();
  for (const key of keys) {
    if (!key) continue;
    if (!isAllowedMediaKey(userId, key)) continue;
    out.add(key);
  }
  return [...out];
}

/**
 * Build one `r2_delete` job per {@link R2_DELETE_BATCH_SIZE} keys.
 * Empty input → no jobs.
 */
export function buildR2DeleteJobs(
  userId: string,
  keys: string[],
): NewCleanupJob[] {
  if (keys.length === 0) return [];
  const jobs: NewCleanupJob[] = [];
  for (let i = 0; i < keys.length; i += R2_DELETE_BATCH_SIZE) {
    jobs.push({
      userIdSnapshot: userId,
      kind: 'r2_delete',
      payload: { keys: keys.slice(i, i + R2_DELETE_BATCH_SIZE) },
    });
  }
  return jobs;
}

/** Enqueue sanitized R2 delete jobs on the caller's transaction. */
export async function enqueueMediaKeyCleanup(
  tx: Tx,
  userId: string,
  keys: string[],
): Promise<void> {
  const safe = sanitizeMediaKeys(userId, keys);
  await enqueueCleanupJobs(tx, buildR2DeleteJobs(userId, safe));
}

/**
 * Collect every R2 object key owned by listing media:
 * original + touched-up photos, video outputs / source photos, listing-scoped
 * marketing post keys + asset keys.
 */
export async function collectListingMediaKeys(
  userId: string,
  listingId: string,
  executor: Pick<typeof db, 'select'> = db,
): Promise<string[]> {
  const [photoRows, videoRows, marketingRows] = await Promise.all([
    executor
      .select({
        r2Key: listingPhotos.r2Key,
        touchedUpR2Key: listingPhotos.touchedUpR2Key,
      })
      .from(listingPhotos)
      .where(eq(listingPhotos.listingId, listingId)),
    executor
      .select({
        outputMasterR2Key: videos.outputMasterR2Key,
        outputPortraitR2Key: videos.outputPortraitR2Key,
        r2Key9x16: videos.r2Key9x16,
        r2Key1x1: videos.r2Key1x1,
        sourcePhotos: videos.sourcePhotos,
      })
      .from(videos)
      .where(eq(videos.listingId, listingId)),
    executor
      .select({
        id: marketingPosts.id,
        heroPhotoR2Key: marketingPosts.heroPhotoR2Key,
        r2Key1x1: marketingPosts.r2Key1x1,
        r2Key9x16: marketingPosts.r2Key9x16,
      })
      .from(marketingPosts)
      .where(eq(marketingPosts.listingId, listingId)),
  ]);

  const keys: Array<string | null | undefined> = [];
  for (const p of photoRows) {
    keys.push(p.r2Key, p.touchedUpR2Key);
  }
  for (const v of videoRows) {
    keys.push(
      v.outputMasterR2Key,
      v.outputPortraitR2Key,
      v.r2Key9x16,
      v.r2Key1x1,
    );
    for (const k of v.sourcePhotos ?? []) keys.push(k);
  }

  const marketingPostIds = marketingRows.map((m) => m.id);
  for (const m of marketingRows) {
    keys.push(m.heroPhotoR2Key, m.r2Key1x1, m.r2Key9x16);
  }
  if (marketingPostIds.length > 0) {
    const assetRows = await executor
      .select({ r2Key: marketingPostAssets.r2Key })
      .from(marketingPostAssets)
      .where(inArray(marketingPostAssets.postId, marketingPostIds));
    for (const a of assetRows) keys.push(a.r2Key);
  }

  return sanitizeMediaKeys(userId, keys);
}

/** Keys for a single listing photo row (original + optional touch-up). */
export function collectPhotoMediaKeys(
  userId: string,
  photo: { r2Key: string; touchedUpR2Key?: string | null },
): string[] {
  return sanitizeMediaKeys(userId, [photo.r2Key, photo.touchedUpR2Key]);
}
