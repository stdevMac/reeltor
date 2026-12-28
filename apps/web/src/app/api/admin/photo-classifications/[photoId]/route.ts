import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  getPhotoClassificationOperatorStatus,
  PhotoClassificationReconciliationConflictError,
  reconcilePhotoClassificationOperator,
  recordAdminAction,
} from '@reeltor/db';
import { adminGuard } from '@/lib/admin';
import { isUuid } from '@/lib/uuid';

const RoomTag = z.enum([
  'general',
  'kitchen',
  'bathroom',
  'bedroom',
  'living',
  'dining',
  'balcony',
  'hallway',
  'exterior',
  'pool',
  'garage',
  'laundry',
  'closet',
  'office',
]);
const Body = z.discriminatedUnion('outcome', [
  z
    .object({
      attemptReference: z.string().regex(/^[a-f0-9]{64}$/),
      outcome: z.literal('confirmed_success'),
      roomTag: RoomTag,
      reason: z.string().trim().min(12).max(500).regex(/^[^\x00-\x1f\x7f]+$/u),
    })
    .strict(),
  z
    .object({
      attemptReference: z.string().regex(/^[a-f0-9]{64}$/),
      outcome: z.literal('confirmed_not_completed'),
      reason: z.string().trim().min(12).max(500).regex(/^[^\x00-\x1f\x7f]+$/u),
    })
    .strict(),
]);

export async function GET(
  _request: Request,
  context: { params: Promise<{ photoId: string }> },
) {
  const guard = await adminGuard();
  if ('response' in guard) return guard.response;
  const { photoId } = await context.params;
  if (!isUuid(photoId)) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  return NextResponse.json(
    await getPhotoClassificationOperatorStatus(photoId),
  );
}

export async function POST(
  request: Request,
  context: { params: Promise<{ photoId: string }> },
) {
  const guard = await adminGuard();
  if ('response' in guard) return guard.response;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'invalid_reconciliation' },
      { status: 400 },
    );
  }
  const { photoId } = await context.params;
  if (!isUuid(photoId)) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  await recordAdminAction({
    actorUserId: guard.actor.id,
    actorEmail: guard.actor.email,
    action: 'photo_classification.reconcile.intent',
    targetType: 'listing_photo',
    targetId: photoId,
    metadata: {
      attemptReference: parsed.data.attemptReference,
      outcome: parsed.data.outcome,
      reason: parsed.data.reason,
    },
  });
  try {
    const result = await reconcilePhotoClassificationOperator({
      photoId,
      attemptReference: parsed.data.attemptReference,
      reason: parsed.data.reason,
      outcome:
        parsed.data.outcome === 'confirmed_success'
          ? { status: 'accepted', roomTag: parsed.data.roomTag }
          : { status: 'not_completed' },
      audit: {
        actorUserId: guard.actor.id,
        actorEmail: guard.actor.email,
      },
    });
    return NextResponse.json({
      ok: true,
      idempotent: result === 'already_reconciled',
    });
  } catch (error) {
    if (error instanceof PhotoClassificationReconciliationConflictError) {
      return NextResponse.json(
        { error: 'stale_or_conflicting_reconciliation' },
        { status: 409 },
      );
    }
    throw error;
  }
}
