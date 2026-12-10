import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { ROOM_TAGS } from "@reeltor/media/classify-photo";
import {
  actorRecordPredicate,
  db,
  listingPhotos,
  listings,
  lockWorkspaceTransition,
  resolveWorkspaceScope,
  WorkspaceMutationViewerError,
} from "@reeltor/db";
import { withAuth } from "@/lib/api";
import { assertNotViewer, ViewerReadOnlyError } from "@/lib/org-context";
import {
  collectPhotoMediaKeys,
  enqueueMediaKeyCleanup,
  sanitizeMediaKeys,
} from "@/lib/media-cleanup";
import { toPublicListingPhoto } from "@/lib/listing-photos-api-payload";
import { publicListingPhotoColumns } from "@/lib/listing-photos-columns";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string; photoId: string }>;
}

const PatchBody = z.object({
  isPublic: z.boolean().optional(),
  caption: z.string().max(280).nullable().optional(),
  orderIndex: z.number().int().min(0).optional(),
  roomTag: z.enum(ROOM_TAGS).nullable().optional(),
  // REVERT ONLY. `null` drops the AI derivative and restores the untouched
  // original at `r2Key` (which the touch-up route never overwrites, see its
  // D2 invariant). A non-null value is rejected: clients must never be able to
  // point a photo at an arbitrary object key.
  touchedUpR2Key: z.null().optional(),
});

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function loadAuthorizedPhoto(
  tx: Tx,
  userId: string,
  listingId: string,
  photoId: string,
) {
  await lockWorkspaceTransition(tx, userId);
  const scope = await resolveWorkspaceScope(userId, tx);
  if (scope.kind === "organization" && scope.role === "viewer") {
    throw new WorkspaceMutationViewerError();
  }
  const [row] = await tx
    .select({
      listingId: listings.id,
      isSample: listings.isSample,
      r2Key: listingPhotos.r2Key,
      touchedUpR2Key: listingPhotos.touchedUpR2Key,
    })
    .from(listingPhotos)
    .innerJoin(listings, eq(listings.id, listingPhotos.listingId))
    .where(
      and(
        eq(listingPhotos.id, photoId),
        eq(listingPhotos.listingId, listingId),
        actorRecordPredicate(scope, listings),
      ),
    )
    // Serialize manual classification with worker claim/provider transitions.
    // The worker's conditional writes re-check after this lock is released,
    // so a manual terminal result cannot be overwritten by a stale attempt.
    .for("update")
    .limit(1);
  return row && !row.isSample ? row : null;
}

export const PATCH = withAuth(async (user, req, ctx: RouteContext) => {
  const { id: listingId, photoId } = await ctx.params;
  // Read-only team members (role 'viewer') cannot edit org photos. No-op for
  // solo agents and manager/agent members. Reject before any write.
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: "viewer_read_only" }, { status: 403 });
    }
    throw err;
  }
  const parsed = PatchBody.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid body", details: parsed.error.message },
      { status: 400 },
    );
  }
  const updates: Record<string, unknown> = {};
  if (parsed.data.isPublic !== undefined)
    updates.isPublic = parsed.data.isPublic;
  if (parsed.data.caption !== undefined) updates.caption = parsed.data.caption;
  if (parsed.data.orderIndex !== undefined)
    updates.orderIndex = parsed.data.orderIndex;
  if (parsed.data.roomTag !== undefined) {
    updates.roomTag = parsed.data.roomTag;
    updates.classificationStatus =
      parsed.data.roomTag === null ? "pending" : "classified";
    updates.classificationError = null;
    updates.classificationClaimToken = null;
    updates.classificationClaimProtocolVersion = null;
    updates.classificationClaimExpiresAt = null;
    // A manual room tag is a terminal classification without a provider
    // attempt. Reset the whole provider tuple atomically so every lifecycle
    // state remains valid under migration 0088's constraints.
    updates.classificationProviderState = "not_started";
    updates.classificationProviderAttemptToken = null;
    updates.classificationProviderStartedAt = null;
    updates.classificationProviderResult = null;
    updates.classificationProviderReconciliationOutcome = null;
    updates.classificationProviderReconciliationReason = null;
    updates.classificationProviderReconciledAttemptReference = null;
    updates.classificationProviderReconciledAt = null;
    updates.classifiedAt = parsed.data.roomTag === null ? null : new Date();
  }
  const revertTouchup = parsed.data.touchedUpR2Key === null;
  if (revertTouchup) updates.touchedUpR2Key = null;
  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ ok: true, noop: true });
  }
  let updated;
  try {
    updated = await db.transaction(async (tx) => {
      const authorized = await loadAuthorizedPhoto(
        tx,
        user.id,
        listingId,
        photoId,
      );
      if (!authorized) return null;
      const [row] = await tx
        .update(listingPhotos)
        .set(updates)
        .where(
          and(
            eq(listingPhotos.id, photoId),
            eq(listingPhotos.listingId, listingId),
          ),
        )
        .returning(publicListingPhotoColumns);
      if (!row) return null;
      // Queue the orphaned derivative only after the pointer is provably gone,
      // in the SAME transaction, so a rollback can never delete a live object.
      if (revertTouchup && authorized.touchedUpR2Key) {
        await enqueueMediaKeyCleanup(
          tx,
          user.id,
          sanitizeMediaKeys(user.id, [authorized.touchedUpR2Key]),
        );
      }
      return row;
    });
  } catch (err) {
    if (err instanceof WorkspaceMutationViewerError) {
      return NextResponse.json({ error: "viewer_read_only" }, { status: 403 });
    }
    throw err;
  }
  if (!updated) {
    return NextResponse.json({ error: "photo not found" }, { status: 404 });
  }
  return NextResponse.json({ photo: toPublicListingPhoto(updated) });
});

export const DELETE = withAuth(async (user, _req, ctx: RouteContext) => {
  const { id: listingId, photoId } = await ctx.params;
  // Read-only team members (role 'viewer') cannot delete org photos.
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: "viewer_read_only" }, { status: 403 });
    }
    throw err;
  }
  let deleted = false;
  try {
    deleted = await db.transaction(async (tx) => {
      // Capture authority and keys under the same transition-locked snapshot
      // as deletion + cleanup publication. No stale preflight role can write.
      const row = await loadAuthorizedPhoto(tx, user.id, listingId, photoId);
      if (!row) return false;
      const keys = collectPhotoMediaKeys(user.id, row);
      await tx
        .delete(listingPhotos)
        .where(
          and(
            eq(listingPhotos.id, photoId),
            eq(listingPhotos.listingId, listingId),
          ),
        );
      await enqueueMediaKeyCleanup(tx, user.id, keys);
      return true;
    });
  } catch (err) {
    if (err instanceof WorkspaceMutationViewerError) {
      return NextResponse.json({ error: "viewer_read_only" }, { status: 403 });
    }
    throw err;
  }
  if (!deleted) {
    return NextResponse.json({ error: "photo not found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
});
