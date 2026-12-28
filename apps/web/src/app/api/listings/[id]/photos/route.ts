import { removeStoredPhotoLocation } from "@reeltor/media/photo-location";
import { NextResponse } from "next/server";
import { and, asc, eq, max as drizzleMax } from "drizzle-orm";
import { z } from "zod";
import {
  db,
  actorRecordPredicate,
  aggregateRecordPredicate,
  classificationCapForWorkspace,
  consumeWorkspaceUploadIntent,
  insertOutbox,
  lockWorkspaceTransition,
  listingPhotos,
  listings,
  reserveClassifications,
  resolveWorkspaceScope,
  WorkspaceMutationViewerError,
} from "@reeltor/db";
import { deleteObject, headObject, publicDownload } from "@reeltor/storage-notify/r2";
import { withAuth } from "@/lib/api";
import { assertNotViewer, ViewerReadOnlyError } from "@/lib/org-context";
import { isOwnUploadKey } from "@/lib/r2-key-guard";
import {
  evaluatePhotoAttachment,
  photoAttachErrorBody,
} from "@/lib/upload-policy";
import { toPublicListingPhoto } from "@/lib/listing-photos-api-payload";
import { publicListingPhotoColumns } from "@/lib/listing-photos-columns";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const PostBody = z.object({
  r2Key: z.string().min(1).max(400),
  intentToken: z.string().guid().optional(),
  caption: z.string().max(280).optional(),
  isPublic: z.boolean().optional(),
});

/** Best-effort orphan cleanup when an uploaded object fails attachment policy. */
async function cleanupOrphanObject(key: string): Promise<void> {
  try {
    await deleteObject(key);
  } catch (err) {
    console.error("[photos.route] orphan cleanup failed", {
      key,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export const GET = withAuth(async (user, _req, ctx: RouteContext) => {
  const { id: listingId } = await ctx.params;
  const scope = await resolveWorkspaceScope(user.id);
  const [owned] = await db
    .select({ id: listings.id })
    .from(listings)
    .where(
      and(
        eq(listings.id, listingId),
        aggregateRecordPredicate(scope, listings),
      ),
    );
  if (!owned) {
    return NextResponse.json({ error: "listing not found" }, { status: 404 });
  }
  const rows = await db
    .select(publicListingPhotoColumns)
    .from(listingPhotos)
    .where(eq(listingPhotos.listingId, listingId))
    .orderBy(asc(listingPhotos.orderIndex));
  // Resolve download URLs for the original + touched-up image so the UI can
  // render them without a separate proxy route. publicDownload serves from the
  // R2 public base URL (custom domain) when configured; presigned
  // *.r2.cloudflarestorage.com URLs do NOT load as <img> in this deployment.
  const photos = await Promise.all(
    rows.map(async (p) => {
      let url: string | null = null;
      let touchedUrl: string | null = null;
      try {
        url = await publicDownload(p.r2Key, 3600);
      } catch {
        url = null;
      }
      if (p.touchedUpR2Key) {
        try {
          touchedUrl = await publicDownload(p.touchedUpR2Key, 3600);
        } catch {
          touchedUrl = null;
        }
      }
      return toPublicListingPhoto(p, { url, touchedUrl });
    }),
  );
  return NextResponse.json({ photos });
});

export const POST = withAuth(async (user, req, ctx: RouteContext) => {
  const { id: listingId } = await ctx.params;

  // Read-only team members (role 'viewer') cannot attach photos to org
  // listings. No-op for solo agents and manager/agent members. Reject before
  // any DB work or R2 side-effect.
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: "viewer_read_only" }, { status: 403 });
    }
    throw err;
  }
  const scope = await resolveWorkspaceScope(user.id);

  const [owned] = await db
    .select({
      id: listings.id,
      orgId: listings.orgId,
      isSample: listings.isSample,
    })
    .from(listings)
    .where(
      and(eq(listings.id, listingId), actorRecordPredicate(scope, listings)),
    );
  if (!owned) {
    return NextResponse.json({ error: "listing not found" }, { status: 404 });
  }
  if (owned.isSample) {
    return NextResponse.json({ error: "sample_read_only" }, { status: 403 });
  }
  const parsed = PostBody.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid body", details: parsed.error.message },
      { status: 400 },
    );
  }

  const r2Key = parsed.data.r2Key;

  // SECURITY (H2/H4/H10 IDOR): the r2Key MUST belong to this user's upload
  // namespace. Without this an authenticated agent could attach ANOTHER
  // tenant's uploaded object and exfiltrate it across their public /p, /u, /v
  // pages (isPublic defaults true; listPublicListingPhotos serves it).
  const ownsKey = isOwnUploadKey(user.id, r2Key);

  // Server-side HeadObject — never trust client-declared size/MIME.
  const metadata = ownsKey ? await headObject(r2Key) : null;

  const existing = await db
    .select({ r2Key: listingPhotos.r2Key })
    .from(listingPhotos)
    .where(eq(listingPhotos.listingId, listingId));

  // Also reject if this exact key is already attached to ANY listing (unique
  // attachment of a single uploaded object).
  const [globalDup] = ownsKey
    ? await db
        .select({ id: listingPhotos.id })
        .from(listingPhotos)
        .where(eq(listingPhotos.r2Key, r2Key))
        .limit(1)
    : [];

  const existingKeys = new Set(existing.map((r) => r.r2Key));
  if (globalDup) existingKeys.add(r2Key);

  const policy = evaluatePhotoAttachment({
    ownsKey,
    metadata: metadata
      ? {
          sizeBytes: metadata.sizeBytes,
          contentType: metadata.contentType,
          checksum: metadata.checksum,
          lastModified: metadata.lastModified,
        }
      : null,
    r2Key,
    existingPhotoCount: existing.length,
    existingKeys,
  });

  if (!policy.ok) {
    // Invalid objects that live in our namespace are storage orphans — delete
    // them so a failed attach doesn't leave billable garbage in R2.
    if (
      ownsKey &&
      policy.error !== "invalid_key" &&
      policy.error !== "duplicate_key" &&
      policy.error !== "duplicate_checksum" &&
      policy.error !== "photo_cap_exceeded"
    ) {
      await cleanupOrphanObject(r2Key);
    }
    return NextResponse.json(photoAttachErrorBody(policy), {
      status: policy.status,
    });
  }

  if (!parsed.data.intentToken) {
    return NextResponse.json(
      { error: "upload_intent_required" },
      { status: 409 },
    );
  }

  // Domain row + classify-photo outbox event in one transaction so process
  // death between insert and enqueue cannot strand an unclassified photo
  // without a durable publication event. The workspace transition lock must
  // precede the authoritative scope read and remain held through both writes;
  // otherwise Team creation can migrate the listing after the preflight read
  // while this transaction still publishes a late Personal payload.
  let outcome;
  try {
    outcome = await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, user.id);
      const currentScope = await resolveWorkspaceScope(user.id, tx);
      if (
        currentScope.kind === "organization" &&
        currentScope.role === "viewer"
      ) {
        throw new WorkspaceMutationViewerError();
      }
      const [currentOwned] = await tx
        .select({ id: listings.id, orgId: listings.orgId })
        .from(listings)
        .where(
          and(
            eq(listings.id, listingId),
            actorRecordPredicate(currentScope, listings),
          ),
        )
        .limit(1);
      if (!currentOwned) {
        throw new Error("listing workspace changed before photo attachment");
      }
      const consumed = await consumeWorkspaceUploadIntent(tx, {
        userId: user.id,
        intentToken: parsed.data.intentToken!,
        purpose: "generic",
        objectKey: r2Key,
        observedContentType: metadata?.contentType ?? "",
        observedBytes: metadata?.sizeBytes ?? -1,
      });
      if (!consumed.ok) {
        return { ok: false as const, reason: consumed.reason };
      }

      // Append to the end. (Re-ordering is a separate endpoint to keep this
      // clean.) Compute the index under the same transaction as the insert.
      const [maxRow] = await tx
        .select({ next: drizzleMax(listingPhotos.orderIndex) })
        .from(listingPhotos)
        .where(eq(listingPhotos.listingId, listingId));
      const orderIndex = (maxRow?.next ?? -1) + 1;
      const [photo] = await tx
        .insert(listingPhotos)
        .values({
          listingId,
          r2Key,
          caption: parsed.data.caption ?? null,
          isPublic: parsed.data.isPublic ?? true,
          orderIndex,
        })
        .returning(publicListingPhotoColumns);
      if (!photo) {
        throw new Error("photo insert returned no row");
      }
      // Hard-bound monthly AI classification pool. Empty pool skips enqueue
      // silently: the photo still attaches and the agent can tag it by hand.
      const budget = await reserveClassifications(tx, {
        userId: user.id,
        orgId: currentOwned.orgId,
        count: 1,
        cap: classificationCapForWorkspace(),
      });
      if (budget.granted > 0) {
        await insertOutbox(tx, {
          topic: "classify-photo",
          // BullMQ-safe: jobId === dedupeKey and custom ids cannot contain `:`.
          dedupeKey: `classify-photo_${photo.id}`,
          payload: {
            photoId: photo.id,
            userId: user.id,
            orgId: currentOwned.orgId,
            listingId,
            classificationGeneration: 1,
          },
        });
      }
      return { ok: true as const, photo };
    });
  } catch (err) {
    if (err instanceof WorkspaceMutationViewerError) {
      return NextResponse.json({ error: "viewer_read_only" }, { status: 403 });
    }
    throw err;
  }

  if (!outcome.ok) {
    return NextResponse.json(
      { error: "upload_intent_invalid", reason: outcome.reason },
      { status: 409 },
    );
  }

  await removeStoredPhotoLocation(r2Key);

  return NextResponse.json(
    { photo: toPublicListingPhoto(outcome.photo) },
    { status: 201 },
  );
});
