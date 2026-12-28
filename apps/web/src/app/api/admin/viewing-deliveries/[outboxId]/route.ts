import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  getViewingAgentDeliveryStatus,
  reconcileViewingAgentDelivery,
  recordAdminAction,
  ViewingAgentDeliveryConflictError,
  ViewingAgentDeliveryTokenLostError,
} from '@reeltor/db';
import { adminGuard } from '@/lib/admin';
import { isUuid } from '@/lib/uuid';

const Body = z.discriminatedUnion('outcome', [
  z.object({
    leaseReference: z.string().regex(/^[a-f0-9]{64}$/),
    outcome: z.literal('confirmed_sent'),
    providerMessageId: z.string().trim().min(1).max(255),
    reason: z.string().trim().min(12).max(500).regex(/^[^\r\n\0]+$/),
  }).strict(),
  z.object({
    leaseReference: z.string().regex(/^[a-f0-9]{64}$/),
    outcome: z.literal('confirmed_not_sent'),
    reason: z.string().trim().min(12).max(500).regex(/^[^\r\n\0]+$/),
  }).strict(),
]);

export async function GET(
  _request: Request,
  context: { params: Promise<{ outboxId: string }> },
) {
  const guard = await adminGuard();
  if ('response' in guard) return guard.response;
  const { outboxId } = await context.params;
  if (!isUuid(outboxId)) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  return NextResponse.json(await getViewingAgentDeliveryStatus(outboxId));
}

export async function POST(
  request: Request,
  context: { params: Promise<{ outboxId: string }> },
) {
  const guard = await adminGuard();
  if ('response' in guard) return guard.response;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_reconciliation' }, { status: 400 });
  }
  const { outboxId } = await context.params;
  if (!isUuid(outboxId)) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  await recordAdminAction({
    actorUserId: guard.actor.id,
    actorEmail: guard.actor.email,
    action: 'viewing_agent_delivery.reconcile.intent',
    targetType: 'job_outbox',
    targetId: outboxId,
    metadata: { outcome: parsed.data.outcome, reason: parsed.data.reason },
  });
  try {
    const result = await reconcileViewingAgentDelivery({
      outboxId,
      leaseReference: parsed.data.leaseReference,
      reason: parsed.data.reason,
      outcome: parsed.data.outcome === 'confirmed_sent'
        ? {
            status: 'accepted',
            providerMessageId: parsed.data.providerMessageId,
          }
        : { status: 'not_sent' },
      completionAudit: {
        actorUserId: guard.actor.id,
        actorEmail: guard.actor.email,
        outcome: parsed.data.outcome,
      },
    });
    return NextResponse.json({ ok: true, idempotent: result === 'already_reconciled' });
  } catch (error) {
    if (
      error instanceof ViewingAgentDeliveryTokenLostError ||
      error instanceof ViewingAgentDeliveryConflictError
    ) {
      return NextResponse.json({ error: 'stale_or_conflicting_reconciliation' }, {
        status: 409,
      });
    }
    throw error;
  }
}
