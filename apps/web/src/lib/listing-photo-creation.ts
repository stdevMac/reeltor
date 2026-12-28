import { and, eq, max as drizzleMax } from 'drizzle-orm';
import {
  actorRecordPredicate,
  classificationCapForWorkspace,
  consumeWorkspaceUploadIntent,
  db,
  insertOutbox,
  listingPhotos,
  listings,
  lockWorkspaceTransition,
  reserveClassifications,
  resolveWorkspaceScope,
  WorkspaceMutationViewerError,
} from '@reeltor/db';
import { removeStoredPhotoLocation } from '@reeltor/media/photo-location';
import { isObjectMissing } from '@reeltor/storage-notify/r2';

interface ImportedPhoto {
  r2Key: string;
}

interface UploadedPhoto {
  r2Key: string;
  intentToken: string;
  observedContentType: string;
  observedBytes: number;
}

export async function attachCreatedListingPhotos(input: {
  userId: string;
  listingId: string;
  imported: ImportedPhoto[];
  uploaded: UploadedPhoto[];
}): Promise<
  | { ok: true; attached: number }
  | { ok: false; attached: number; reason: string }
> {
  let attached = 0;
  const candidates = [
    ...input.imported.map((photo) => ({ kind: 'imported' as const, ...photo })),
    ...input.uploaded.map((photo) => ({ kind: 'uploaded' as const, ...photo })),
  ];

  for (const candidate of candidates) {
    // An import can be used again after the listing it first filled was deleted
    // together with its files. Such a photo would only show as broken.
    if (candidate.kind === 'imported' && (await isObjectMissing(candidate.r2Key))) {
      continue;
    }
    const result = await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, input.userId);
      const scope = await resolveWorkspaceScope(input.userId, tx);
      if (scope.kind === 'organization' && scope.role === 'viewer') {
        throw new WorkspaceMutationViewerError();
      }
      const [listing] = await tx.select({
        id: listings.id,
        orgId: listings.orgId,
        isSample: listings.isSample,
      }).from(listings).where(and(
        eq(listings.id, input.listingId),
        actorRecordPredicate(scope, listings),
      )).limit(1);
      if (!listing || listing.isSample) {
        return { ok: false as const, reason: 'listing_not_found' };
      }
      if (candidate.kind === 'uploaded') {
        const consumed = await consumeWorkspaceUploadIntent(tx, {
          userId: input.userId,
          intentToken: candidate.intentToken,
          purpose: 'generic',
          objectKey: candidate.r2Key,
          observedContentType: candidate.observedContentType,
          observedBytes: candidate.observedBytes,
        });
        if (!consumed.ok) {
          return { ok: false as const, reason: consumed.reason };
        }
      }

      const [maxRow] = await tx.select({
        next: drizzleMax(listingPhotos.orderIndex),
      }).from(listingPhotos).where(eq(listingPhotos.listingId, input.listingId));
      const [photo] = await tx.insert(listingPhotos).values({
        listingId: input.listingId,
        r2Key: candidate.r2Key,
        orderIndex: (maxRow?.next ?? -1) + 1,
        isPublic: true,
      }).returning();
      if (!photo) throw new Error('photo insert returned no row');
      // An empty monthly pool skips the enqueue: the photo still attaches and
      // the agent can tag it by hand.
      const budget = await reserveClassifications(tx, {
        userId: input.userId,
        orgId: listing.orgId,
        count: 1,
        cap: classificationCapForWorkspace(),
      });
      if (budget.granted > 0) {
        await insertOutbox(tx, {
          topic: 'classify-photo',
          dedupeKey: `classify-photo_${photo.id}`,
          payload: {
            photoId: photo.id,
            userId: input.userId,
            orgId: listing.orgId,
            listingId: input.listingId,
            classificationGeneration: 1,
          },
        });
      }
      return { ok: true as const };
    });
    if (!result.ok) return { ok: false, attached, reason: result.reason };
    await removeStoredPhotoLocation(candidate.r2Key);
    attached++;
  }
  return { ok: true, attached };
}
