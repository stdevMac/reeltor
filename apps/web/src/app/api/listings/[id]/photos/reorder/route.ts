import { isUuid } from '@/lib/uuid';
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  actorRecordPredicate,
  db,
  listingPhotos,
  listings,
  lockWorkspaceTransition,
  resolveWorkspaceScope,
  WorkspaceMutationViewerError,
} from "@reeltor/db";
import { ensureUser, UnauthenticatedError } from "@/lib/ensure-user";
import { assertNotViewer, ViewerReadOnlyError } from "@/lib/org-context";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const PatchBody = z.object({
  photoIds: z.array(z.string().guid()).min(1).max(200),
});

/**
 * PATCH /api/listings/[id]/photos/reorder
 *
 * Bulk-updates orderIndex for all photos in the listing based on the
 * provided array order. The array must contain the IDs of the photos
 * in the desired order.
 */
export async function PATCH(req: Request, ctx: RouteContext) {
  const { id: listingId } = await ctx.params;
  if (!isUuid(listingId)) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  let user;
  try {
    user = await ensureUser();
  } catch (err) {
    if (err instanceof UnauthenticatedError) {
      return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
    }
    throw err;
  }
  // Read-only team members (role 'viewer') cannot reorder org photos.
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

  const { photoIds } = parsed.data;

  let outcome: "ok" | "not_found" | "sample" | "invalid_order";
  try {
    outcome = await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, user.id);
      const scope = await resolveWorkspaceScope(user.id, tx);
      if (scope.kind === "organization" && scope.role === "viewer") {
        throw new WorkspaceMutationViewerError();
      }
      const [owned] = await tx
        .select({ id: listings.id, isSample: listings.isSample })
        .from(listings)
        .where(
          and(
            eq(listings.id, listingId),
            actorRecordPredicate(scope, listings),
          ),
        )
        .limit(1);
      if (!owned) return "not_found";
      if (owned.isSample) return "sample";

      // Validate and mutate from one locked snapshot. This prevents a photo
      // attach/delete racing between a preflight permutation read and writes.
      const currentPhotos = await tx
        .select({ id: listingPhotos.id })
        .from(listingPhotos)
        .where(eq(listingPhotos.listingId, listingId));
      const currentIds = new Set(currentPhotos.map((p) => p.id));
      const submittedIds = new Set(photoIds);
      const isPermutation =
        photoIds.length === currentPhotos.length &&
        submittedIds.size === photoIds.length &&
        currentIds.size === submittedIds.size &&
        [...submittedIds].every((id) => currentIds.has(id));
      if (!isPermutation) return "invalid_order";

      for (let i = 0; i < photoIds.length; i++) {
        await tx
          .update(listingPhotos)
          .set({ orderIndex: i })
          .where(
            and(
              eq(listingPhotos.id, photoIds[i]!),
              eq(listingPhotos.listingId, listingId),
            ),
          );
      }
      return "ok";
    });
  } catch (err) {
    if (err instanceof WorkspaceMutationViewerError) {
      return NextResponse.json({ error: "viewer_read_only" }, { status: 403 });
    }
    throw err;
  }

  if (outcome === "not_found") {
    return NextResponse.json({ error: "listing not found" }, { status: 404 });
  }
  if (outcome === "sample") {
    return NextResponse.json({ error: "sample_read_only" }, { status: 403 });
  }
  if (outcome === "invalid_order") {
    return NextResponse.json({ error: "invalid_order" }, { status: 400 });
  }

  return NextResponse.json({ ok: true });
}
