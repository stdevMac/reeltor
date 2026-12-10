/**
 * Tool-environment wiring for the Ops Assistant turn: the plan/status the model
 * is told about, the billing authority it is given, and the read handlers it
 * can call. All three used to be resolved from the actor's OWN subscriptions
 * row and a hardcoded owner role, which is wrong inside a brokerage.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ensureUserMock = vi.hoisted(() => vi.fn());
const resolveScopeMock = vi.hoisted(() => vi.fn());
const resolveOpsPermissionsMock = vi.hoisted(() => vi.fn());
const createOpsReadHandlersMock = vi.hoisted(() => vi.fn());
const createProductKnowledgeHandlersMock = vi.hoisted(() => vi.fn());
const agentLoopMock = vi.hoisted(() => vi.fn());
const registryArgsMock = vi.hoisted(() => vi.fn());
const orgRowsMock = vi.hoisted(() => ({ rows: [] as { ownerUserId: string }[] }));
const ViewerReadOnlyError = vi.hoisted(() => class ViewerReadOnlyError extends Error {});

vi.mock('@/lib/ensure-user', () => ({ ensureUser: (...a: unknown[]) => ensureUserMock(...a) }));
vi.mock('@/lib/org-context', () => ({ assertNotViewer: vi.fn(), ViewerReadOnlyError }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: vi.fn(async () => ({ allowed: true })) }));
vi.mock('@/lib/assistant/ops-budget', () => ({ opsDailySpendWithinCap: vi.fn(async () => true) }));
vi.mock('@/lib/assistant/concierge-limits', () => ({
  CONCIERGE_LIMITS: { maxMessageLength: 4_000 },
}));
vi.mock('@/lib/assistant/llm', () => ({
  getAssistantLlm: vi.fn(() => ({ primary: 'primary-llm', fallback: 'fallback-llm' })),
}));
vi.mock('@/lib/assistant/persistence', () => ({ createOpsWriteHandlers: vi.fn(() => ({})) }));
vi.mock('@/lib/assistant/ops-context', () => ({
  loadOpsBusinessContext: vi.fn(),
  loadOpsBusinessProfile: vi.fn(),
  loadOpsIntegrationStatus: vi.fn(),
  loadOpsLeadSummary: vi.fn(),
  loadOpsRecentVideos: vi.fn(),
  loadOpsSetupStatus: vi.fn(),
  loadOpsUpcomingViewings: vi.fn(),
}));
vi.mock('@/lib/assistant/ops-request-lifecycle', () => ({
  OPS_REQUEST_PROVIDER_TTL_MS: 120_000,
  OpsRequestTokenLostError: class OpsRequestTokenLostError extends Error {},
  beginOpsRequestProvider: vi.fn(async () => undefined),
  completeOpsRequest: vi.fn(async () => undefined),
  failOpsRequest: vi.fn(async () => 'failed'),
  heartbeatOpsRequestProvider: vi.fn(async () => undefined),
  markOpsRequestResolutionRequired: vi.fn(async () => undefined),
  newOpsRequestReservation: vi.fn((assistantMessageId: string) => ({
    token: 'token-1',
    assistantMessageId,
    state: 'reserved',
  })),
  opsDatabaseNow: vi.fn(async () => new Date('2026-07-31T12:00:00.000Z')),
  opsRequestLeaseExpired: vi.fn(() => false),
  parseOpsRequestMetadata: vi.fn(() => null),
  renewOpsRequestReservation: vi.fn((m: unknown) => m),
}));
vi.mock('@reeltor/agent', () => ({
  ToolRegistry: class ToolRegistry {
    constructor(defs: unknown, handlers: Record<string, unknown>) {
      registryArgsMock(defs, handlers);
    }
  },
  createOpsReadHandlers: (...a: unknown[]) => createOpsReadHandlersMock(...a),
  createProductKnowledgeHandlers: (...a: unknown[]) =>
    createProductKnowledgeHandlersMock(...a),
  defaultFailureResponse: vi.fn(),
  resolveOpsPermissions: (...a: unknown[]) => resolveOpsPermissionsMock(...a),
  resolvePersona: vi.fn(() => ({ id: 'ops' })),
  runAgentLoop: (...a: unknown[]) => agentLoopMock(...a),
  validateMessage: vi.fn(() => undefined),
}));
vi.mock('@reeltor/db', () => {
  // `.values()` is awaited directly for the message insert and chained with
  // `.returning()` for the thread insert, so it has to be both.
  const valuesResult = {
    returning: async () => [{ id: 'thread-1' }],
    then: (resolve: (v: unknown) => unknown) => Promise.resolve(undefined).then(resolve),
  };
  const txBuilder = () => {
    let forUpdate = false;
    const builder: Record<string, unknown> = {
      from: () => builder,
      where: () => builder,
      for: () => {
        forUpdate = true;
        return builder;
      },
      limit: async () => (forUpdate ? [] : orgRowsMock.rows),
    };
    return builder;
  };
  const dbBuilder = () => {
    const builder: Record<string, unknown> = {
      from: () => builder,
      where: () => builder,
      orderBy: () => builder,
      limit: async () => [],
    };
    return builder;
  };
  return {
    db: {
      select: () => dbBuilder(),
      transaction: async (cb: (tx: unknown) => unknown) =>
        cb({
          select: () => txBuilder(),
          insert: () => ({ values: () => valuesResult }),
          update: () => ({ set: () => ({ where: async () => undefined }) }),
        }),
    },
    lockWorkspaceTransition: vi.fn(async () => undefined),
    resolveWorkspaceScope: (...a: unknown[]) => resolveScopeMock(...a),
    opsAssistantMessages: {},
    opsAssistantThreads: {},
    organizations: {},
    WorkspaceMutationInProgressError: class WorkspaceMutationInProgressError extends Error {},
    WorkspaceMutationViewerError: class WorkspaceMutationViewerError extends Error {},
  };
});

import { POST } from './route';
import {
  loadOpsLeadSummary,
  loadOpsRecentVideos,
  loadOpsUpcomingViewings,
} from '@/lib/assistant/ops-context';

const PERMISSIONS = {
  canRead: true,
  canWrite: true,
  canEscalate: true,
  canAccessBilling: true,
};

function post() {
  const req = new Request('http://x/api/ops-assistant/chat', {
    method: 'POST',
    body: JSON.stringify({ message: 'what is my plan?', locale: 'en' }),
  });
  return POST(req as never);
}

/** The env object handed to the agent loop for this turn. */
function loopEnv(): Record<string, unknown> {
  const [args] = agentLoopMock.mock.calls.at(-1) as [{ env: Record<string, unknown> }];
  return args.env;
}

beforeEach(() => {
  ensureUserMock.mockReset().mockResolvedValue({ id: 'user-1' });
  resolveScopeMock.mockReset();
  resolveOpsPermissionsMock.mockReset().mockReturnValue(PERMISSIONS);
  createOpsReadHandlersMock.mockReset().mockReturnValue({ get_setup_status: vi.fn() });
  createProductKnowledgeHandlersMock
    .mockReset()
    .mockReturnValue({ search_product_knowledge: vi.fn() });
  agentLoopMock.mockReset().mockResolvedValue({ response: { answer: 'ok' } });
  registryArgsMock.mockReset();
  orgRowsMock.rows = [];
  resolveScopeMock.mockResolvedValue({ kind: 'personal', userId: 'user-1' });
});

describe('POST /api/ops-assistant/chat tool environment', () => {
  it('passes active self-hosted environment with no SaaS plan tier for personal workspaces', async () => {
    const res = await post();
    expect(res.status).toBe(200);
    expect(loopEnv()).toMatchObject({
      userId: 'user-1',
      locale: 'en',
      plan: null,
      subscriptionStatus: 'active',
    });
  });

  it('passes active self-hosted environment for organization members without exposing billing status', async () => {
    resolveScopeMock.mockResolvedValue({
      kind: 'organization',
      orgId: 'org-1',
      actorUserId: 'user-1',
      role: 'agent',
    });
    orgRowsMock.rows = [{ ownerUserId: 'owner-9' }];
    const res = await post();
    expect(res.status).toBe(200);
    expect(loopEnv()).toMatchObject({ plan: null, subscriptionStatus: 'active' });
  });
});

describe('POST /api/ops-assistant/chat billing authority', () => {
  it('treats a personal workspace as its own owner', async () => {
    await post();
    expect(resolveOpsPermissionsMock).toHaveBeenLastCalledWith(true, 'owner');
  });

  it('passes a non-owner member their org role', async () => {
    resolveScopeMock.mockResolvedValue({
      kind: 'organization',
      orgId: 'org-1',
      actorUserId: 'user-1',
      role: 'agent',
    });
    orgRowsMock.rows = [{ ownerUserId: 'owner-9' }];
    await post();
    expect(resolveOpsPermissionsMock).toHaveBeenLastCalledWith(true, 'agent');
  });

  it("keeps the account owner an owner even though their membership role is 'manager'", async () => {
    // createOrganization seats the owner as a 'manager' member — org_role has no
    // 'owner' value — so role alone would lock the one person who CAN pay.
    resolveScopeMock.mockResolvedValue({
      kind: 'organization',
      orgId: 'org-1',
      actorUserId: 'user-1',
      role: 'manager',
    });
    orgRowsMock.rows = [{ ownerUserId: 'user-1' }];
    await post();
    expect(resolveOpsPermissionsMock).toHaveBeenLastCalledWith(true, 'owner');
  });

  it('passes a non-owner manager their org role', async () => {
    resolveScopeMock.mockResolvedValue({
      kind: 'organization',
      orgId: 'org-1',
      actorUserId: 'user-1',
      role: 'manager',
    });
    orgRowsMock.rows = [{ ownerUserId: 'owner-9' }];
    await post();
    expect(resolveOpsPermissionsMock).toHaveBeenLastCalledWith(true, 'manager');
  });

  it('hands the resolved permission set to the tool env', async () => {
    await post();
    expect(loopEnv().permissions).toBe(PERMISSIONS);
  });
});

describe('POST /api/ops-assistant/chat tool registry', () => {
  it('injects the workspace-data loaders', async () => {
    await post();
    expect(createOpsReadHandlersMock).toHaveBeenCalledWith(
      expect.objectContaining({
        loadRecentVideos: loadOpsRecentVideos,
        loadLeadSummary: loadOpsLeadSummary,
        loadUpcomingViewings: loadOpsUpcomingViewings,
      }),
    );
  });

  it('registers the shared product-knowledge handlers without duplicating a name', async () => {
    await post();
    expect(createProductKnowledgeHandlersMock).toHaveBeenCalled();
    const [, handlers] = registryArgsMock.mock.calls.at(-1) as [
      unknown,
      Record<string, unknown>,
    ];
    expect(Object.keys(handlers)).toContain('search_product_knowledge');
    expect(Object.keys(handlers)).toContain('get_setup_status');
    expect(new Set(Object.keys(handlers)).size).toBe(Object.keys(handlers).length);
  });
});
