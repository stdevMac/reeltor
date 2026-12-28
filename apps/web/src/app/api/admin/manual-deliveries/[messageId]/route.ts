import { NextResponse } from 'next/server';
import { z } from 'zod';
import { recordAdminAction } from '@reeltor/db';
import { adminGuard } from '@/lib/admin';
import {
  getManualDeliveryOperatorStatus,
  ManualDeliveryOperatorTokenLostError,
  reconcileManualDeliveryOperator,
} from '@/lib/manual-delivery-operator';
import { isUuid } from '@/lib/uuid';

const Body = z
  .discriminatedUnion('outcome', [
    z
      .object({
        leaseReference: z.string().regex(/^[a-f0-9]{64}$/),
        outcome: z.literal('confirmed_success'),
        providerMessageId: z.string().min(1).max(255),
        reason: z.string().min(12).max(500).regex(/^[^\r\n\0]+$/),
      })
      .strict(),
    z
      .object({
        leaseReference: z.string().regex(/^[a-f0-9]{64}$/),
        outcome: z.literal('confirmed_failure'),
        errorCode: z.string().min(1).max(100).regex(/^[a-z0-9_]+$/).optional(),
        reason: z.string().min(12).max(500).regex(/^[^\r\n\0]+$/),
      })
      .strict(),
  ]);

export async function GET(
  _request: Request,
  context: { params: Promise<{ messageId: string }> },
) {
  const guard = await adminGuard();
  if ('response' in guard) return guard.response;
  const { messageId } = await context.params;
  if (!isUuid(messageId)) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  return NextResponse.json(await getManualDeliveryOperatorStatus(messageId));
}

export async function POST(
  request: Request,
  context: { params: Promise<{ messageId: string }> },
) {
  const guard = await adminGuard();
  if ('response' in guard) return guard.response;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_reconciliation' }, { status: 400 });
  }
  const { messageId } = await context.params;
  if (!isUuid(messageId)) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  const status = await getManualDeliveryOperatorStatus(messageId);
  if (status.state !== 'in_flight' && status.state !== 'delivery_unknown') {
    return NextResponse.json({ error: 'not_reconcilable' }, { status: 409 });
  }
  await recordAdminAction({
    actorUserId: guard.actor.id,
    actorEmail: guard.actor.email,
    action: 'manual_delivery.reconcile.intent',
    targetType: 'message',
    targetId: messageId,
    metadata: {
      outcome: parsed.data.outcome,
      reason: parsed.data.reason,
    },
  });
  try {
    await reconcileManualDeliveryOperator({
      messageId,
      leaseReference: parsed.data.leaseReference,
      reason: parsed.data.reason,
      outcome:
        parsed.data.outcome === 'confirmed_success'
          ? {
              status: 'accepted',
              providerMessageId: parsed.data.providerMessageId,
            }
          : {
              status: 'failed',
              errorCode: parsed.data.errorCode ?? 'provider_rejected',
            },
    });
  } catch (error) {
    if (error instanceof ManualDeliveryOperatorTokenLostError) {
      return NextResponse.json({ error: 'stale_reconciliation' }, { status: 409 });
    }
    throw error;
  }
  await recordAdminAction({
    actorUserId: guard.actor.id,
    actorEmail: guard.actor.email,
    action: 'manual_delivery.reconciled',
    targetType: 'message',
    targetId: messageId,
    metadata: { outcome: parsed.data.outcome },
  });
  return NextResponse.json({ ok: true });
}
