import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import {
  adminAuditLog,
  assistantEscalations,
  changeMemberRole,
  createOrganization,
  db,
  getWorkspaceMutationStatus,
  jobOutbox,
  opsAssistantMessages,
  opsAssistantToolCalls,
  opsAssistantThreads,
  orgMembers,
  organizations,
  recordAdminAction,
  users,
  workspaceMutationFences,
  WorkspaceMutationInProgressError,
  WorkspaceMutationViewerError,
  type User,
} from '@reeltor/db';

let currentUser: User | null = null;
const seededUserIds: string[] = [];
const seededOrgIds: string[] = [];
const seededAuditTargetIds: string[] = [];
const runAgentLoopMock = vi.hoisted(() => vi.fn());
const lifecycleGateMocks = vi.hoisted(() => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, retryAfter: 0 })),
  opsDailySpendWithinCap: vi.fn(async () => true),
  getAssistantLlm: vi.fn(() => ({ primary: {}, fallback: undefined })),
}));

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => {
    if (!currentUser) throw new Error('missing test user');
    return currentUser;
  },
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => lifecycleGateMocks.checkRateLimit(),
}));
vi.mock('@/lib/assistant/ops-budget', () => ({
  opsDailySpendWithinCap: () => lifecycleGateMocks.opsDailySpendWithinCap(),
}));
vi.mock('@/lib/team-access', () => ({
  getAppAccess: async () => ({ hasAccess: true }),
}));
vi.mock('@/lib/assistant/llm', () => ({
  getAssistantLlm: () => lifecycleGateMocks.getAssistantLlm(),
}));
vi.mock('@/lib/assistant/ops-context', () => ({
  loadOpsBusinessContext: vi.fn(),
  loadOpsBusinessProfile: vi.fn(),
  loadOpsIntegrationStatus: vi.fn(),
  loadOpsLeadSummary: vi.fn(),
  loadOpsRecentVideos: vi.fn(),
  loadOpsSetupStatus: vi.fn(),
  loadOpsUpcomingViewings: vi.fn(),
}));
vi.mock('@reeltor/agent', () => ({
  ToolRegistry: class ToolRegistry {},
  createOpsReadHandlers: () => ({}),
  createProductKnowledgeHandlers: () => ({}),
  defaultFailureResponse: () => ({
    answer: 'Unavailable',
    actions: [],
    follow_ups: [],
  }),
  resolveOpsPermissions: () => ({ canRead: true, canEscalate: true }),
  resolvePersona: () => ({}),
  runAgentLoop: (...args: unknown[]) => runAgentLoopMock(...args),
  validateMessage: () => null,
}));

import {
  POST,
  __setBeforeOpsAssistantIntentForTests,
} from '../src/app/api/ops-assistant/chat/route';
import { createOpsWriteHandlers } from '../src/lib/assistant/persistence';
import {
  beginOpsRequestProvider,
  completeOpsRequest,
  failOpsRequest,
  getOpsRequestOperatorStatus,
  markOpsRequestResolutionRequired,
  reconcileOpsRequestFailure,
  reconcileOpsRequestSuccess,
} from '../src/lib/assistant/ops-request-lifecycle';

function request(requestId: string, threadId?: string): Request {
  return new Request('http://localhost/api/ops-assistant/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      requestId,
      threadId,
      message: 'Please review my setup',
      locale: 'en',
    }),
  });
}

function response() {
  return {
    response: { answer: 'Done', actions: [], follow_ups: [] },
    model: 'test-model',
    latencyMs: 1,
    promptTokens: 2,
    completionTokens: 3,
    costUsd: 0.001,
    toolCalls: [],
  };
}

async function seedUser(): Promise<User> {
  const [user] = await db
    .insert(users)
    .values({ email: `ops-intent-${crypto.randomUUID()}@test.local` })
    .returning();
  seededUserIds.push(user!.id);
  return user!;
}

async function seedTeamAgent(): Promise<{ user: User; orgId: string; ownerId: string }> {
  const owner = await seedUser();
  const user = await seedUser();
  const { org } = await createOrganization({
    ownerUserId: owner.id,
    name: `Ops intent ${crypto.randomUUID()}`,
  });
  seededOrgIds.push(org.id);
  await db.insert(orgMembers).values({
    orgId: org.id,
    userId: user.id,
    role: 'agent',
    status: 'active',
  });
  await db
    .update(users)
    .set({ activeOrgId: org.id })
    .where(eq(users.id, user.id));
  return { user, orgId: org.id, ownerId: owner.id };
}

async function seedLifecycleIntent(input: {
  user: User;
  requestId: string;
  state: 'reserved' | 'provider_in_flight';
  leaseExpiresAt: Date;
  assistantMessageId?: string;
}): Promise<{ threadId: string; assistantMessageId: string; token: string }> {
  const [thread] = await db
    .insert(opsAssistantThreads)
    .values({ userId: input.user.id, title: 'Recovered request' })
    .returning({ id: opsAssistantThreads.id });
  const assistantMessageId = input.assistantMessageId ?? crypto.randomUUID();
  const token = crypto.randomUUID();
  const now = new Date();
  await db.insert(opsAssistantMessages).values({
    id: input.requestId,
    threadId: thread!.id,
    userId: input.user.id,
    role: 'user',
    body: 'Please review my setup',
    responseJson: {
      kind: 'ops-assistant-request',
      state: input.state,
      assistantMessageId,
      token,
      reservedAt: now.toISOString(),
      leaseExpiresAt: input.leaseExpiresAt.toISOString(),
      ...(input.state === 'provider_in_flight'
        ? { providerStartedAt: now.toISOString() }
        : {}),
    },
  });
  return { threadId: thread!.id, assistantMessageId, token };
}

async function requestMetadata(
  requestId: string,
): Promise<Record<string, unknown>> {
  const [row] = await db
    .select({ responseJson: opsAssistantMessages.responseJson })
    .from(opsAssistantMessages)
    .where(eq(opsAssistantMessages.id, requestId));
  return row!.responseJson as Record<string, unknown>;
}

async function cleanup(): Promise<void> {
  if (seededAuditTargetIds.length > 0) {
    await db.delete(adminAuditLog).where(
      inArray(adminAuditLog.targetId, seededAuditTargetIds),
    );
  }
  if (seededUserIds.length > 0) {
    await db.delete(jobOutbox).where(
      sql`${jobOutbox.payload}->>'userId' IN (${sql.join(
        seededUserIds.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    );
    await db
      .delete(assistantEscalations)
      .where(inArray(assistantEscalations.userId, seededUserIds));
    // Some recovery tests intentionally leave an operator-resolution fence
    // open. Remove that exact test-owned state before deleting its user; the
    // production delete guard must otherwise (correctly) reject cleanup.
    await db
      .delete(workspaceMutationFences)
      .where(inArray(workspaceMutationFences.userId, seededUserIds));
  }
  if (seededOrgIds.length > 0) {
    await db
      .delete(organizations)
      .where(inArray(organizations.id, seededOrgIds));
  }
  if (seededUserIds.length > 0) {
    await db.delete(users).where(inArray(users.id, seededUserIds));
  }
  seededOrgIds.length = 0;
  seededUserIds.length = 0;
  seededAuditTargetIds.length = 0;
}

describe('ops assistant durable authority intent', () => {
  beforeEach(async () => {
    await cleanup();
    currentUser = null;
    __setBeforeOpsAssistantIntentForTests(null);
    runAgentLoopMock.mockReset();
    runAgentLoopMock.mockResolvedValue(response());
    lifecycleGateMocks.checkRateLimit.mockReset();
    lifecycleGateMocks.checkRateLimit.mockResolvedValue({
      allowed: true,
      retryAfter: 0,
    });
    lifecycleGateMocks.opsDailySpendWithinCap.mockReset();
    lifecycleGateMocks.opsDailySpendWithinCap.mockResolvedValue(true);
    lifecycleGateMocks.getAssistantLlm.mockReset();
    lifecycleGateMocks.getAssistantLlm.mockReturnValue({
      primary: {},
      fallback: undefined,
    });
  });

  afterAll(async () => {
    __setBeforeOpsAssistantIntentForTests(null);
    await cleanup();
  });

  it('denies demotion-before-intent with zero model calls and zero messages', async () => {
    const seed = await seedTeamAgent();
    currentUser = seed.user;
    let reached!: () => void;
    let release!: () => void;
    const reachedBarrier = new Promise<void>((resolve) => (reached = resolve));
    const releaseBarrier = new Promise<void>((resolve) => (release = resolve));
    __setBeforeOpsAssistantIntentForTests(async () => {
      reached();
      await releaseBarrier;
    });

    const pending = POST(request(crypto.randomUUID()) as never);
    await reachedBarrier;
    await changeMemberRole({
      orgId: seed.orgId,
      userId: seed.user.id,
      role: 'viewer',
      actorUserId: seed.ownerId,
    });
    release();

    const result = await pending;
    expect(result.status).toBe(403);
    expect(runAgentLoopMock).not.toHaveBeenCalled();
    expect(
      await db
        .select()
        .from(opsAssistantMessages)
        .where(eq(opsAssistantMessages.userId, seed.user.id)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(opsAssistantThreads)
        .where(eq(opsAssistantThreads.userId, seed.user.id)),
    ).toHaveLength(0);
  });

  it('does not start provider or tool work when demotion wins after intent', async () => {
    const seed = await seedTeamAgent();
    currentUser = seed.user;
    const requestId = crypto.randomUUID();
    const seeded = await seedLifecycleIntent({
      user: seed.user,
      requestId,
      state: 'reserved',
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    let reached!: () => void;
    let release!: () => void;
    const reachedProviderBoundary = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const releaseProviderBoundary = new Promise<void>((resolve) => {
      release = resolve;
    });
    const providerStart = (async () => {
      reached();
      await releaseProviderBoundary;
      return beginOpsRequestProvider({
        requestId,
        userId: seed.user.id,
        token: seeded.token,
      });
    })();

    await reachedProviderBoundary;
    await changeMemberRole({
      orgId: seed.orgId,
      userId: seed.user.id,
      role: 'viewer',
      actorUserId: seed.ownerId,
    });
    release();

    await expect(providerStart).rejects.toBeInstanceOf(
      WorkspaceMutationViewerError,
    );
    expect(runAgentLoopMock).not.toHaveBeenCalled();
    expect((await requestMetadata(requestId)).state).toBe('reserved');
    expect(
      await db
        .select()
        .from(opsAssistantMessages)
        .where(eq(opsAssistantMessages.userId, seed.user.id)),
    ).toHaveLength(1);
    expect(
      await db
        .select()
        .from(opsAssistantToolCalls)
        .where(eq(opsAssistantToolCalls.userId, seed.user.id)),
    ).toHaveLength(0);
  });

  it('blocks demotion from provider start through terminal completion', async () => {
    const seed = await seedTeamAgent();
    currentUser = seed.user;
    let reached!: () => void;
    let release!: () => void;
    const reachedModel = new Promise<void>((resolve) => (reached = resolve));
    const releaseModel = new Promise<void>((resolve) => (release = resolve));
    runAgentLoopMock.mockImplementationOnce(async () => {
      reached();
      await releaseModel;
      return response();
    });

    const pending = POST(request(crypto.randomUUID()) as never);
    await reachedModel;
    const demotionOutcome = await changeMemberRole({
      orgId: seed.orgId,
      userId: seed.user.id,
      role: 'viewer',
      actorUserId: seed.ownerId,
    }).then(
      () => ({ error: null }),
      (error: unknown) => ({ error }),
    );
    release();

    const result = await pending;
    expect(demotionOutcome.error).toBeInstanceOf(
      WorkspaceMutationInProgressError,
    );
    expect(result.status).toBe(200);
    expect(runAgentLoopMock).toHaveBeenCalledOnce();
    expect(
      await db
        .select()
        .from(opsAssistantMessages)
        .where(eq(opsAssistantMessages.userId, seed.user.id)),
    ).toHaveLength(2);
    await expect(
      changeMemberRole({
        orgId: seed.orgId,
        userId: seed.user.id,
        role: 'viewer',
        actorUserId: seed.ownerId,
      }),
    ).resolves.toBeUndefined();
  });

  it('replays a completed request without a second model or tool loop', async () => {
    const user = await seedUser();
    currentUser = user;
    const requestId = crypto.randomUUID();

    const first = await POST(request(requestId) as never);
    const second = await POST(request(requestId) as never);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject(await first.json());
    expect(runAgentLoopMock).toHaveBeenCalledOnce();
  });

  it('gives the model the latest turns of a long thread, in order', async () => {
    const user = await seedUser();
    currentUser = user;
    const [thread] = await db
      .insert(opsAssistantThreads)
      .values({ userId: user.id, title: 'long' })
      .returning();
    await db.insert(opsAssistantMessages).values(
      Array.from({ length: 30 }, (_, i) => ({
        threadId: thread!.id,
        userId: user.id,
        role: i % 2 ? ('assistant' as const) : ('user' as const),
        body: `turn ${i}`,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
      })),
    );
    await POST(request(crypto.randomUUID(), thread!.id) as never);
    const { history } = runAgentLoopMock.mock.calls[0]![0] as { history: { content: string }[] };
    expect(history.map((m) => m.content)).toEqual(
      Array.from({ length: 20 }, (_, i) => `turn ${i + 10}`),
    );
  });

  it('replays a completed request before new-work rate and budget gates', async () => {
    const user = await seedUser();
    currentUser = user;
    const requestId = crypto.randomUUID();

    const first = await POST(request(requestId) as never);
    lifecycleGateMocks.checkRateLimit.mockResolvedValue({
      allowed: false,
      retryAfter: 60,
    });
    lifecycleGateMocks.opsDailySpendWithinCap.mockResolvedValue(false);

    const replay = await POST(request(requestId) as never);

    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject(await first.json());
    expect(runAgentLoopMock).toHaveBeenCalledOnce();
  });

  it('keeps a local pre-provider failure reclaimable without quarantining it', async () => {
    const user = await seedUser();
    currentUser = user;
    const requestId = crypto.randomUUID();
    lifecycleGateMocks.getAssistantLlm.mockImplementationOnce(() => {
      throw new Error('local llm configuration unavailable');
    });

    await expect(POST(request(requestId) as never)).rejects.toThrow(
      'local llm configuration unavailable',
    );
    const failedPreparation = await requestMetadata(requestId);
    expect(failedPreparation.state).toBe('reserved');
    expect(failedPreparation.providerStartedAt).toBeUndefined();

    await db
      .update(opsAssistantMessages)
      .set({
        responseJson: sql`COALESCE(${opsAssistantMessages.responseJson}, '{}'::jsonb) || ${JSON.stringify(
          { leaseExpiresAt: new Date(Date.now() - 60_000).toISOString() },
        )}::jsonb`,
      })
      .where(eq(opsAssistantMessages.id, requestId));

    const replay = await POST(request(requestId) as never);
    expect(replay.status).toBe(200);
    expect(runAgentLoopMock).toHaveBeenCalledOnce();
    expect((await requestMetadata(requestId)).state).toBe('complete');
  });

  it('reclaims only an expired pre-provider reservation after process restart', async () => {
    const user = await seedUser();
    currentUser = user;
    const requestId = crypto.randomUUID();
    const seeded = await seedLifecycleIntent({
      user,
      requestId,
      state: 'reserved',
      leaseExpiresAt: new Date(Date.now() - 60_000),
    });

    const result = await POST(request(requestId) as never);

    expect(result.status).toBe(200);
    expect(runAgentLoopMock).toHaveBeenCalledOnce();
    const metadata = await requestMetadata(requestId);
    expect(metadata).toMatchObject({
      kind: 'ops-assistant-request',
      state: 'complete',
      assistantMessageId: seeded.assistantMessageId,
    });
    expect(metadata.token).not.toBe(seeded.token);
    expect(
      new Date(String(metadata.providerStartedAt)).getTime(),
    ).not.toBeNaN();
    expect(new Date(String(metadata.completedAt)).getTime()).not.toBeNaN();
  });

  it('does not reclaim a fresh pre-provider reservation', async () => {
    const user = await seedUser();
    currentUser = user;
    const requestId = crypto.randomUUID();
    await seedLifecycleIntent({
      user,
      requestId,
      state: 'reserved',
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });

    const result = await POST(request(requestId) as never);

    expect(result.status).toBe(202);
    expect(await result.json()).toMatchObject({ status: 'processing' });
    expect(runAgentLoopMock).not.toHaveBeenCalled();
    expect((await requestMetadata(requestId)).state).toBe('reserved');
  });

  it('quarantines an expired provider-started request without replaying it', async () => {
    const user = await seedUser();
    currentUser = user;
    const requestId = crypto.randomUUID();
    await seedLifecycleIntent({
      user,
      requestId,
      state: 'provider_in_flight',
      leaseExpiresAt: new Date(Date.now() - 60_000),
    });

    const result = await POST(request(requestId) as never);

    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({
      status: 'resolution_required',
    });
    expect(runAgentLoopMock).not.toHaveBeenCalled();
    expect((await requestMetadata(requestId)).state).toBe(
      'resolution_required',
    );
  });

  it('keeps ambiguous provider work fenced until exact operator recovery', async () => {
    const seed = await seedTeamAgent();
    currentUser = seed.user;
    const requestId = crypto.randomUUID();
    runAgentLoopMock.mockRejectedValueOnce(
      new TypeError('provider response lost'),
    );

    const result = await POST(request(requestId) as never);

    expect(result.status).toBe(502);
    expect(await result.json()).toMatchObject({
      error: 'assistant_reconciliation_required',
    });
    expect((await requestMetadata(requestId)).state).toBe(
      'resolution_required',
    );
    await expect(
      changeMemberRole({
        orgId: seed.orgId,
        userId: seed.user.id,
        role: 'viewer',
        actorUserId: seed.ownerId,
      }),
    ).rejects.toBeInstanceOf(WorkspaceMutationInProgressError);
    const status = await getOpsRequestOperatorStatus(requestId);
    if (status.state === 'not_found' || !status.leaseReference) {
      throw new Error('missing ambiguous request recovery reference');
    }
    expect(status).toMatchObject({
      state: 'resolution_required',
      workspaceAuthorityEpoch: expect.stringMatching(/^\d+$/),
      workspaceLeaseReference: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    await reconcileOpsRequestFailure({
      requestId,
      leaseReference: status.leaseReference,
      reason: 'Provider transport evidence confirms no response was retained.',
    });
    await expect(
      changeMemberRole({
        orgId: seed.orgId,
        userId: seed.user.id,
        role: 'viewer',
        actorUserId: seed.ownerId,
      }),
    ).resolves.toBeUndefined();
  });

  it('quarantines a completed provider call when atomic settlement fails', async () => {
    const user = await seedUser();
    currentUser = user;
    const requestId = crypto.randomUUID();
    const assistantMessageId = crypto.randomUUID();
    const seeded = await seedLifecycleIntent({
      user,
      requestId,
      state: 'reserved',
      leaseExpiresAt: new Date(Date.now() - 60_000),
      assistantMessageId,
    });
    await db.insert(opsAssistantMessages).values({
      id: assistantMessageId,
      threadId: seeded.threadId,
      userId: user.id,
      role: 'assistant',
      body: 'collision forces settlement rollback',
    });

    const result = await POST(request(requestId) as never);

    expect(result.status).toBe(502);
    expect(runAgentLoopMock).toHaveBeenCalledOnce();
    expect((await requestMetadata(requestId)).state).toBe(
      'resolution_required',
    );
  });

  it('reconciles a retained successful result without a second provider call', async () => {
    const user = await seedUser();
    currentUser = user;
    const requestId = crypto.randomUUID();
    const assistantMessageId = crypto.randomUUID();
    const seeded = await seedLifecycleIntent({
      user,
      requestId,
      state: 'reserved',
      leaseExpiresAt: new Date(Date.now() - 60_000),
      assistantMessageId,
    });
    await db.insert(opsAssistantMessages).values({
      id: assistantMessageId,
      threadId: seeded.threadId,
      userId: user.id,
      role: 'assistant',
      body: 'temporary collision',
    });
    expect((await POST(request(requestId) as never)).status).toBe(502);
    await db
      .delete(opsAssistantMessages)
      .where(eq(opsAssistantMessages.id, assistantMessageId));
    const status = await getOpsRequestOperatorStatus(requestId);
    if (status.state === 'not_found' || !status.leaseReference) {
      throw new Error('missing retained result reference');
    }

    await reconcileOpsRequestSuccess({
      requestId,
      leaseReference: status.leaseReference,
      reason: 'The retained provider response was reviewed and confirmed.',
    });
    const replay = await POST(request(requestId) as never);

    expect(replay.status).toBe(200);
    expect((await requestMetadata(requestId)).state).toBe('complete');
    expect(runAgentLoopMock).toHaveBeenCalledOnce();
  });

  it('promotes expired provider work in operator status and never exposes its raw token', async () => {
    const user = await seedUser();
    const requestId = crypto.randomUUID();
    const seeded = await seedLifecycleIntent({
      user,
      requestId,
      state: 'provider_in_flight',
      leaseExpiresAt: new Date(Date.now() - 60_000),
    });

    const status = await getOpsRequestOperatorStatus(requestId);

    expect(status).toMatchObject({
      state: 'resolution_required',
      requestId,
      userId: user.id,
    });
    expect(status.state).not.toBe('not_found');
    if (status.state === 'not_found') throw new Error('missing status');
    expect(status.leaseReference).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(status)).not.toContain(seeded.token);
    expect((await requestMetadata(requestId)).state).toBe(
      'resolution_required',
    );
  });

  it('reconciles only the exact operator reference and rejects a stale token', async () => {
    const user = await seedUser();
    const requestId = crypto.randomUUID();
    await seedLifecycleIntent({
      user,
      requestId,
      state: 'provider_in_flight',
      leaseExpiresAt: new Date(Date.now() - 60_000),
    });
    const first = await getOpsRequestOperatorStatus(requestId);
    if (first.state === 'not_found' || !first.leaseReference) {
      throw new Error('missing reconciliation reference');
    }
    const replacement = crypto.randomUUID();
    await db
      .update(opsAssistantMessages)
      .set({
        responseJson: sql`COALESCE(${opsAssistantMessages.responseJson}, '{}'::jsonb) || ${JSON.stringify(
          {
            token: replacement,
          },
        )}::jsonb`,
      })
      .where(eq(opsAssistantMessages.id, requestId));

    await expect(
      reconcileOpsRequestFailure({
        requestId,
        leaseReference: first.leaseReference,
        reason: 'Provider evidence confirms the request did not complete.',
      }),
    ).rejects.toThrow(/token lost/i);
    expect((await requestMetadata(requestId)).state).toBe(
      'resolution_required',
    );
  });

  it('settles an exact operator-confirmed failure and replays it without provider work', async () => {
    const user = await seedUser();
    currentUser = user;
    const requestId = crypto.randomUUID();
    await seedLifecycleIntent({
      user,
      requestId,
      state: 'provider_in_flight',
      leaseExpiresAt: new Date(Date.now() - 60_000),
    });
    const status = await getOpsRequestOperatorStatus(requestId);
    if (status.state === 'not_found' || !status.leaseReference) {
      throw new Error('missing reconciliation reference');
    }

    await reconcileOpsRequestFailure({
      requestId,
      leaseReference: status.leaseReference,
      reason: 'Provider evidence confirms the request did not complete.',
    });
    const replay = await POST(request(requestId) as never);

    expect((await requestMetadata(requestId)).state).toBe('failed');
    expect(replay.status).toBe(503);
    expect(runAgentLoopMock).not.toHaveBeenCalled();
  });

  it('repairs a missing terminal audit once under concurrent exact retries', async () => {
    const user = await seedUser();
    const requestId = crypto.randomUUID();
    seededAuditTargetIds.push(requestId);
    await seedLifecycleIntent({
      user,
      requestId,
      state: 'provider_in_flight',
      leaseExpiresAt: new Date(Date.now() - 60_000),
    });
    const status = await getOpsRequestOperatorStatus(requestId);
    if (status.state === 'not_found' || !status.leaseReference) {
      throw new Error('missing reconciliation reference');
    }
    const input = {
      requestId,
      leaseReference: status.leaseReference,
      reason: 'Provider evidence confirms the request did not complete.',
    };
    await reconcileOpsRequestFailure(input);

    const delayedRecorder = async (
      audit: Parameters<typeof recordAdminAction>[0],
    ): Promise<void> => {
      await new Promise((resolve) => setTimeout(resolve, 75));
      await recordAdminAction(audit);
    };
    const completionAudit = {
      actorUserId: null,
      actorEmail: 'operator@example.com',
    };
    const results = await Promise.all([
      reconcileOpsRequestFailure(
        { ...input, completionAudit },
        { recordCompletionAudit: delayedRecorder },
      ),
      reconcileOpsRequestFailure(
        { ...input, completionAudit },
        { recordCompletionAudit: delayedRecorder },
      ),
    ]);

    expect(results).toEqual(['already_reconciled', 'already_reconciled']);
    expect(await db.select().from(adminAuditLog).where(
      eq(adminAuditLog.targetId, requestId),
    )).toHaveLength(1);
  });

  it('deduplicates the support escalation row and email outbox intent', async () => {
    const user = await seedUser();
    const requestId = crypto.randomUUID();
    const handlers = createOpsWriteHandlers({
      userId: user.id,
      canEscalate: true,
      requestId,
    });
    const invoke = () =>
      handlers.create_support_escalation!({ issue: 'I need help' }, {
        locale: 'en',
        activeTab: 'settings',
        permissions: { canEscalate: true },
      } as never);

    await invoke();
    await invoke();

    expect(
      await db
        .select()
        .from(assistantEscalations)
        .where(eq(assistantEscalations.id, requestId)),
    ).toHaveLength(1);
    const intents = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.dedupeKey, `ops-support_${requestId}`));
    expect(intents).toHaveLength(1);
    expect(intents[0]?.payload).toMatchObject({
      escalationId: requestId,
      userId: user.id,
      issue: 'I need help',
    });
  });

  it('settles known provider rejection after forced common-fence TTL expiry', async () => {
    const user = await seedUser();
    currentUser = user;
    const requestId = crypto.randomUUID();
    const seeded = await seedLifecycleIntent({
      user,
      requestId,
      state: 'reserved',
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    await beginOpsRequestProvider({
      requestId,
      userId: user.id,
      token: seeded.token,
    });
    // Force common-fence expiry so restore normalizes to resolution_required
    // while the domain row is still provider_in_flight.
    await db
      .update(workspaceMutationFences)
      .set({ leaseExpiresAt: new Date(Date.now() - 1_000) })
      .where(eq(workspaceMutationFences.userId, user.id));

    await failOpsRequest({
      requestId,
      userId: user.id,
      token: seeded.token,
      errorCode: 'provider_rejected',
    });

    expect((await requestMetadata(requestId)).state).toBe('failed');
    expect((await requestMetadata(requestId)).errorCode).toBe(
      'provider_rejected',
    );
    await expect(getWorkspaceMutationStatus(user.id)).resolves.toMatchObject({
      state: 'idle',
    });
  });

  it('returns 503 only after known rejection settles, not while provider_in_flight', async () => {
    const user = await seedUser();
    currentUser = user;
    const requestId = crypto.randomUUID();
    // Force common-fence TTL during the provider call (after begin, before settle).
    runAgentLoopMock.mockImplementationOnce(async () => {
      await db
        .update(workspaceMutationFences)
        .set({ leaseExpiresAt: new Date(Date.now() - 1_000) })
        .where(eq(workspaceMutationFences.userId, user.id));
      throw Object.assign(new Error('provider 400'), { status: 400 });
    });

    const result = await POST(request(requestId) as never);

    expect(result.status).toBe(503);
    expect((await requestMetadata(requestId)).state).toBe('failed');
    expect((await requestMetadata(requestId)).state).not.toBe(
      'provider_in_flight',
    );
  });

  it('live-settles legacy provider_in_flight completion and failure without workspace binding', async () => {
    const user = await seedUser();
    const failRequestId = crypto.randomUUID();
    const completeRequestId = crypto.randomUUID();
    const failSeeded = await seedLifecycleIntent({
      user,
      requestId: failRequestId,
      state: 'provider_in_flight',
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    const completeSeeded = await seedLifecycleIntent({
      user,
      requestId: completeRequestId,
      state: 'provider_in_flight',
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    // Explicitly ensure no workspace binding (rolling-deploy legacy).
    for (const id of [failRequestId, completeRequestId]) {
      const meta = await requestMetadata(id);
      delete meta.workspaceLeaseToken;
      delete meta.workspaceAuthorityEpoch;
      await db
        .update(opsAssistantMessages)
        .set({ responseJson: meta })
        .where(eq(opsAssistantMessages.id, id));
    }

    await failOpsRequest({
      requestId: failRequestId,
      userId: user.id,
      token: failSeeded.token,
      errorCode: 'provider_rejected',
    });
    expect((await requestMetadata(failRequestId)).state).toBe('failed');

    await completeOpsRequest({
      requestId: completeRequestId,
      userId: user.id,
      threadId: completeSeeded.threadId,
      assistantMessageId: completeSeeded.assistantMessageId,
      token: completeSeeded.token,
      result: response(),
    });
    expect((await requestMetadata(completeRequestId)).state).toBe('complete');
  });

  it('retains recoveryResult when legacy ambiguous success-local settlement quarantines', async () => {
    const user = await seedUser();
    const requestId = crypto.randomUUID();
    const seeded = await seedLifecycleIntent({
      user,
      requestId,
      state: 'provider_in_flight',
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    const meta = await requestMetadata(requestId);
    delete meta.workspaceLeaseToken;
    delete meta.workspaceAuthorityEpoch;
    await db
      .update(opsAssistantMessages)
      .set({ responseJson: meta })
      .where(eq(opsAssistantMessages.id, requestId));
    const retained = response();

    await markOpsRequestResolutionRequired({
      requestId,
      userId: user.id,
      token: seeded.token,
      errorCode: 'local_settlement_failed',
      recoveryResult: retained,
    });

    const quarantined = await requestMetadata(requestId);
    expect(quarantined.state).toBe('resolution_required');
    expect(quarantined.recoveryResult).toMatchObject(retained);

    const status = await getOpsRequestOperatorStatus(requestId);
    if (status.state === 'not_found' || !status.leaseReference) {
      throw new Error('missing legacy recovery reference');
    }
    await reconcileOpsRequestSuccess({
      requestId,
      leaseReference: status.leaseReference,
      reason: 'Retained provider response was verified after local settle failed.',
    });
    expect((await requestMetadata(requestId)).state).toBe('complete');
  });

  it('promotes and demotes operator status under a coherent transition snapshot', async () => {
    const user = await seedUser();
    const requestId = crypto.randomUUID();
    const seeded = await seedLifecycleIntent({
      user,
      requestId,
      state: 'reserved',
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    await beginOpsRequestProvider({
      requestId,
      userId: user.id,
      token: seeded.token,
    });

    const live = await getOpsRequestOperatorStatus(requestId);
    expect(live).toMatchObject({
      state: 'provider_in_flight',
      workspaceAuthorityEpoch: expect.stringMatching(/^\d+$/),
      workspaceLeaseReference: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    if (live.state === 'not_found') throw new Error('missing live status');
    expect(JSON.stringify(live)).not.toContain(seeded.token);
    const binding = await requestMetadata(requestId);
    expect(JSON.stringify(live)).not.toContain(
      String(binding.workspaceLeaseToken),
    );

    await db
      .update(opsAssistantMessages)
      .set({
        responseJson: sql`COALESCE(${opsAssistantMessages.responseJson}, '{}'::jsonb) || ${JSON.stringify(
          { leaseExpiresAt: new Date(Date.now() - 1_000).toISOString() },
        )}::jsonb`,
      })
      .where(eq(opsAssistantMessages.id, requestId));
    await db
      .update(workspaceMutationFences)
      .set({ leaseExpiresAt: new Date(Date.now() - 1_000) })
      .where(eq(workspaceMutationFences.userId, user.id));

    const promoted = await getOpsRequestOperatorStatus(requestId);
    expect(promoted).toMatchObject({
      state: 'resolution_required',
      errorCode: 'provider_lease_expired',
    });
    expect((await requestMetadata(requestId)).state).toBe(
      'resolution_required',
    );
    await expect(getWorkspaceMutationStatus(user.id)).resolves.toMatchObject({
      state: 'active',
      phase: 'resolution_required',
    });

    if (promoted.state === 'not_found' || !promoted.leaseReference) {
      throw new Error('missing promoted recovery reference');
    }
    await reconcileOpsRequestFailure({
      requestId,
      leaseReference: promoted.leaseReference,
      reason: 'Provider evidence confirms the request did not complete.',
    });
    const demoted = await getOpsRequestOperatorStatus(requestId);
    expect(demoted).toMatchObject({ state: 'failed' });
    await expect(getWorkspaceMutationStatus(user.id)).resolves.toMatchObject({
      state: 'idle',
    });
  });
});
