import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { and, eq, sql } from 'drizzle-orm';
import {
  actorRecordPredicate,
  checkAndIncrementUsage,
  db,
  enqueueCleanupJobs,
  getOrgContext,
  listingPhotos,
  listings,
  lockWorkspaceTransition,
  notifyMemberCapReached,
  recordMediaAiDisclosure,
  resolveWorkspaceScope,
  utcMonthPeriodKey,
  workspaceOrgId,
} from '@reeltor/db';
import {
  deleteObject,
  getObjectBuffer,
  putObject,
} from '@reeltor/storage-notify/r2';
import {
  touchupImage,
  TOUCHUP_MODEL_ID,
  type TouchupPreset,
} from '@reeltor/media/touchup';
import { withAuth } from '@/lib/api';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { validateCustomPrompt } from '@/lib/touchup-prompt-guard';

export const runtime = 'nodejs';

const RL_LIMIT = 30;
const RL_WINDOW_S = 60;

const VALID_PRESETS: TouchupPreset[] = [
  'auto_enhance',
  'declutter',
  'sky_replace',
  'virtual_stage',
  'blemish_removal',
];

let afterExternalWriteForTests:
  | ((tx?: Pick<typeof db, 'select'>) => Promise<void>)
  | null = null;

async function compensateTouchupCandidate(
  userId: string,
  r2Key: string,
): Promise<void> {
  try {
    await deleteObject(r2Key);
  } catch (deleteErr) {
    await db.transaction(async (cleanupTx) => {
      await enqueueCleanupJobs(cleanupTx, [
        {
          userIdSnapshot: userId,
          kind: 'r2_delete',
          payload: { keys: [r2Key] },
        },
      ]);
    });
    console.error('[touchup] candidate cleanup failed; queued retry', {
      userId,
      r2Key,
      deleteErr,
    });
  }
}

export function __setTouchupAfterExternalWriteForTests(
  hook: ((tx?: Pick<typeof db, 'select'>) => Promise<void>) | null,
): void {
  afterExternalWriteForTests = hook;
}

interface RouteContext {
  params: Promise<{ id: string; photoId: string }>;
}

export const POST = withAuth(async (
  user,
  req,
  ctx: RouteContext,
): Promise<NextResponse> => {
  const { id: listingId, photoId } = await ctx.params;

  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }
  const scope = await resolveWorkspaceScope(user.id);

  const rl = await checkRateLimit(`touchup:${user.id}`, RL_LIMIT, RL_WINDOW_S);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAfter: rl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  const [listing] = await db
    .select()
    .from(listings)
    .where(
      and(eq(listings.id, listingId), actorRecordPredicate(scope, listings)),
    );
  if (!listing) {
    return NextResponse.json({ error: 'listing not found' }, { status: 404 });
  }
  if (listing.isSample) {
    return NextResponse.json({ error: 'sample_read_only' }, { status: 403 });
  }

  const [photo] = await db
    .select()
    .from(listingPhotos)
    .where(
      and(
        eq(listingPhotos.id, photoId),
        eq(listingPhotos.listingId, listingId),
      ),
    );
  if (!photo) {
    return NextResponse.json({ error: 'photo not found' }, { status: 404 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    preset?: string;
    customPrompt?: string;
  };
  // An unknown preset must not silently become a generative edit.
  if (
    body.preset !== undefined &&
    !VALID_PRESETS.includes(body.preset as TouchupPreset)
  ) {
    return NextResponse.json({ error: 'invalid_preset' }, { status: 400 });
  }
  const preset = (body.preset as TouchupPreset | undefined) ?? 'declutter';

  if (typeof body.customPrompt === 'string') {
    const guard = validateCustomPrompt(body.customPrompt);
    if (!guard.ok) {
      console.warn('[touchup] customPrompt rejected', {
        reason: guard.reason,
        userId: user.id,
      });
      return NextResponse.json(
        { error: 'invalid_custom_prompt', reason: guard.reason },
        { status: 400 },
      );
    }
  }

  // Optional per-member monthly quota for brokerages.
  const orgId = workspaceOrgId(scope);
  if (orgId) {
    const orgCtx = await getOrgContext(user.id);
    const cap = orgCtx?.membership.monthlyTouchupCap ?? null;
    if (cap !== null) {
      const usage = await checkAndIncrementUsage({
        ownerUserId: orgCtx!.org.ownerUserId,
        orgId,
        memberUserId: user.id,
        kind: 'touchup',
        periodKey: utcMonthPeriodKey(),
        cap,
      });
      if (!usage.allowed) {
        await notifyMemberCapReached(user.id, 'touchup');
        return NextResponse.json(
          { error: 'cap_reached', kind: 'touchup', cap },
          { status: 429 },
        );
      }
    }
  }

  const attemptToken = randomUUID();

  try {
    const sourceBytes = await getObjectBuffer(photo.r2Key);
    const result = await touchupImage({
      imageBytes: sourceBytes,
      filename: photo.r2Key,
      preset,
      customPrompt: body.customPrompt,
    });

    const ext = result.mimeType.endsWith('png')
      ? 'png'
      : result.mimeType.endsWith('webp')
        ? 'webp'
        : 'jpg';

    let key: string | null = null;
    for (let attempt = 0; attempt < 3 && key === null; attempt++) {
      let uploadedKey: string | null = null;
      let uploadedOwnerId: string | null = null;
      try {
        const persisted = await db.transaction(async (tx) => {
          await lockWorkspaceTransition(tx, user.id);
          const currentScope = await resolveWorkspaceScope(user.id, tx);
          const [observedListing] = await tx
            .select({ userId: listings.userId, orgId: listings.orgId })
            .from(listings)
            .where(
              and(
                eq(listings.id, listing.id),
                actorRecordPredicate(currentScope, listings),
              ),
            )
            .limit(1);
          if (!observedListing) return null;
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtextextended(${`account-delete:${observedListing.userId}`}, 0))`,
          );
          const [currentListing] = await tx
            .select({ userId: listings.userId, orgId: listings.orgId })
            .from(listings)
            .where(
              and(
                eq(listings.id, listing.id),
                eq(listings.userId, observedListing.userId),
                actorRecordPredicate(currentScope, listings),
              ),
            )
            .for('update')
            .limit(1);
          if (!currentListing) return null;
          const [currentPhoto] = await tx
            .select({ id: listingPhotos.id })
            .from(listingPhotos)
            .where(
              and(
                eq(listingPhotos.id, photo.id),
                eq(listingPhotos.listingId, listing.id),
              ),
            )
            .for('update')
            .limit(1);
          if (!currentPhoto) {
            throw new Error('photo removed before touch-up upload');
          }

          const candidateKey = `users/${currentListing.userId}/listings/${listing.id}/photos/${photo.id}.${attemptToken}.touchup.${ext}`;
          uploadedKey = candidateKey;
          uploadedOwnerId = currentListing.userId;
          await putObject(candidateKey, result.bytes, result.mimeType);
          try {
            const [updatedPhoto] = await tx
              .update(listingPhotos)
              .set({ touchedUpR2Key: candidateKey })
              .where(
                and(
                  eq(listingPhotos.id, photo.id),
                  eq(listingPhotos.listingId, listing.id),
                ),
              )
              .returning({ id: listingPhotos.id });
            if (!updatedPhoto) {
              throw new Error('photo removed before touch-up key persistence');
            }
            await afterExternalWriteForTests?.(tx);
            // The local Sharp auto-enhance is not an AI edit: no disclosure.
            if (result.generative) {
              await recordMediaAiDisclosure(tx, {
                userId: currentListing.userId,
                orgId: currentListing.orgId,
                subjectKind: 'listing_photo',
                subjectId: photo.id,
                originalR2Key: photo.r2Key,
                alteredR2Key: candidateKey,
                provider: 'openrouter',
                model: result.model ?? TOUCHUP_MODEL_ID,
                technique: body.customPrompt ? `${preset}+custom` : preset,
              });
            }
          } catch (persistError) {
            await compensateTouchupCandidate(
              currentListing.userId,
              candidateKey,
            );
            uploadedKey = null;
            uploadedOwnerId = null;
            throw persistError;
          }
          return candidateKey;
        });
        key = persisted;
      } catch (persistError) {
        if (uploadedKey && uploadedOwnerId) {
          await compensateTouchupCandidate(uploadedOwnerId, uploadedKey);
        }
        throw persistError;
      }
    }
    if (!key) {
      throw new Error('listing assignment changed during touch-up upload');
    }

    return NextResponse.json({ ok: true as const, touchedKey: key, preset });
  } catch (err) {
    console.error('[touchup] provider failed', {
      userId: user.id,
      photoId,
      err: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({ error: 'touchup_failed' }, { status: 502 });
  }
});
