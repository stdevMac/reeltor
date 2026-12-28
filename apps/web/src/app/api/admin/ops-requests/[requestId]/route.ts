import { NextResponse } from 'next/server';
import { z } from 'zod';
import { recordAdminAction } from '@reeltor/db';
import { adminGuard } from '@/lib/admin';
import {
  getOpsRequestOperatorStatus,
  OpsRequestTokenLostError,
  reconcileOpsRequestFailure,
  reconcileOpsRequestSuccess,
} from '@/lib/assistant/ops-request-lifecycle';
import { isUuid } from '@/lib/uuid';

const Body = z
  .object({
    leaseReference: z.string().regex(/^[a-f0-9]{64}$/),
    outcome: z.enum(['confirmed_success', 'confirmed_failure']),
    reason: z.string().min(12).max(500).regex(/^[^\r\n\0]+$/),
  })
  .strict();

export async function GET(
  _request: Request,
  context: { params: Promise<{ requestId: string }> },
) {
  const guard = await adminGuard();
  if ('response' in guard) return guard.response;
  const { requestId } = await context.params;
  if (!isUuid(requestId)) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  return NextResponse.json(await getOpsRequestOperatorStatus(requestId));
}

export async function POST(
  request: Request,
  context: { params: Promise<{ requestId: string }> },
) {
  const guard = await adminGuard();
  if ('response' in guard) return guard.response;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_reconciliation' }, { status: 400 });
  }
  const { requestId } = await context.params;
  if (!isUuid(requestId)) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  const status = await getOpsRequestOperatorStatus(requestId);
  const terminalState = parsed.data.outcome === 'confirmed_success'
    ? 'complete'
    : 'failed';
  if (status.state !== 'resolution_required' && status.state !== terminalState) {
    return NextResponse.json({ error: 'not_reconcilable' }, { status: 409 });
  }
  // Bind the operator intent to the exact redacted provider/workspace leases.
  const auditRefs = {
    leaseReference: status.leaseReference,
    workspaceLeaseReference: status.workspaceLeaseReference,
    workspaceAuthorityEpoch: status.workspaceAuthorityEpoch,
  };
  await recordAdminAction({
    actorUserId: guard.actor.id,
    actorEmail: guard.actor.email,
    action: 'ops_request.reconcile.intent',
    targetType: 'ops_request',
    targetId: requestId,
    metadata: {
      outcome: parsed.data.outcome,
      reason: parsed.data.reason,
      errorCode: status.errorCode,
      ...auditRefs,
    },
  });
  let result: 'applied' | 'already_reconciled';
  try {
    const input = {
      requestId,
      leaseReference: parsed.data.leaseReference,
      reason: parsed.data.reason,
      completionAudit: {
        actorUserId: guard.actor.id,
        actorEmail: guard.actor.email,
      },
    };
    if (parsed.data.outcome === 'confirmed_success') {
      result = await reconcileOpsRequestSuccess(input);
    } else {
      result = await reconcileOpsRequestFailure(input);
    }
  } catch (error) {
    if (error instanceof OpsRequestTokenLostError) {
      return NextResponse.json({ error: 'stale_reconciliation' }, { status: 409 });
    }
    throw error;
  }
  return NextResponse.json({
    ok: true,
    alreadyReconciled: result === 'already_reconciled',
  });
}
