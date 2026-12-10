import { beforeEach, describe, expect, it, vi } from 'vitest';

// Viewer read-only guard on the inbox-mutation server actions. A read-only team
// member (org_members.role='viewer') must not change conversation control or
// clear demo threads on the org. The guard throws ViewerReadOnlyError before any
// mutation. All dependencies are mocked so this runs without Postgres.

const ensureUserMock = vi.hoisted(() => vi.fn());
const assertNotViewerMock = vi.hoisted(() => vi.fn());
const threadsMocks = vi.hoisted(() => ({
  setConversationMode: vi.fn(),
  pauseAllAutoConversations: vi.fn(),
  resumeAllPausedConversations: vi.fn(),
  deleteDemoThreads: vi.fn(),
}));
const ViewerReadOnlyError = vi.hoisted(
  () =>
    class ViewerReadOnlyError extends Error {
      constructor(message = 'viewer role is read-only') {
        super(message);
        this.name = 'ViewerReadOnlyError';
      }
    },
);

vi.mock('@/lib/ensure-user', () => ({ ensureUser: ensureUserMock }));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: assertNotViewerMock,
  ViewerReadOnlyError,
}));
vi.mock('@/lib/threads', () => threadsMocks);
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ set: vi.fn() }),
}));

import {
  clearDemoThreadAction,
  pauseAllAction,
  resumeAllAction,
  setModeAction,
} from './_actions';

describe('inbox actions — viewer read-only guard', () => {
  beforeEach(() => {
    ensureUserMock.mockReset();
    ensureUserMock.mockResolvedValue({ id: 'u1' });
    assertNotViewerMock.mockReset();
    threadsMocks.setConversationMode.mockReset();
    threadsMocks.pauseAllAutoConversations.mockReset();
    threadsMocks.resumeAllPausedConversations.mockReset();
    threadsMocks.deleteDemoThreads.mockReset();
  });

  it('setModeAction throws for a viewer, never mutates', async () => {
    assertNotViewerMock.mockRejectedValue(new ViewerReadOnlyError());
    await expect(setModeAction('en', 'c1', 'paused')).rejects.toThrow(
      'viewer role is read-only',
    );
    expect(threadsMocks.setConversationMode).not.toHaveBeenCalled();
  });

  it('pauseAllAction throws for a viewer', async () => {
    assertNotViewerMock.mockRejectedValue(new ViewerReadOnlyError());
    await expect(pauseAllAction('en')).rejects.toThrow('viewer role is read-only');
    expect(threadsMocks.pauseAllAutoConversations).not.toHaveBeenCalled();
  });

  it('resumeAllAction throws for a viewer', async () => {
    assertNotViewerMock.mockRejectedValue(new ViewerReadOnlyError());
    await expect(resumeAllAction('en')).rejects.toThrow('viewer role is read-only');
    expect(threadsMocks.resumeAllPausedConversations).not.toHaveBeenCalled();
  });

  it('clearDemoThreadAction throws for a viewer', async () => {
    assertNotViewerMock.mockRejectedValue(new ViewerReadOnlyError());
    await expect(clearDemoThreadAction('en')).rejects.toThrow(
      'viewer role is read-only',
    );
    expect(threadsMocks.deleteDemoThreads).not.toHaveBeenCalled();
  });

  it('a non-viewer advances past the guard (setConversationMode is reached)', async () => {
    assertNotViewerMock.mockResolvedValue({ user: { id: 'u1' }, org: null });
    await setModeAction('en', 'c1', 'paused');
    expect(threadsMocks.setConversationMode).toHaveBeenCalledWith(
      'u1',
      'c1',
      'paused',
    );
  });
});
