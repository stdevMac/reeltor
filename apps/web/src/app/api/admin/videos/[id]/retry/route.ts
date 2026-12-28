import { isUuid } from '@/lib/uuid';
import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import {
  db,
  insertOutbox,
  listings,
  lockWorkspaceTransition,
  recordAdminAction,
  users,
  videos,
} from '@reeltor/db';
import { adminGuard } from '@/lib/admin';
import { checkRateLimit } from '@/lib/rate-limit';

export const runtime = 'nodejs';

export async function POST(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const g = await adminGuard();
  if ('response' in g) return g.response;
  const { id } = await ctx.params;
  if (!isUuid(id)) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  const rl = await checkRateLimit(`admin:video-retry:${g.actor.id}`, 30, 60);
  if (!rl.allowed) {
    return NextResponse.json({ error: 'rate_limited' }, { status: 429 });
  }

  type ClaimResult =
    | { state: 'not_found' }
    | { state: 'not_failed'; status: string }
    | { state: 'in_progress' }
    | { state: 'claimed'; userId: string };

  const [observed] = await db
    .select({ userId: videos.userId, listingId: videos.listingId })
    .from(videos)
    .where(eq(videos.id, id))
    .limit(1);
  if (!observed) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  let currentUserId: string = observed.userId;
  let settled: ClaimResult | { state: 'retry'; userId: string } | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    const lockUserId: string = currentUserId;
    const result: ClaimResult | { state: 'retry'; userId: string } =
      await db.transaction(async (tx) => {
        await lockWorkspaceTransition(tx, lockUserId);
        const [lockedUser] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, lockUserId))
          .for('key share')
          .limit(1);
        if (!lockedUser) {
          const [authoritative] = await tx
            .select({ userId: videos.userId })
            .from(videos)
            .where(eq(videos.id, id))
            .limit(1);
          if (authoritative && authoritative.userId !== lockUserId) {
            return { state: 'retry' as const, userId: authoritative.userId };
          }
          return { state: 'not_found' as const };
        }
        // The same lock the agent's Generate button takes, so the two cannot
        // both start a render for one listing.
        if (observed.listingId) {
          await tx
            .select({ id: listings.id })
            .from(listings)
            .where(eq(listings.id, observed.listingId))
            .for('update');
        }
        const [v] = await tx
          .select({
            id: videos.id,
            status: videos.status,
            userId: videos.userId,
          })
          .from(videos)
          .where(and(eq(videos.id, id), eq(videos.userId, lockUserId)))
          .for('update')
          .limit(1);
        if (!v) {
          const [authoritative] = await tx
            .select({ userId: videos.userId })
            .from(videos)
            .where(eq(videos.id, id))
            .limit(1);
          if (authoritative && authoritative.userId !== lockUserId) {
            return { state: 'retry' as const, userId: authoritative.userId };
          }
          return { state: 'not_found' as const };
        }
        if (v.status !== 'failed') {
          return { state: 'not_failed' as const, status: v.status };
        }
        if (observed.listingId) {
          const [inFlight] = await tx
            .select({ id: videos.id })
            .from(videos)
            .where(
              and(
                eq(videos.listingId, observed.listingId),
                inArray(videos.status, ['queued', 'processing']),
              ),
            )
            .limit(1);
          if (inFlight) return { state: 'in_progress' as const };
        }
        const retryToken = randomUUID();
        const [queued] = await tx
          .update(videos)
          .set({
            status: 'queued',
            error: null,
            completedAt: null,
            attemptToken: retryToken,
          })
          .where(and(eq(videos.id, id), eq(videos.status, 'failed')))
          .returning({ id: videos.id });
        if (!queued) throw new Error('admin retry claim lost');
        await insertOutbox(tx, {
          topic: 'process-video',
          dedupeKey: `process-video_${id}_${retryToken}`,
          payload: { videoId: id, attemptToken: retryToken },
        });
        await recordAdminAction({
          actorUserId: g.actor.id,
          actorEmail: g.actor.email,
          action: 'video.retry',
          targetType: 'video',
          targetId: id,
          metadata: { ownerUserId: v.userId },
          tx,
        });
        return { state: 'claimed' as const, userId: v.userId };
      });
    settled = result;
    if (result.state !== 'retry') break;
    currentUserId = result.userId;
  }

  if (!settled || settled.state === 'retry') {
    return NextResponse.json(
      { error: 'reassignment_conflict' },
      { status: 409 },
    );
  }
  if (settled.state === 'not_found') {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  if (settled.state === 'not_failed') {
    return NextResponse.json(
      { error: 'not_failed', status: settled.status },
      { status: 409 },
    );
  }

  if (settled.state === 'in_progress') {
    return NextResponse.json({ error: 'video_in_progress' }, { status: 409 });
  }

  return NextResponse.json({ ok: true });
}
