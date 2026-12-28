import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  getMarketingGenerationOperatorStatus,
  getWorkspaceMutationStatus,
  MarketingGenerationReconciliationConflictError,
  MarketingGenerationReconciliationLostError,
  reconcileMarketingGenerationOperator,
  reconcileWorkspaceMutation,
  recordAdminAction,
  WorkspaceMutationLeaseLostError,
} from '@reeltor/db';
import { adminGuard } from '@/lib/admin';
import {
  persistKapsoConnection,
  persistKapsoCustomer,
  persistKapsoDisconnect,
} from '@/lib/provider-mutation';
import { isUuid } from '@/lib/uuid';

export const runtime = 'nodejs';

const ProviderState = z.object({
  customerId: z.string().min(3).max(255).optional(),
  phoneNumberId: z.string().min(1).max(255).optional(),
  displayPhoneNumber: z.string().min(4).max(64).optional(),
  webhookSecretEncrypted: z.string().min(8).max(4096).optional(),
  workJid: z.string().min(4).max(255).optional(),
}).strict();

const Outcome = z.enum(['confirmed_failure', 'confirmed_success']);
const Reason = z.string().min(12).max(500).regex(/^[^\r\n\0]+$/);

const WorkspaceBody = z.object({
  authorityEpoch: z.string().regex(/^\d+$/),
  leaseReference: z.string().regex(/^[a-f0-9]{64}$/),
  outcome: Outcome,
  reason: Reason,
  providerState: ProviderState.optional(),
}).strict();

const MarketingBody = z.object({
  generationReference: z.string().regex(/^[a-f0-9]{64}$/),
  authorityEpoch: z.string().regex(/^\d+$/).nullable(),
  leaseReference: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  outcome: Outcome,
  reason: Reason,
}).strict().refine(
  (value) => (value.authorityEpoch === null) === (value.leaseReference === null),
  { message: 'authority and lease references must be paired' },
);

const Body = z.union([MarketingBody, WorkspaceBody]);

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ userId: string }> },
) {
  const guard = await adminGuard();
  if ('response' in guard) return guard.response;
  const { userId } = await ctx.params;
  if (!isUuid(userId)) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  // Marketing status first persists any provider timeout as
  // resolution_required; the common status then reflects the same snapshot.
  const marketingGeneration = await getMarketingGenerationOperatorStatus(userId);
  const workspaceStatus = await getWorkspaceMutationStatus(userId);
  return NextResponse.json({ ...workspaceStatus, marketingGeneration });
}

export async function POST(
  req: Request,
  ctx: { params: Promise<{ userId: string }> },
) {
  const guard = await adminGuard();
  if ('response' in guard) return guard.response;
  const { userId } = await ctx.params;
  if (!isUuid(userId)) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_reconciliation' }, { status: 400 });
  }
  const body = parsed.data;
  if ('generationReference' in body) {
    // Record operator intent before changing the control-plane state. Hashed
    // generation/lease references are deliberately excluded from audit logs.
    await recordAdminAction({
      actorUserId: guard.actor.id,
      actorEmail: guard.actor.email,
      action: 'marketing_generation.reconcile.intent',
      targetType: 'user',
      targetId: userId,
      metadata: {
        kind: 'marketing_generation',
        outcome: body.outcome,
        reason: body.reason,
        authorityEpoch: body.authorityEpoch,
      },
    });

    let result: Awaited<ReturnType<typeof reconcileMarketingGenerationOperator>>;
    try {
      result = await reconcileMarketingGenerationOperator({
        userId,
        generationReference: body.generationReference,
        authorityEpoch: body.authorityEpoch,
        leaseReference: body.leaseReference,
        outcome: body.outcome,
        reason: body.reason,
        actor: { userId: guard.actor.id, email: guard.actor.email },
      });
    } catch (err) {
      if (err instanceof MarketingGenerationReconciliationLostError) {
        return NextResponse.json(
          { error: 'stale_reconciliation' },
          { status: 409 },
        );
      }
      if (err instanceof MarketingGenerationReconciliationConflictError) {
        return NextResponse.json(
          { error: 'reconciliation_conflict' },
          { status: 409 },
        );
      }
      throw err;
    }

    try {
      await recordAdminAction({
        actorUserId: guard.actor.id,
        actorEmail: guard.actor.email,
        action: 'marketing_generation.reconciled',
        targetType: 'user',
        targetId: userId,
        metadata: {
          kind: 'marketing_generation',
          outcome: body.outcome,
          alreadyReconciled: result.status === 'already_reconciled',
        },
      });
    } catch (err) {
      console.error('[marketing-generation-reconcile] outcome audit failed', {
        userId,
        err,
      });
    }
    return NextResponse.json({
      ok: true,
      alreadyReconciled: result.status === 'already_reconciled',
    });
  }

  const reconciliation = {
    userId,
    authorityEpoch: body.authorityEpoch,
    leaseReference: body.leaseReference,
    outcome: body.outcome,
    reason: body.reason,
    completionAudit: {
      actorUserId: guard.actor.id,
      actorEmail: guard.actor.email,
      kind: null as string | null,
    },
  };
  const status = await getWorkspaceMutationStatus(userId);
  if (status.state !== 'active' || status.phase !== 'resolution_required') {
    try {
      const result = await reconcileWorkspaceMutation(reconciliation);
      return NextResponse.json({
        ok: true,
        alreadyReconciled: result.status === 'already_reconciled',
      });
    } catch (err) {
      if (err instanceof WorkspaceMutationLeaseLostError) {
        return NextResponse.json({ error: 'stale_reconciliation' }, { status: 409 });
      }
      throw err;
    }
  }
  // Explicit allowlist for BOTH outcomes. Domain-owned kinds such as
  // ops_assistant_request must reconcile via /api/admin/ops-requests/[requestId]
  // so message settlement stays atomic with fence clear; generic failure must
  // not clear a common fence alone and brick dedicated reconciliation.
  const supportedKinds = new Set([
    'kapso_connect',
    'kapso_return',
    'kapso_disconnect',
  ]);
  if (!supportedKinds.has(status.kind)) {
    return NextResponse.json(
      { error: 'unsupported_reconciliation_kind' },
      { status: 409 },
    );
  }
  reconciliation.completionAudit.kind = status.kind;

  // Intent is durable before the control-plane mutation. Metadata is bounded
  // and deliberately excludes raw tokens, webhook secrets, and provider URLs.
  await recordAdminAction({
    actorUserId: guard.actor.id,
    actorEmail: guard.actor.email,
    action: 'workspace_mutation.reconcile.intent',
    targetType: 'user',
    targetId: userId,
    metadata: {
      kind: status.kind,
      operationKey: status.operationKey,
      outcome: body.outcome,
      reason: body.reason,
      authorityEpoch: body.authorityEpoch,
    },
  });

  let result: Awaited<ReturnType<typeof reconcileWorkspaceMutation>>;
  try {
    if (body.outcome === 'confirmed_failure') {
      result = await reconcileWorkspaceMutation(reconciliation);
    } else {
      const providerState = body.providerState ?? {};
      result = await reconcileWorkspaceMutation(reconciliation, async (tx) => {
        if (status.kind === 'kapso_connect') {
          if (!providerState.customerId) throw new Error('kapso customer id required');
          await persistKapsoCustomer(tx, userId, providerState.customerId);
        } else if (status.kind === 'kapso_return') {
          const required = ProviderState.required().safeParse(providerState);
          if (!required.success) throw new Error('complete Kapso connection state required');
          await persistKapsoConnection(tx, {
            userId,
            kapsoCustomerId: required.data.customerId,
            phoneNumberId: required.data.phoneNumberId,
            displayPhoneNumber: required.data.displayPhoneNumber,
            webhookSecretEncrypted: required.data.webhookSecretEncrypted,
            workJid: required.data.workJid,
          });
        } else if (status.kind === 'kapso_disconnect') {
          await persistKapsoDisconnect(tx, userId);
        }
      });
    }
  } catch (err) {
    if (err instanceof WorkspaceMutationLeaseLostError) {
      return NextResponse.json({ error: 'stale_reconciliation' }, { status: 409 });
    }
    throw err;
  }

  return NextResponse.json({
    ok: true,
    alreadyReconciled: result.status === 'already_reconciled',
  });
}
