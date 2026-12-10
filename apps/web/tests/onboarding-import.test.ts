/**
 * A1 — first-paid-access auto-import of the onboarding listing URL.
 * The UPDATE ... WHERE onboarding_listing_imported_at IS NULL RETURNING claim
 * is the idempotency guard: replays and races collapse to one enqueue.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, users, agentProfile, listingImports } from '@reeltor/db';

const enqueueMock = vi.hoisted(() => vi.fn(async () => {}));
const createImportMocks = vi.hoisted(() => {
  const createImport = vi.fn();
  let actualCreateImport:
    | ((...args: unknown[]) => Promise<unknown>)
    | null = null;
  return {
    createImport,
    setActual(fn: (...args: unknown[]) => Promise<unknown>) {
      actualCreateImport = fn;
      createImport.mockImplementation(fn);
    },
    restoreActual() {
      createImport.mockReset();
      if (actualCreateImport) {
        createImport.mockImplementation(actualCreateImport);
      }
    },
  };
});

vi.mock('@/lib/scrape-listing-queue', () => ({
  enqueueScrapeListing: enqueueMock,
}));

vi.mock('@/lib/listing-import', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/listing-import')>();
  createImportMocks.setActual(
    actual.createImportWithScrapeOutbox as (...args: unknown[]) => Promise<unknown>,
  );
  return {
    ...actual,
    createImportWithScrapeOutbox: (...args: unknown[]) =>
      createImportMocks.createImport(...args),
  };
});

import { claimAndEnqueueOnboardingImport } from '@/lib/onboarding-import';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedUserWithProfile(url: string | null) {
  const [u] = await db
    .insert(users)
    .values({ email: `oi-${rnd()}@test.local` })
    .returning();
  await db.insert(agentProfile).values({
    userId: u!.id,
    slug: `oi-${rnd()}`,
    displayName: 'Onboarding Import',
    onboardingListingUrl: url,
  });
  return u!;
}

describe('claimAndEnqueueOnboardingImport (A1)', () => {
  beforeEach(() => {
    enqueueMock.mockClear();
    createImportMocks.restoreActual();
  });

  it('enqueues exactly once for a supported URL; the second call is a no-op', async () => {
    const u = await seedUserWithProfile(
      'https://www.zonaprop.com.ar/propiedades/depto-palermo-123.html',
    );
    const first = await claimAndEnqueueOnboardingImport(u.id);
    expect(first.enqueued).toBe(true);
    expect(first.importId).toBeTruthy();

    const second = await claimAndEnqueueOnboardingImport(u.id);
    expect(second).toEqual({ enqueued: false, reason: 'no_claim' });

    const imports = await db
      .select()
      .from(listingImports)
      .where(eq(listingImports.userId, u.id));
    expect(imports).toHaveLength(1);
    expect(imports[0]!.status).toBe('pending');
    expect(enqueueMock).toHaveBeenCalledTimes(1);

    const [profile] = await db
      .select({ importedAt: agentProfile.onboardingListingImportedAt })
      .from(agentProfile)
      .where(eq(agentProfile.userId, u.id));
    expect(profile!.importedAt).not.toBeNull();
  });

  it('no-ops when the profile has no onboarding URL', async () => {
    const u = await seedUserWithProfile(null);
    const res = await claimAndEnqueueOnboardingImport(u.id);
    expect(res).toEqual({ enqueued: false, reason: 'no_claim' });
    expect(enqueueMock).not.toHaveBeenCalled();
  });

  it('consumes the claim but creates no import for an unsupported URL', async () => {
    const u = await seedUserWithProfile('https://example.com/some-listing');
    const res = await claimAndEnqueueOnboardingImport(u.id);
    expect(res).toEqual({ enqueued: false, reason: 'unsupported_source' });
    const imports = await db
      .select()
      .from(listingImports)
      .where(eq(listingImports.userId, u.id));
    expect(imports).toHaveLength(0);

    // Claim stays consumed so webhook replays do not re-attempt forever.
    const [profile] = await db
      .select({ importedAt: agentProfile.onboardingListingImportedAt })
      .from(agentProfile)
      .where(eq(agentProfile.userId, u.id));
    expect(profile!.importedAt).not.toBeNull();
  });

  it('no-ops for a user without any profile row', async () => {
    const [u] = await db
      .insert(users)
      .values({ email: `oi-${rnd()}@test.local` })
      .returning();
    const res = await claimAndEnqueueOnboardingImport(u!.id);
    expect(res).toEqual({ enqueued: false, reason: 'no_claim' });
  });

  it('releases the claim on transient createImport failure so a retry can re-claim', async () => {
    const u = await seedUserWithProfile(
      'https://www.zonaprop.com.ar/propiedades/depto-recoleta-456.html',
    );
    createImportMocks.createImport.mockRejectedValueOnce(
      new Error('outbox insert failed'),
    );

    const first = await claimAndEnqueueOnboardingImport(u.id);
    expect(first).toEqual({ enqueued: false, reason: 'error' });

    const [afterFail] = await db
      .select({ importedAt: agentProfile.onboardingListingImportedAt })
      .from(agentProfile)
      .where(eq(agentProfile.userId, u.id));
    expect(afterFail!.importedAt).toBeNull();

    const second = await claimAndEnqueueOnboardingImport(u.id);
    expect(second.enqueued).toBe(true);
    expect(second.importId).toBeTruthy();

    const imports = await db
      .select()
      .from(listingImports)
      .where(eq(listingImports.userId, u.id));
    expect(imports).toHaveLength(1);
  });
});
