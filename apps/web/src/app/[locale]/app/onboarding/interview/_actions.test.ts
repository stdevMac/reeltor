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
vi.mock('@/lib/listing-import', () => ({
  detectSource: (...args: unknown[]) => detectSourceMock(...args),
}));
vi.mock('@reeltor/listings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@reeltor/listings')>();
  return {
    ...actual,
    AgentProfileSlugTakenError: class AgentProfileSlugTakenError extends Error {},
    getAgentProfileByUserId: (...args: unknown[]) => getProfileMock(...args),
    upsertAgentProfile: (...args: unknown[]) => upsertProfileMock(...args),
  };
});
vi.mock('@reeltor/scrapers', () => ({
  sourceToMarket: vi.fn(() => 'US'),
}));
vi.mock('@/lib/sample-listing-seeder', () => ({
  seedSilent: (...args: unknown[]) => seedSampleMock(...args),
}));
vi.mock('@/lib/funnel-events', () => ({
  recordFunnelEventOnce: (...args: unknown[]) => funnelMock(...args),
}));
vi.mock('@/lib/team-access', () => ({
  getAppAccess: vi.fn().mockResolvedValue({ hasAccess: false }),
}));
const claimImportMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/onboarding-import', () => ({
  claimAndEnqueueOnboardingImport: (...args: unknown[]) => claimImportMock(...args),
}));
vi.mock('@/lib/paired-work-phone', () => ({
  getPairedWorkPhone: vi.fn().mockResolvedValue(null),
}));

import { runInterview } from './_actions';

describe('runInterview — AI assistant name', () => {
  beforeEach(() => {
    assertNotViewerMock.mockReset().mockResolvedValue(undefined);
    ensureUserMock.mockReset().mockResolvedValue({ id: 'agent-1' });
    detectSourceMock.mockReset();
    getProfileMock.mockReset().mockResolvedValue(null);
    upsertProfileMock.mockReset().mockResolvedValue({ id: 'p1' });
    seedSampleMock.mockReset().mockResolvedValue(undefined);
    funnelMock.mockReset().mockResolvedValue(undefined);
    claimImportMock.mockReset().mockResolvedValue({ enqueued: false });
  });

  it('persists the assistant name collected in the interview', async () => {
    await runInterview({
      displayName: 'Caro',
      focus: 'both',
      city: 'Buenos Aires',
      languages: ['es-AR'],
      locale: 'es-AR',
      personalWhatsappE164: '+5491133334444',
      aiName: 'Sofia',
    });
    expect(upsertProfileMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ aiName: 'Sofia' }),
      expect.anything(),
    );
  });

  it('leaves aiName null when the agent skips the field', async () => {
    await runInterview({
      displayName: 'Caro',
      focus: 'both',
      city: 'Buenos Aires',
      languages: ['es-AR'],
      locale: 'es-AR',
      personalWhatsappE164: '+5491133334444',
    });
    expect(upsertProfileMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ aiName: null }),
      expect.anything(),
    );
  });
});

describe('runInterview — listing URL', () => {
  const base = {
    displayName: 'Caro',
    focus: 'both' as const,
    city: 'Buenos Aires',
    languages: ['es-AR'],
    locale: 'es-AR',
    personalWhatsappE164: '+5491133334444',
  };

  beforeEach(() => {
    assertNotViewerMock.mockReset().mockResolvedValue(undefined);
    ensureUserMock.mockReset().mockResolvedValue({ id: 'agent-1' });
    detectSourceMock.mockReset().mockResolvedValue(null);
    getProfileMock.mockReset().mockResolvedValue(null);
    upsertProfileMock.mockReset().mockResolvedValue({ id: 'p1' });
    seedSampleMock.mockReset().mockResolvedValue(undefined);
    funnelMock.mockReset().mockResolvedValue(undefined);
    claimImportMock.mockReset().mockResolvedValue({ enqueued: false });
  });

  it('stores a scheme-less paste normalized to https', async () => {
    await expect(
      runInterview({ ...base, listingUrl: 'www.zonaprop.com.ar/depto-123.html' }),
    ).resolves.toEqual({ ok: true });
    expect(upsertProfileMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        onboardingListingUrl: 'https://www.zonaprop.com.ar/depto-123.html',
      }),
      expect.anything(),
    );
  });

  it('names the listing URL as the offending field instead of falling through to generic', async () => {
    await expect(
      runInterview({ ...base, listingUrl: 'javascript:alert(1)' }),
    ).resolves.toEqual({ ok: false, errorCode: 'invalid_listing_url' });
    expect(upsertProfileMock).not.toHaveBeenCalled();
  });

  it('returns importId when claimAndEnqueueOnboardingImport enqueues an import', async () => {
    claimImportMock.mockResolvedValueOnce({ enqueued: true, importId: 'imp-99' });
    await expect(
      runInterview({ ...base, listingUrl: 'https://www.zonaprop.com.ar/depto-123.html' }),
    ).resolves.toEqual({ ok: true, importId: 'imp-99' });
  });

  it('derives an accent-free slug from an accented name', async () => {
    await runInterview({
      displayName: 'José Pérez',
      focus: 'both',
      city: 'Córdoba',
      languages: ['es-AR'],
      locale: 'es-AR',
    });
    expect(upsertProfileMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ slug: 'jose-perez' }),
      expect.anything(),
    );
  });

  it('keeps curated service areas on a rerun and swaps only the city', async () => {
    getProfileMock.mockResolvedValue({
      slug: 'caro',
      city: 'Rosario',
      areasServed: ['Rosario', 'Funes', 'Roldán'],
    });
    await runInterview({
      displayName: 'Caro',
      focus: 'both',
      city: 'Buenos Aires',
      languages: ['es-AR'],
      locale: 'es-AR',
    });
    expect(upsertProfileMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        areasServed: ['Buenos Aires', 'Funes', 'Roldán'],
      }),
      expect.anything(),
    );
  });
});
