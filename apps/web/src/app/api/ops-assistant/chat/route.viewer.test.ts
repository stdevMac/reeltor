import { beforeEach, describe, expect, it, vi } from 'vitest';

const assertNotViewerMock = vi.hoisted(() => vi.fn());
const rateLimitMock = vi.hoisted(() => vi.fn());
const budgetMock = vi.hoisted(() => vi.fn());
const agentLoopMock = vi.hoisted(() => vi.fn());
const dbInsertMock = vi.hoisted(() => vi.fn());
const ViewerReadOnlyError = vi.hoisted(() => class ViewerReadOnlyError extends Error {});

vi.mock('@/lib/ensure-user', () => ({ ensureUser: vi.fn().mockResolvedValue({ id: 'viewer-1' }) }));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: (...args: unknown[]) => assertNotViewerMock(...args),
  ViewerReadOnlyError,
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: (...args: unknown[]) => rateLimitMock(...args) }));
vi.mock('@/lib/assistant/ops-budget', () => ({ opsDailySpendWithinCap: (...args: unknown[]) => budgetMock(...args) }));
vi.mock('@/lib/assistant/concierge-limits', () => ({ CONCIERGE_LIMITS: { maxMessageLength: 4_000 } }));
vi.mock('@/lib/assistant/llm', () => ({ getAssistantLlm: vi.fn() }));
vi.mock('@/lib/assistant/persistence', () => ({ createOpsWriteHandlers: vi.fn(() => ({})) }));
vi.mock('@/lib/assistant/ops-context', () => ({
  loadOpsBusinessContext: vi.fn(),
  loadOpsBusinessProfile: vi.fn(),
  loadOpsIntegrationStatus: vi.fn(),
  loadOpsSetupStatus: vi.fn(),
}));
vi.mock('@/lib/team-access', () => ({ getAppAccess: vi.fn() }));
vi.mock('@reeltor/agent', () => ({
  ToolRegistry: class ToolRegistry {},
  createOpsReadHandlers: vi.fn(() => ({})),
  defaultFailureResponse: vi.fn(),
  resolveOpsPermissions: vi.fn(),
  resolvePersona: vi.fn(),
  runAgentLoop: (...args: unknown[]) => agentLoopMock(...args),
  validateMessage: vi.fn(),
}));
vi.mock('@reeltor/db', () => ({
  db: { insert: (...args: unknown[]) => dbInsertMock(...args) },
  opsAssistantMessages: {},
  opsAssistantThreads: {},
  opsAssistantToolCalls: {},
  subscriptions: {},
}));

import { POST } from './route';

describe('POST /api/ops-assistant/chat Viewer authority', () => {
  beforeEach(() => {
    assertNotViewerMock.mockReset();
    rateLimitMock.mockReset();
    budgetMock.mockReset();
    agentLoopMock.mockReset();
    dbInsertMock.mockReset();
  });

  it('denies before parsing, rate/budget accounting, LLM, tools, or database mutation', async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
    const req = new Request('http://x/api/ops-assistant/chat', {
      method: 'POST',
      body: JSON.stringify({ message: 'change my listing', locale: 'en' }),
    });
    const res = await POST(req as never);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'viewer_read_only' });
    expect(rateLimitMock).not.toHaveBeenCalled();
    expect(budgetMock).not.toHaveBeenCalled();
    expect(agentLoopMock).not.toHaveBeenCalled();
    expect(dbInsertMock).not.toHaveBeenCalled();
  });
});
