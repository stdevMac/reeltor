import { NextResponse } from 'next/server';
import { z } from 'zod';
import * as Sentry from '@sentry/nextjs';
import {
  checkAndIncrementUsage,
  db,
  getOrgContext,
  insertOutbox,
  lockWorkspaceTransition,
  notifyMemberCapReached,
  resolveWorkspaceScope,
  utcMonthPeriodKey,
  videos,
  workspaceOrgId,
} from '@reeltor/db';
import { withAuth } from '@/lib/api';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { isOwnUploadKey } from '@/lib/r2-key-guard';
import { checkUploadedObjectSize } from '@/lib/upload-object-size';

export const runtime = 'nodejs';

const Body = z.object({
  inputType: z.literal('upload'),
  sourcePhotos: z.array(z.string()).optional(),
  vibe: z.enum(['cinematic', 'warm', 'modern']).default('cinematic'),
  voiceover: z.boolean().default(true),
  listingMetaOverride: z
    .object({
      address: z.string().optional(),
      city: z.string().optional(),
      price: z.string().optional(),
      beds: z.number().optional(),
      baths: z.number().optional(),
      sqft: z.number().optional(),
      sqm: z.number().optional(),
    })
    .partial()
    .optional(),
});

const RL_LIMIT = 10;
const RL_WINDOW_S = 60;

export const POST = withAuth(async (user, req) => {
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }

  const rl = await checkRateLimit(
    `videos-post:${user.id}`,
    RL_LIMIT,
    RL_WINDOW_S,
  );
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAfter: rl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await req.json());
  } catch (err) {
    return NextResponse.json(
      { error: 'invalid body', details: String(err) },
      { status: 400 },
    );
  }

  if (!body.sourcePhotos?.length) {
    return NextResponse.json(
      { error: 'sourcePhotos required' },
      { status: 400 },
    );
  }

  if (body.sourcePhotos.some((key) => !isOwnUploadKey(user.id, key))) {
    return NextResponse.json({ error: 'invalid_key' }, { status: 400 });
  }
  for (const key of body.sourcePhotos) {
    const sizeCheck = await checkUploadedObjectSize(key);
    if (!sizeCheck.ok) {
      return NextResponse.json(
        sizeCheck.error === 'file_too_large'
          ? {
              error: sizeCheck.error,
              maxBytes: sizeCheck.maxBytes,
              gotBytes: sizeCheck.gotBytes,
            }
          : { error: sizeCheck.error },
        { status: sizeCheck.status },
      );
    }
  }

  let video;
  try {
    const outcome = await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, user.id);
      const currentScope = await resolveWorkspaceScope(user.id, tx);
      const orgId = workspaceOrgId(currentScope);

      if (orgId) {
        const orgCtx = await getOrgContext(user.id);
        const cap = orgCtx?.membership.monthlyVideoCap ?? null;
        if (cap !== null) {
          const usage = await checkAndIncrementUsage(
            {
              ownerUserId: orgCtx!.org.ownerUserId,
              orgId,
              memberUserId: user.id,
              kind: 'video',
              periodKey: utcMonthPeriodKey(),
              cap,
            },
            tx,
          );
          if (!usage.allowed) {
            return { capReached: true as const, cap };
          }
        }
      }

      const [row] = await tx
        .insert(videos)
        .values({
          userId: user.id,
          orgId,
          status: 'queued',
          inputType: 'upload',
          sourceUrl: null,
          sourcePhotos: body.sourcePhotos ?? [],
          listingMeta: (body.listingMetaOverride ?? {}) as Record<
            string,
            unknown
          >,
          vibe: body.vibe,
          voiceover: body.voiceover,
        })
        .returning();
      if (!row) throw new Error('failed to insert video');
      await insertOutbox(tx, {
        topic: 'process-video',
        dedupeKey: `process-video_${row.id}_${row.attemptToken}`,
        payload: { videoId: row.id, attemptToken: row.attemptToken },
      });
      return { capReached: false as const, row };
    });

    if (outcome.capReached) {
      await notifyMemberCapReached(user.id, 'video');
      return NextResponse.json(
        { error: 'cap_reached', kind: 'video', cap: outcome.cap },
        { status: 429 },
      );
    }
    video = outcome.row;
  } catch (err) {
    Sentry.captureException(err, {
      tags: { area: 'video-create' },
      extra: { userId: user.id },
    });
    return NextResponse.json({ error: 'video_create_failed' }, { status: 500 });
  }

  return NextResponse.json({ id: video.id });
});
