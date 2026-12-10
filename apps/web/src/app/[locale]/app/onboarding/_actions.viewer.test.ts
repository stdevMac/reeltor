import { beforeEach, describe, expect, it, vi } from 'vitest';

const assertNotViewerMock = vi.hoisted(() => vi.fn());
const ensureUserMock = vi.hoisted(() => vi.fn());
const upsertAgentProfileMock = vi.hoisted(() => vi.fn());
const seedSampleMock = vi.hoisted(() => vi.fn());
const ViewerReadOnlyError = vi.hoisted(
  () =>
    class ViewerReadOnlyError extends Error {
      constructor(message = 'viewer role is read-only') {
        super(message);
        this.name = 'ViewerReadOnlyError';
      }
    },
);
const UnauthenticatedError = vi.hoisted(
  () =>
    class UnauthenticatedError extends Error {
      constructor() {
        super('unauthenticated');
        this.name = 'UnauthenticatedError';
      }
    },
);

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: ensureUserMock,
  UnauthenticatedError,
}));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: (...args: unknown[]) => assertNotViewerMock(...args),
  ViewerReadOnlyError,
}));
vi.mock('@reeltor/listings', () => ({
  AgentProfileSlugTakenError: class AgentProfileSlugTakenError extends Error {},
  upsertAgentProfile: (...args: unknown[]) => upsertAgentProfileMock(...args),
}));
vi.mock('@/lib/sample-listing-seeder', () => ({ seedSilent: (...args: unknown[]) => seedSampleMock(...args) }));

import { runOnboarding } from './_actions';

const input = {
  slug: 'viewer-agent',
  displayName: 'Viewer Agent',
  languagesCsv: 'en',
  locale: 'en',
};

describe('runOnboarding Viewer authority', () => {
  beforeEach(() => {
    assertNotViewerMock.mockReset();
    ensureUserMock.mockReset().mockResolvedValue({ id: 'viewer-1' });
    upsertAgentProfileMock.mockReset();
    seedSampleMock.mockReset();
  });

  it('denies before profile or sample-listing mutations', async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
    // Typed errorCode, not a raw throw: the interview form only knows how to
    // render `ok === false`, and an escaping throw becomes an error digest.
    await expect(runOnboarding(input)).resolves.toEqual({
      ok: false,
      errorCode: 'viewer_read_only',
      userId: 'viewer-1',
    });
    expect(upsertAgentProfileMock).not.toHaveBeenCalled();
    expect(seedSampleMock).not.toHaveBeenCalled();
  });

  it('returns unauthorized for a stale session instead of throwing', async () => {
    ensureUserMock.mockRejectedValueOnce(new UnauthenticatedError());
    await expect(runOnboarding(input)).resolves.toEqual({
      ok: false,
      errorCode: 'unauthorized',
    });
    expect(assertNotViewerMock).not.toHaveBeenCalled();
    expect(upsertAgentProfileMock).not.toHaveBeenCalled();
    expect(seedSampleMock).not.toHaveBeenCalled();
  });

  it('re-throws a non-authority failure so Sentry still sees it', async () => {
    const boom = new Error('connection terminated unexpectedly');
    assertNotViewerMock.mockRejectedValueOnce(boom);
    await expect(runOnboarding(input)).rejects.toBe(boom);
  });
});
