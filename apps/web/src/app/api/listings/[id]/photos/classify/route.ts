import { NextResponse } from "next/server";
import { and, asc, eq, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import {
  actorRecordPredicate,
  classificationCapForWorkspace,
  db,
  insertOutbox,
  jobOutbox,
  listingPhotos,
  listings,
  lockWorkspaceTransition,
  reserveClassifications,
  resolveWorkspaceScope,
  WorkspaceMutationViewerError,
} from "@reeltor/db";
import { withAuth } from "@/lib/api";
import { assertNotViewer, ViewerReadOnlyError } from "@/lib/org-context";
import { checkRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

const RL_LIMIT = 10;
const RL_WINDOW_S = 60;
const MAX_PHOTOS = 30;

interface RouteContext {
  params: Promise<{ id: string }>;
}

export const POST = withAuth(async (user, _req, ctx: RouteContext) => {
  const { id: listingId } = await ctx.params;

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
    .select({ id: listings.id, isSample: listings.isSample })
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

  const rl = await checkRateLimit(`classify:${user.id}`, RL_LIMIT, RL_WINDOW_S);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "rate_limited", retryAfter: rl.retryAfter },
      { status: 429, headers: { "Retry-After": String(rl.retryAfter) } },
    );
  }

  try {
    const outcome = await db.transaction(async (tx) => {
      // The transition lock serializes this authority read and all scheduled
      // work with Team creation/deletion and role changes. A preflight Viewer
      // check alone is insufficient because the role can change while the
      // request is waiting on rate/subscription checks.
      await lockWorkspaceTransition(tx, user.id);
      const currentScope = await resolveWorkspaceScope(user.id, tx);
      if (
        currentScope.kind === "organization" &&
        currentScope.role === "viewer"
      ) {
        throw new WorkspaceMutationViewerError();
      }
      const [currentListing] = await tx
        .select({
          id: listings.id,
          orgId: listings.orgId,
          isSample: listings.isSample,
        })
        .from(listings)
        .where(
          and(
            eq(listings.id, listingId),
            actorRecordPredicate(currentScope, listings),
          ),
        )
        .limit(1);
      if (!currentListing) return { kind: "not_found" as const };
      if (currentListing.isSample) return { kind: "sample" as const };

      // Already-classified photos are resumable no-ops. Pending rows retain a
      // stable initial job id; failed rows begin a new generation exactly once
      // under the workspace lock. A concurrent retry sees the row as pending
      // and dedupes against the original id instead of spawning another job.
      const photos = await tx
        .select({
          id: listingPhotos.id,
          classificationStatus: listingPhotos.classificationStatus,
          classificationGeneration: listingPhotos.classificationGeneration,
          classificationClaimToken: listingPhotos.classificationClaimToken,
          classificationProviderState:
            listingPhotos.classificationProviderState,
          classificationProviderResult:
            listingPhotos.classificationProviderResult,
        })
        .from(listingPhotos)
        .where(
          and(
            eq(listingPhotos.listingId, listingId),
            ne(listingPhotos.classificationStatus, "classified"),
          ),
        )
        .orderBy(asc(listingPhotos.orderIndex))
        .limit(MAX_PHOTOS);

      const budget = await reserveClassifications(tx, {
        userId: user.id,
        orgId: currentListing.orgId,
        count: photos.length,
        cap: classificationCapForWorkspace(),
      });
      const schedulable = photos.slice(0, budget.granted);

      let queued = 0;
      let finalized = 0;
      for (const photo of schedulable) {
        const currentGeneration = photo.classificationGeneration;
        // Once a provider request may have escaped, a stale claim is NOT
        // evidence that the paid request failed. Quarantine an expired
        // in-flight attempt for operator reconciliation and never advance its
        // generation from this user retry endpoint. A recorded result is
        // finalized immediately on the same generation without provider work.
        if (photo.classificationProviderState !== "not_started") {
          if (photo.classificationProviderState === "result_recorded") {
            const [classified] = await tx
              .update(listingPhotos)
              .set({
                roomTag: sql`${listingPhotos.classificationProviderResult}`,
                classificationStatus: "classified",
                classificationError: null,
                classificationClaimToken: null,
                classificationClaimProtocolVersion: null,
                classificationClaimExpiresAt: null,
                classificationProviderState: "succeeded",
                classifiedAt: new Date(),
              })
              .where(
                and(
                  eq(listingPhotos.id, photo.id),
                  eq(
                    listingPhotos.classificationGeneration,
                    currentGeneration,
                  ),
                  eq(listingPhotos.classificationStatus, "pending"),
                  eq(
                    listingPhotos.classificationProviderState,
                    "result_recorded",
                  ),
                  inArray(listingPhotos.classificationProviderResult, [
                    "general",
                    "kitchen",
                    "bathroom",
                    "bedroom",
                    "living",
                    "dining",
                    "balcony",
                    "hallway",
                    "exterior",
                    "pool",
                    "garage",
                    "laundry",
                    "closet",
                    "office",
                  ]),
                ),
              )
              .returning({ id: listingPhotos.id });
            if (classified) finalized++;
            continue;
          }
          if (photo.classificationProviderState === "in_flight") {
            await tx
              .update(listingPhotos)
              .set({
                classificationStatus: "failed",
                classificationClaimToken: null,
                classificationClaimProtocolVersion: null,
                classificationClaimExpiresAt: null,
                classificationProviderState: "outcome_unknown",
                classificationError: "classification_outcome_unknown",
              })
              .where(
                and(
                  eq(listingPhotos.id, photo.id),
                  eq(
                    listingPhotos.classificationGeneration,
                    currentGeneration,
                  ),
                  eq(listingPhotos.classificationStatus, "pending"),
                  eq(listingPhotos.classificationProviderState, "in_flight"),
                  or(
                    isNull(listingPhotos.classificationClaimToken),
                    lte(
                      listingPhotos.classificationClaimExpiresAt,
                      sql`clock_timestamp()`,
                    ),
                  ),
                ),
              );
          }
          continue;
        }
        const [recoveredStaleClaim] =
          photo.classificationStatus === "pending"
            ? await tx
                .update(listingPhotos)
                .set({
                  classificationStatus: "failed",
                  classificationClaimToken: null,
                  classificationClaimProtocolVersion: null,
                  classificationClaimExpiresAt: null,
                  classificationError: "classification_claim_expired",
                })
                .where(
                  and(
                    eq(listingPhotos.id, photo.id),
                    eq(
                      listingPhotos.classificationGeneration,
                      currentGeneration,
                    ),
                    eq(listingPhotos.classificationStatus, "pending"),
                    isNotNull(listingPhotos.classificationClaimToken),
                    lte(
                      listingPhotos.classificationClaimExpiresAt,
                      sql`clock_timestamp()`,
                    ),
                  ),
                )
                .returning({ id: listingPhotos.id })
            : [];
        const isFailed =
          photo.classificationStatus === "failed" ||
          Boolean(recoveredStaleClaim);
        const currentDedupeKey =
          currentGeneration === 1
            ? `classify-photo_${photo.id}`
            : `classify-photo_${photo.id}_g${currentGeneration}`;
        const [currentEvent] = await tx
          .select({ id: jobOutbox.id, status: jobOutbox.status })
          .from(jobOutbox)
          .where(
            and(
              eq(jobOutbox.topic, "classify-photo"),
              eq(jobOutbox.dedupeKey, currentDedupeKey),
            ),
          )
          .limit(1);

        if (isFailed) {
          const nextGeneration = currentGeneration + 1;
          const [advanced] = await tx
            .update(listingPhotos)
            .set({
              classificationStatus: "pending",
              classificationGeneration: nextGeneration,
              classificationClaimToken: null,
              classificationClaimProtocolVersion: null,
              classificationClaimExpiresAt: null,
              classificationError: null,
              classifiedAt: null,
            })
            .where(
              and(
                eq(listingPhotos.id, photo.id),
                eq(listingPhotos.classificationGeneration, currentGeneration),
                eq(listingPhotos.classificationStatus, "failed"),
              ),
            )
            .returning({ id: listingPhotos.id });
          if (!advanced) continue;
          await insertOutbox(tx, {
            topic: "classify-photo",
            dedupeKey: `classify-photo_${photo.id}_g${nextGeneration}`,
            payload: {
              photoId: photo.id,
              userId: user.id,
              orgId: currentListing.orgId,
              listingId,
              classificationGeneration: nextGeneration,
            },
          });
          queued++;
          continue;
        }

        // An accepted BullMQ job may coexist with an outbox dead-letter after
        // an ambiguous Redis response. A live provider lease is stronger
        // evidence than the outbox status, so never redrive beneath it.
        if (photo.classificationClaimToken && !recoveredStaleClaim) continue;

        if (currentEvent?.status === "failed") {
          // Publication dead letters are safe to redrive with the SAME job id:
          // if Redis accepted an ambiguous prior add, BullMQ dedupes it. A new
          // generation here could race an already accepted old job.
          await tx
            .update(jobOutbox)
            .set({
              status: "pending",
              attempts: 0,
              availableAt: new Date(),
              claimedAt: null,
              claimToken: null,
              claimedBy: null,
              lastError: null,
              publishedAt: null,
              payload: {
                photoId: photo.id,
                userId: user.id,
                orgId: currentListing.orgId,
                listingId,
                classificationGeneration: currentGeneration,
              },
            })
            .where(
              and(
                eq(jobOutbox.id, currentEvent.id),
                eq(jobOutbox.status, "failed"),
              ),
            );
          queued++;
          continue;
        }
        if (currentEvent) continue;
        await insertOutbox(tx, {
          topic: "classify-photo",
          dedupeKey: currentDedupeKey,
          payload: {
            photoId: photo.id,
            userId: user.id,
            orgId: currentListing.orgId,
            listingId,
            classificationGeneration: currentGeneration,
          },
        });
        queued++;
      }
      return {
        kind: "queued" as const,
        queued,
        finalized,
        capped: budget.granted < photos.length,
        cap: budget.cap,
      };
    });

    if (outcome.kind === "not_found") {
      return NextResponse.json({ error: "listing not found" }, { status: 404 });
    }
    if (outcome.kind === "sample") {
      return NextResponse.json({ error: "sample_read_only" }, { status: 403 });
    }
    return NextResponse.json(
      {
        queued: outcome.queued,
        classified: outcome.finalized,
        failed: 0,
        capped: outcome.capped,
        cap: outcome.cap,
      },
      { status: 202 },
    );
  } catch (err) {
    if (err instanceof WorkspaceMutationViewerError) {
      return NextResponse.json({ error: "viewer_read_only" }, { status: 403 });
    }
    throw err;
  }
});
