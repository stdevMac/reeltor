import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { and, desc, eq, ne } from 'drizzle-orm';
import {
  ToolRegistry,
  createOpsReadHandlers,
  createProductKnowledgeHandlers,
  defaultFailureResponse,
  resolveOpsPermissions,
  resolvePersona,
  runAgentLoop,
  validateMessage,
} from '@reeltor/agent';
import {
  db,
  lockWorkspaceTransition,
  opsAssistantMessages,
  opsAssistantThreads,
  organizations,
  resolveWorkspaceScope,
  WorkspaceMutationInProgressError,
  WorkspaceMutationViewerError,
  type OrgRole,
} from '@reeltor/db';
import { withAuth } from '@/lib/api';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { getAssistantLlm } from '@/lib/assistant/llm';
import { CONCIERGE_LIMITS } from '@/lib/assistant/concierge-limits';
import { opsDailySpendWithinCap } from '@/lib/assistant/ops-budget';
import { createOpsWriteHandlers } from '@/lib/assistant/persistence';
import {
  loadOpsBusinessContext,
  loadOpsBusinessProfile,
  loadOpsIntegrationStatus,
  loadOpsLeadSummary,
  loadOpsRecentVideos,
  loadOpsSetupStatus,
  loadOpsUpcomingViewings,
} from '@/lib/assistant/ops-context';
import { checkRateLimit } from '@/lib/rate-limit';
import {
  beginOpsRequestProvider,
  completeOpsRequest,
  failOpsRequest,
  heartbeatOpsRequestProvider,
  markOpsRequestResolutionRequired,
  newOpsRequestReservation,
  opsDatabaseNow,
  opsRequestLeaseExpired,
  OPS_REQUEST_PROVIDER_TTL_MS,
  OpsRequestTokenLostError,
  parseOpsRequestMetadata,
  renewOpsRequestReservation,
  type OpsRequestMetadata,
} from '@/lib/assistant/ops-request-lifecycle';

const bodySchema = z.object({
  requestId: z.string().guid().optional(),
  threadId: z.string().guid().optional(),
  message: z.string().min(1).max(CONCIERGE_LIMITS.maxMessageLength),
  locale: z.string().min(2).max(10),
  activePage: z.string().max(500).optional(),
  activeTab: z.string().max(120).optional(),
});

const OPS_SPEND_ESTIMATE_USD = 0.03;

/**
 * Billing authority for the assistant's permission set.
 *
 * `org_role` is ('manager' | 'agent' | 'viewer') — there is no 'owner' role:
 * `createOrganization` seats the owner as a 'manager' member. So the account
 * owner has to be identified by `organizations.owner_user_id`, not by role, or
 * the one person who CAN act on the subscription would be told to go ask their
 * account owner. Personal workspaces have no membership row and are always
 * their own owner.
 */
type OpsActorRole = 'owner' | OrgRole;

let beforeOpsAssistantIntentForTests: (() => Promise<void>) | null = null;

function isKnownOpsProviderFailure(error: unknown): boolean {
  const value = error as { status?: unknown; statusCode?: unknown };
  const status =
    typeof value?.statusCode === 'number'
      ? value.statusCode
      : typeof value?.status === 'number'
        ? value.status
        : null;
  return status !== null && status >= 400 && status < 500 && status !== 408;
}

export function __setBeforeOpsAssistantIntentForTests(
  hook: (() => Promise<void>) | null,
): void {
  beforeOpsAssistantIntentForTests = hook;
}

export const POST = withAuth(async (user, req: NextRequest) => {
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'bad_request' }, { status: 400 });
  }
  const { message, locale, activePage, activeTab } = parsed.data;
  const requestId = parsed.data.requestId ?? randomUUID();
  let { threadId } = parsed.data;

  // Durable replays must not be blocked by gates intended only for new provider
  // work. This is a non-authoritative hint; the locked transaction below still
  // owns collision, authorization, and state decisions.
  const [ownedExistingRequest] = await db
    .select({ id: opsAssistantMessages.id })
    .from(opsAssistantMessages)
    .where(
      and(
        eq(opsAssistantMessages.id, requestId),
        eq(opsAssistantMessages.userId, user.id),
      ),
    )
    .limit(1);
  if (!ownedExistingRequest) {
    const rl = await checkRateLimit(`ops-assistant:${user.id}`, 30, 60);
    if (!rl.allowed) {
      return NextResponse.json({ error: 'rate_limited' }, { status: 429 });
    }

    // OPS-01 + S2: global and per-user daily spend ceilings (COGS guard).
    if (!(await opsDailySpendWithinCap(user.id, OPS_SPEND_ESTIMATE_USD))) {
      return NextResponse.json(
        {
          error: 'daily_budget_exceeded',
          response: defaultFailureResponse(locale),
        },
        { status: 429 },
      );
    }
  }

  const persona = resolvePersona('ops');
  const msgErr = validateMessage(message, persona);
  if (msgErr) {
    return NextResponse.json({ error: msgErr }, { status: 400 });
  }

  const hasAccess = true;

  if (!resolveOpsPermissions(hasAccess).canRead) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  let intent:
    | {
        kind: 'run';
        threadId: string;
        metadata: OpsRequestMetadata;
        role: OpsActorRole;
      }
    | {
        kind: 'existing';
        threadId: string;
        metadata: NonNullable<ReturnType<typeof parseOpsRequestMetadata>>;
      }
    | {
        kind: 'invalid-thread';
      };
  try {
    await beforeOpsAssistantIntentForTests?.();
    intent = await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, user.id);
      const liveScope = await resolveWorkspaceScope(user.id, tx);
      if (liveScope.kind === 'organization' && liveScope.role === 'viewer') {
        throw new ViewerReadOnlyError();
      }
      let role: OpsActorRole = 'owner';
      if (liveScope.kind === 'organization') {
        const [org] = await tx
          .select({ ownerUserId: organizations.ownerUserId })
          .from(organizations)
          .where(eq(organizations.id, liveScope.orgId))
          .limit(1);
        role = org?.ownerUserId === user.id ? 'owner' : liveScope.role;
      }
      const now = await opsDatabaseNow(tx);

      const [existingIntent] = await tx
        .select({
          userId: opsAssistantMessages.userId,
          threadId: opsAssistantMessages.threadId,
          responseJson: opsAssistantMessages.responseJson,
        })
        .from(opsAssistantMessages)
        .where(eq(opsAssistantMessages.id, requestId))
        .for('update')
        .limit(1);
      if (existingIntent) {
        let metadata = parseOpsRequestMetadata(existingIntent.responseJson);
        if (existingIntent.userId !== user.id || !metadata) {
          throw new Error('ops assistant request id collision');
        }
        if (!('token' in metadata) && metadata.state === 'processing') {
          const legacyReservation = newOpsRequestReservation(
            metadata.assistantMessageId,
            now,
          );
          metadata = {
            ...legacyReservation,
            state: 'resolution_required',
            resolutionRequiredAt: now.toISOString(),
            errorCode: 'legacy_processing_state',
          };
          await tx
            .update(opsAssistantMessages)
            .set({ responseJson: metadata })
            .where(eq(opsAssistantMessages.id, requestId));
        } else if (
          'token' in metadata &&
          metadata.state === 'reserved' &&
          opsRequestLeaseExpired(metadata, now)
        ) {
          const renewed = renewOpsRequestReservation(metadata, now);
          await tx
            .update(opsAssistantMessages)
            .set({ responseJson: renewed })
            .where(eq(opsAssistantMessages.id, requestId));
          return {
            kind: 'run' as const,
            threadId: existingIntent.threadId,
            metadata: renewed,
            role,
          };
        } else if (
          'token' in metadata &&
          metadata.state === 'provider_in_flight' &&
          opsRequestLeaseExpired(metadata, now)
        ) {
          metadata = {
            ...metadata,
            state: 'resolution_required',
            resolutionRequiredAt: now.toISOString(),
            errorCode: 'provider_lease_expired',
          };
          await tx
            .update(opsAssistantMessages)
            .set({ responseJson: metadata })
            .where(eq(opsAssistantMessages.id, requestId));
        }
        return {
          kind: 'existing' as const,
          threadId: existingIntent.threadId,
          metadata,
        };
      }

      let lockedThreadId = threadId;
      if (lockedThreadId) {
        const [existingThread] = await tx
          .select({ id: opsAssistantThreads.id })
          .from(opsAssistantThreads)
          .where(
            and(
              eq(opsAssistantThreads.id, lockedThreadId),
              eq(opsAssistantThreads.userId, user.id),
            ),
          )
          .limit(1);
        if (!existingThread) return { kind: 'invalid-thread' as const };
      } else {
        const [created] = await tx
          .insert(opsAssistantThreads)
          .values({ userId: user.id, activePage, title: message.slice(0, 80) })
          .returning({ id: opsAssistantThreads.id });
        lockedThreadId = created.id;
      }

      const assistantMessageId = randomUUID();
      const metadata = newOpsRequestReservation(assistantMessageId, now);
      await tx.insert(opsAssistantMessages).values({
        id: requestId,
        threadId: lockedThreadId,
        userId: user.id,
        role: 'user',
        body: message,
        responseJson: metadata,
      });
      return {
        kind: 'run' as const,
        threadId: lockedThreadId,
        metadata,
        role,
      };
    });
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }

  if (intent.kind === 'invalid-thread') {
    return NextResponse.json({ error: 'invalid_thread' }, { status: 404 });
  }
  threadId = intent.threadId;
  if (intent.kind === 'existing') {
    if (intent.metadata.state === 'complete') {
      const [persisted] = await db
        .select({ response: opsAssistantMessages.responseJson })
        .from(opsAssistantMessages)
        .where(
          and(
            eq(opsAssistantMessages.id, intent.metadata.assistantMessageId),
            eq(opsAssistantMessages.userId, user.id),
          ),
        )
        .limit(1);
      if (persisted?.response) {
        return NextResponse.json({
          threadId,
          messageId: intent.metadata.assistantMessageId,
          response: persisted.response,
        });
      }
    }
    if (intent.metadata.state === 'failed') {
      return NextResponse.json(
        {
          response: defaultFailureResponse(locale),
          error: 'assistant_unavailable',
        },
        { status: 503 },
      );
    }
    if (intent.metadata.state === 'resolution_required') {
      return NextResponse.json(
        { threadId, requestId, status: 'resolution_required' },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { threadId, requestId, status: 'processing' },
      { status: 202 },
    );
  }

  const permissions = resolveOpsPermissions(hasAccess, intent.role);

  const prior = await db
    .select({
      role: opsAssistantMessages.role,
      body: opsAssistantMessages.body,
    })
    .from(opsAssistantMessages)
    .where(
      and(
        eq(opsAssistantMessages.threadId, threadId!),
        eq(opsAssistantMessages.userId, user.id),
        ne(opsAssistantMessages.id, requestId),
      ),
    )
    .orderBy(desc(opsAssistantMessages.createdAt))
    .limit(20);

  // Newest first from the query, so a long thread keeps its latest turns.
  const history = prior
    .reverse()
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({
      role: m.role as 'user' | 'assistant',
      content: m.body,
    }));

  const registry = new ToolRegistry(undefined, {
    // "Does Realtor do X?" is asked inside the app as often as on the marketing
    // site. Object-literal spread dedupes by name, so registering the shared
    // knowledge handlers alongside the ops set cannot collide.
    ...createProductKnowledgeHandlers(),
    ...createOpsReadHandlers({
      loadSetupStatus: loadOpsSetupStatus,
      loadBusinessContext: loadOpsBusinessContext,
      loadBusinessProfile: loadOpsBusinessProfile,
      loadIntegrationStatus: loadOpsIntegrationStatus,
      loadRecentVideos: loadOpsRecentVideos,
      loadLeadSummary: loadOpsLeadSummary,
      loadUpcomingViewings: loadOpsUpcomingViewings,
    }),
    ...createOpsWriteHandlers({
      userId: user.id,
      canEscalate: permissions.canEscalate,
      requestId,
    }),
  });

  const env = {
    locale,
    pagePath: activePage,
    activeTab,
    userId: user.id,
    plan: null,
    subscriptionStatus: 'active',
    permissions,
  };

  const { primary, fallback } = await getAssistantLlm();
  try {
    await beginOpsRequestProvider({
      requestId,
      userId: user.id,
      token: intent.metadata.token,
    });
  } catch (err) {
    if (err instanceof WorkspaceMutationViewerError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    if (err instanceof OpsRequestTokenLostError) {
      return NextResponse.json(
        { threadId, requestId, status: 'processing' },
        { status: 202 },
      );
    }
    if (err instanceof WorkspaceMutationInProgressError) {
      return NextResponse.json(
        { threadId, requestId, status: 'processing' },
        { status: 202 },
      );
    }
    throw err;
  }
  let result;
  // Heartbeat while the provider call may outlive the initial TTL. Stop as soon
  // as the call returns so post-outcome ambiguity is never extended.
  const heartbeatMs = Math.max(5_000, Math.floor(OPS_REQUEST_PROVIDER_TTL_MS / 3));
  const heartbeatTimer = setInterval(() => {
    void heartbeatOpsRequestProvider({
      requestId,
      userId: user.id,
      token: intent.metadata.token,
    }).catch(() => {
      // Lease loss / expiry is handled by settlement; do not extend ambiguity.
    });
  }, heartbeatMs);
  try {
    result = await runAgentLoop({
      personaId: 'ops',
      message,
      locale,
      history,
      env,
      registry,
      llm: primary,
      fallbackLlm: fallback,
    });
  } catch (error) {
    const knownFailure = isKnownOpsProviderFailure(error);
    const errorCode = knownFailure
      ? 'provider_rejected'
      : 'provider_outcome_unknown';
    let settledState: 'failed' | 'resolution_required' | 'unsettled' =
      'unsettled';
    try {
      if (knownFailure) {
        const settlement = await failOpsRequest({
          requestId,
          userId: user.id,
          token: intent.metadata.token,
          errorCode,
        });
        settledState = settlement;
      } else {
        await markOpsRequestResolutionRequired({
          requestId,
          userId: user.id,
          token: intent.metadata.token,
          errorCode,
        });
        settledState = 'resolution_required';
      }
    } catch (settlementError) {
      console.error('[ops-assistant] provider failure settlement failed', {
        requestId,
        settlementError,
      });
      // Never return a fake terminal 503 while domain is still provider_in_flight.
      try {
        await markOpsRequestResolutionRequired({
          requestId,
          userId: user.id,
          token: intent.metadata.token,
          errorCode: knownFailure
            ? 'provider_rejected_settlement_failed'
            : errorCode,
        });
        settledState = 'resolution_required';
      } catch (quarantineError) {
        console.error('[ops-assistant] provider failure quarantine failed', {
          requestId,
          quarantineError,
        });
      }
    }
    if (settledState === 'failed') {
      return NextResponse.json(
        {
          response: defaultFailureResponse(locale),
          error: 'assistant_unavailable',
        },
        { status: 503 },
      );
    }
    return NextResponse.json(
      {
        response: defaultFailureResponse(locale),
        error: 'assistant_reconciliation_required',
      },
      { status: 502 },
    );
  } finally {
    clearInterval(heartbeatTimer);
  }

  try {
    await completeOpsRequest({
      requestId,
      userId: user.id,
      threadId: threadId!,
      assistantMessageId: intent.metadata.assistantMessageId,
      token: intent.metadata.token,
      activePage,
      result,
    });
  } catch (error) {
    console.error('[ops-assistant] atomic settlement failed', {
      requestId,
      error,
    });
    try {
      await markOpsRequestResolutionRequired({
        requestId,
        userId: user.id,
        token: intent.metadata.token,
        errorCode: 'local_settlement_failed',
        recoveryResult: result,
        activePage,
      });
    } catch (settlementError) {
      console.error('[ops-assistant] settlement quarantine failed', {
        requestId,
        settlementError,
      });
    }
    return NextResponse.json(
      {
        response: defaultFailureResponse(locale),
        error: 'assistant_reconciliation_required',
      },
      { status: 502 },
    );
  }

  return NextResponse.json({
    threadId,
    messageId: intent.metadata.assistantMessageId,
    response: result.response,
  });
});
