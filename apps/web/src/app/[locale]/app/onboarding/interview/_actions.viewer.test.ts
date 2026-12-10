import { beforeEach, describe, expect, it, vi } from 'vitest';

const assertNotViewerMock = vi.hoisted(() => vi.fn());
const detectSourceMock = vi.hoisted(() => vi.fn());
const getProfileMock = vi.hoisted(() => vi.fn());
const upsertProfileMock = vi.hoisted(() => vi.fn());
const seedSampleMock = vi.hoisted(() => vi.fn());
const funnelMock = vi.hoisted(() => vi.fn());
const ensureUserMock = vi.hoisted(() => vi.fn());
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
vi.mock('@/lib/listing-import', () => ({ detectSource: (...args: unknown[]) => detectSourceMock(...args) }));
vi.mock('@reeltor/listings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@reeltor/listings')>();
  return {
    ...actual,
    AgentProfileSlugTakenError: class AgentProfileSlugTakenError extends Error {},
    getAgentProfileByUserId: (...args: unknown[]) => getProfileMock(...args),
    upsertAgentProfile: (...args: unknown[]) => upsertProfileMock(...args),
  };
});
vi.mock('@reeltor/scrapers', () => ({ sourceToMarket: vi.fn(() => 'US') }));
vi.mock('@/lib/sample-listing-seeder', () => ({ seedSilent: (...args: unknown[]) => seedSampleMock(...args) }));
vi.mock('@/lib/funnel-events', () => ({ recordFunnelEventOnce: (...args: unknown[]) => funnelMock(...args) }));
vi.mock('@/lib/team-access', () => ({
  getAppAccess: vi.fn().mockResolvedValue({ hasAccess: false }),
}));
vi.mock('@/lib/onboarding-import', () => ({
  claimAndEnqueueOnboardingImport: vi.fn().mockResolvedValue({ enqueued: false }),
}));
vi.mock('@/lib/paired-work-phone', () => ({
  getPairedWorkPhone: vi.fn().mockResolvedValue(null),
}));

import { completeInterview, runInterview } from './_actions';

const input = {
  displayName: 'Viewer Agent',
  focus: 'both' as const,
  city: 'Miami',
  languages: ['en'],
  locale: 'en',
  personalWhatsappE164: '+13055550100',
};

describe('interview Viewer authority', () => {
  beforeEach(() => {
    assertNotViewerMock.mockReset();
    ensureUserMock.mockReset().mockResolvedValue({ id: 'viewer-1' });
    detectSourceMock.mockReset();
    getProfileMock.mockReset();
    upsertProfileMock.mockReset();
    seedSampleMock.mockReset();
    funnelMock.mockReset();
  });

  it.each([
    ['runInterview', runInterview],
    ['completeInterview', completeInterview],
  ] as const)('%s writes the viewer their own profile and denies only the org-scoped seed', async (_name, action) => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
    // The profile, the slug and the funnel event are the ACTOR'S OWN rows. A
    // viewer with no agent_profile is bounced back here by decideAppGate on
    // every route, so denying the whole action traps them forever. Only the
    // sample listing is org-scoped, and only it stays denied.
    await expect(action(input)).resolves.toEqual({ ok: true });
    // The opt-in is not decoration: upsertAgentProfile keeps its own Viewer
    // fence for every other caller, so omitting it here throws inside the write
    // and the Viewer is trapped again with an untyped `generic`. Everything in
    // this file is mock-bound by construction (the authority seam is the unit
    // under test), so the escape itself is proved against a real profile row
    // and a real workspace scope in tests/interview-viewer-escape.test.ts.
    expect(upsertProfileMock).toHaveBeenCalledWith('viewer-1', expect.anything(), {
      allowViewerSelfIntake: true,
    });
    expect(seedSampleMock).not.toHaveBeenCalled();
  });

  it.each([
    ['runInterview', runInterview],
    ['completeInterview', completeInterview],
  ] as const)('%s returns unauthorized for a stale session', async (_name, action) => {
    ensureUserMock.mockRejectedValueOnce(new UnauthenticatedError());
    await expect(action(input)).resolves.toEqual({
      ok: false,
      errorCode: 'unauthorized',
    });
    expect(assertNotViewerMock).not.toHaveBeenCalled();
    expect(upsertProfileMock).not.toHaveBeenCalled();
    expect(seedSampleMock).not.toHaveBeenCalled();
    expect(funnelMock).not.toHaveBeenCalled();
  });

  it('re-throws a non-authority failure so Sentry still sees it', async () => {
    const boom = new Error('connection terminated unexpectedly');
    assertNotViewerMock.mockRejectedValueOnce(boom);
    await expect(runInterview(input)).rejects.toBe(boom);
  });
});
