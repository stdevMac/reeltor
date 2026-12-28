import { describe, expect, it, vi, beforeEach } from 'vitest';

import { halfSteps, priceToCents, wholeUnitsToCents, nonNegativeInt, parseFees } from './_money';

// --- Mocks for the server-action tests (H7 ft²→m² conversion) ---
const MOCK_LISTING_ID = '00000000-0000-4000-8000-000000000001';
const createListing = vi
  .fn()
  .mockResolvedValue({ id: MOCK_LISTING_ID, orgId: null, status: 'active' });
const updateListing = vi.fn().mockResolvedValue({ id: MOCK_LISTING_ID });
const getListingPrivateMock = vi.hoisted(() => vi.fn());
const getAppAccessMock = vi.hoisted(() => vi.fn());
const checkUploadedObjectSizeMock = vi.hoisted(() => vi.fn());
const loadImportForUserMock = vi.hoisted(() => vi.fn());
const attachCreatedListingPhotosMock = vi.hoisted(() => vi.fn());
const headObjectMock = vi.hoisted(() => vi.fn());

const publishListingMock = vi.hoisted(() => vi.fn());
const refreshListingMatchesMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/listing-publish', () => ({ publishListing: publishListingMock }));
vi.mock('@/lib/lead-match-refresh', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/lead-match-refresh')>()),
  refreshListingMatches: refreshListingMatchesMock,
}));
vi.mock('@/lib/ensure-user', () => ({
  ensureUser: vi.fn().mockResolvedValue({ id: 'u1' }),
}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/funnel-events', () => ({
  recordFunnelEventOnce: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@reeltor/media/classify-photo', () => ({
  PhotoClassificationError: class PhotoClassificationError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
  classifyPhoto: vi.fn(),
}));
vi.mock('@reeltor/storage-notify/r2', () => ({
  publicDownload: vi.fn(),
  headObject: (...args: unknown[]) => headObjectMock(...args),
}));
vi.mock('@/lib/listing-photo-creation', () => ({
  attachCreatedListingPhotos: (...args: unknown[]) =>
    attachCreatedListingPhotosMock(...args),
}));
// These two modules were added by Lane B (billing gates in createListingAction).
// The area-unit conversion tests under test here call createListingAction with
// user.id = 'u1' (not a valid UUID). Both new helpers hit Postgres with that id,
// which throws "invalid input syntax for type uuid". Mock them out so these
// tests stay focused on area conversion, not subscription/cap logic (those have
// their own dedicated test files: listing-cap.test.ts, subscription-access.ts).
vi.mock('@/lib/team-access', () => ({
  getAppAccess: getAppAccessMock,
}));
// createListingAction now also calls assertNotViewer (FIX B). Like getAppAccess
// above, its real path hits Postgres with the non-UUID 'u1' via getOrgContext.
// Stub it as a no-op (solo, not a viewer). The viewer-block path has dedicated
// coverage in org-context.test.ts and the route integration tests.
const assertNotViewerMock = vi.hoisted(() => vi.fn());
// Define ViewerReadOnlyError inside the hoisted mock so the source's `instanceof`
// check and this test share ONE class identity (importOriginal would hand back a
// second copy, breaking instanceof across the module boundary).
const ViewerReadOnlyError = vi.hoisted(
  () =>
    class ViewerReadOnlyError extends Error {
      constructor(message = 'viewer role is read-only') {
        super(message);
        this.name = 'ViewerReadOnlyError';
      }
    },
);
vi.mock('@/lib/org-context', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    assertNotViewer: assertNotViewerMock,
    ViewerReadOnlyError,
  };
});
const listingCapDecisionMock = vi.hoisted(() => vi.fn());
const settleActiveListingSlotMock = vi.hoisted(() => vi.fn());
const billedSeatsForUserMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/listing-cap', () => ({
  listingCapDecision: listingCapDecisionMock,
  countActiveListings: vi.fn().mockResolvedValue(0),
  billedSeatsForUser: billedSeatsForUserMock,
  settleActiveListingSlot: settleActiveListingSlotMock,
  // Keep the real predicate: the actions branch on it to decide whether a
  // transition even needs settling, so stubbing it would hide the branch.
  isActiveListingStatus: (status: string): boolean =>
    ['active', 'pending', 'held'].includes(status),
}));
vi.mock('@/lib/upload-object-size', () => ({
  checkUploadedObjectSize: checkUploadedObjectSizeMock,
}));
vi.mock('@/lib/listing-import', () => ({
  loadImportForUser: loadImportForUserMock,
}));
vi.mock('@/lib/cancel-listing-viewings', () => ({
  cancelListingViewingsAndNotify: vi.fn().mockResolvedValue(undefined),
  publicSlugsForListing: vi.fn().mockResolvedValue([]),
}));
// NOTE: @reeltor/db is intentionally NOT mocked — the global tests/_setup.ts
// imports { db, users } from it for cleanup, and createListing is stubbed so
// no rows are actually written (importId is null in these tests).
// Keep the real markets math (M2_TO_SQFT / getMarketProfile) but stub the
// db-backed service calls so we can assert what m² value gets persisted.
vi.mock('@reeltor/listings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@reeltor/listings')>();
  return {
    ...actual,
    createListing: (...args: unknown[]) => createListing(...args),
    updateListing: (...args: unknown[]) => updateListing(...args),
    getListingPrivate: getListingPrivateMock,
    getAgentProfileByUserId: vi.fn().mockResolvedValue({ slug: 'agent' }),
    rankLeadsForListing: vi.fn(),
    setFieldVisibility: vi.fn(),
  };
});

beforeEach(() => {
  publishListingMock.mockReset().mockResolvedValue(true);
  refreshListingMatchesMock.mockReset().mockResolvedValue(undefined);
  listingCapDecisionMock.mockReset();
  listingCapDecisionMock.mockReturnValue({ allowed: true });
  billedSeatsForUserMock.mockReset();
  billedSeatsForUserMock.mockResolvedValue(0);
  settleActiveListingSlotMock.mockReset();
  settleActiveListingSlotMock.mockResolvedValue({ demoted: false });
  assertNotViewerMock.mockReset();
  assertNotViewerMock.mockResolvedValue({ user: { id: 'u1' }, org: null });
  getAppAccessMock.mockReset();
  getAppAccessMock.mockResolvedValue({
    hasAccess: true,
    status: 'active',
    plan: 'solo',
    // The cap gates read entitledPlan (null once a sub lapses), not plan.
    entitledPlan: 'solo',
  });
  checkUploadedObjectSizeMock.mockReset();
  checkUploadedObjectSizeMock.mockResolvedValue({
    ok: true,
    sizeBytes: 1024,
  });
  loadImportForUserMock.mockReset();
  loadImportForUserMock.mockResolvedValue(null);
  attachCreatedListingPhotosMock.mockReset().mockResolvedValue({ ok: true, attached: 0 });
  headObjectMock.mockReset().mockResolvedValue({
    sizeBytes: 1024,
    contentType: 'image/jpeg',
    checksum: 'etag',
    lastModified: new Date(),
  });
  getListingPrivateMock.mockReset();
  getListingPrivateMock.mockResolvedValue({
    id: 'l1',
    status: 'draft',
    priceCents: null,
    isSample: false,
  });
});

describe('listing money parsing', () => {
  it('stores whole units as cents', () => {
    expect(wholeUnitsToCents('1200')).toBe(120000);
    expect(wholeUnitsToCents('1200.50')).toBe(120050);
    expect(wholeUnitsToCents('')).toBeNull();
  });
  it('reads thousands separators, and refuses a price it cannot read', () => {
    expect(wholeUnitsToCents('1.200,50')).toBe(120050);
    expect(priceToCents('250.000')).toBe(25_000_000);
    expect(priceToCents(' ')).toBeNull();
    expect(priceToCents('1.5M')).toBeNaN();
  });
  it('keeps half baths', () => {
    expect(['2.5', '2,5', '3', '', '-1', '2.3'].map(halfSteps)).toEqual([2.5, 2.5, 3, null, NaN, NaN]);
  });
  it('rejects hex and scientific notation', () => {
    expect(wholeUnitsToCents('0x1F4')).toBeNull();
    expect(wholeUnitsToCents('1e5')).toBeNull();
  });
  it('nonNegativeInt accepts counts and rejects signed/scientific junk', () => {
    expect(nonNegativeInt('3')).toBe(3);
    expect(nonNegativeInt('0')).toBe(0);
    expect(nonNegativeInt('')).toBeNull();
    expect(nonNegativeInt('-2')).toBeNull();
    expect(nonNegativeInt('1.5')).toBeNull();
    expect(nonNegativeInt('1e2')).toBeNull();
  });
  it('parses market fee lines, dropping empties', () => {
    const fd = new FormData();
    fd.set('fee_expensas_amount', '5460');
    fd.set('fee_expensas_currency', 'ARS');
    fd.set('fee_iptu_amount', ''); // empty → dropped
    expect(parseFees(fd, 'AR')).toEqual([
      {
        key: 'expensas',
        amountCents: 546000,
        currency: 'ARS',
        cadence: 'monthly',
      },
    ]);
  });
  it('drops a fee line with a zero amount', () => {
    const fd = new FormData();
    fd.set('fee_expensas_amount', '0');
    fd.set('fee_expensas_currency', 'ARS');
    expect(parseFees(fd, 'AR')).toEqual([]);
  });
});

describe('listing area-unit conversion (H7)', () => {
  beforeEach(() => {
    createListing.mockClear();
    updateListing.mockClear();
  });

  function createForm(market: string): FormData {
    const fd = new FormData();
    fd.set('title', 'Test');
    fd.set('addressFull', '123 Main St');
    fd.set('market', market);
    fd.set('m2', '800'); // entered in the labelled unit
    fd.set('m2Covered', '700');
    return fd;
  }

  it('converts entered ft²→m² on a sqft market (US): 800 ft² → ~74 m²', async () => {
    const { createListingAction } = await import('./_actions');
    await createListingAction('en', null, createForm('US'));
    expect(createListing).toHaveBeenCalledTimes(1);
    const data = createListing.mock.calls[0][1] as {
      m2: number;
      m2Covered: number;
    };
    expect(data.m2).toBe(74.32);
    expect(data.m2Covered).toBe(65.03);
  });

  it('stores the raw value verbatim on a metric market (AR): 800 → 800 m²', async () => {
    const { createListingAction } = await import('./_actions');
    await createListingAction('es-AR', null, createForm('AR'));
    const data = createListing.mock.calls[0][1] as {
      m2: number;
      m2Covered: number;
    };
    expect(data.m2).toBe(800);
    expect(data.m2Covered).toBe(700);
  });

  it.each(['create', 'edit'])('keeps the ft² the agent typed through %s', async (mode) => {
    const { formatAreaUnit } = await import('@/lib/format-area');
    const actions = await import('./_actions');
    const form = createForm('US');
    form.set('m2', '1650');
    if (mode === 'create') await actions.createListingAction('en', null, form);
    else await actions.updateListingAction('en', 'l1', form);
    const data = (mode === 'create'
      ? createListing.mock.calls[0][1]
      : updateListing.mock.calls[0][2]) as { m2: number };
    expect(formatAreaUnit(data.m2, 'sqft', 'en')).toBe('1,650 ft²');
  });

  it('saves an edited title and leaves it alone when the form has none', async () => {
    const { updateListingAction } = await import('./_actions');
    const form = createForm('AR');
    form.set('title', '  Sunny flat  ');
    await updateListingAction('en', 'l1', form);
    expect(updateListing.mock.calls[0][2]).toMatchObject({ title: 'Sunny flat' });

    form.delete('title');
    await updateListingAction('en', 'l1', form);
    expect(updateListing.mock.calls[1][2].title).toBeUndefined();
  });

  it('re-ranks leads only when an edit changes what the score reads', async () => {
    const { updateListingAction } = await import('./_actions');
    const form = createForm('AR');
    form.set('currency', 'USD');
    form.set('beds', '3');
    const saved = {
      id: 'l1',
      status: 'draft',
      isSample: false,
      priceCents: null,
      currency: 'USD',
      beds: 3,
      baths: null,
      neighborhood: null,
      addressPublicPart: null,
      addressFull: '123 Main St',
    };
    getListingPrivateMock.mockResolvedValue(saved);
    await updateListingAction('en', 'l1', form);
    expect(refreshListingMatchesMock).not.toHaveBeenCalled();

    form.set('beds', '2');
    await updateListingAction('en', 'l1', form);
    expect(refreshListingMatchesMock).toHaveBeenCalledWith('u1', 'l1');
  });

  it('rejects a foreign-namespace photoKey but keeps an own-namespace key (IDOR T3)', async () => {
    // The mocked ensureUser resolves to { id: 'u1' }. createListing is stubbed
    // to return { id: MOCK_LISTING_ID }. The durable attachment service is
    // mocked so we can assert exactly which tenant-owned keys reach it.
    const { createListingAction } = await import('./_actions');
    const form = new FormData();
    form.set('title', 'Test');
    form.set('addressFull', '123 Main St');
    form.set('market', 'US');
    form.append('photoKeys', 'uploads/u1/own.jpg');
    form.append('photoIntentTokens', '11111111-1111-4111-8111-111111111111');
    form.append('photoKeys', 'uploads/victim/secret.jpg');
    form.append('photoIntentTokens', '22222222-2222-4222-8222-222222222222');

    await createListingAction('en', null, form);

    expect(attachCreatedListingPhotosMock).toHaveBeenCalledWith(
      expect.objectContaining({
        uploaded: [expect.objectContaining({ r2Key: 'uploads/u1/own.jpg' })],
      }),
    );
  });

  it('hands uploaded photos and their one-time intents to the durable attachment service', async () => {
    const { createListingAction } = await import('./_actions');
    const form = createForm('US');
    form.append('photoKeys', 'uploads/u1/own.jpg');
    form.append('photoIntentTokens', '11111111-1111-4111-8111-111111111111');

    await createListingAction('en', null, form);

    expect(attachCreatedListingPhotosMock).toHaveBeenCalledWith({
      userId: 'u1',
      listingId: MOCK_LISTING_ID,
      imported: [],
      uploaded: [{
        r2Key: 'uploads/u1/own.jpg',
        intentToken: '11111111-1111-4111-8111-111111111111',
        observedContentType: 'image/jpeg',
        observedBytes: 1024,
      }],
    });
  });

  it('scope-checks a stale listing import before consuming its downloaded photos', async () => {
    const importId = '00000000-0000-4000-8000-000000000099';
    loadImportForUserMock.mockResolvedValueOnce(null);
    const { createListingAction } = await import('./_actions');

    await createListingAction('en', importId, createForm('US'));

    expect(loadImportForUserMock).toHaveBeenCalledWith(importId, 'u1', null);
  });

  it('uses the newly-created listing immutable org scope when consuming an import', async () => {
    const importId = '00000000-0000-4000-8000-000000000098';
    const orgId = '00000000-0000-4000-8000-000000000088';
    createListing.mockResolvedValueOnce({
      id: MOCK_LISTING_ID,
      orgId,
      status: 'active',
    });
    loadImportForUserMock.mockResolvedValueOnce(null);
    const { createListingAction } = await import('./_actions');

    await createListingAction('en', importId, createForm('US'));

    expect(loadImportForUserMock).toHaveBeenCalledWith(importId, 'u1', orgId);
  });

  it('redirects without creating when an uploaded photoKey exceeds the server-side object cap', async () => {
    checkUploadedObjectSizeMock.mockResolvedValueOnce({
      ok: false,
      error: 'file_too_large',
      status: 413,
      maxBytes: 100,
      gotBytes: 101,
    });
    const { redirect } = await import('next/navigation');
    vi.mocked(redirect).mockClear();

    const { createListingAction } = await import('./_actions');
    const form = createForm('US');
    form.append('photoKeys', 'uploads/u1/huge.jpg');
    form.append('photoIntentTokens', '11111111-1111-4111-8111-111111111111');

    const refused = await createListingAction('en', null, form);

    expect(createListing).not.toHaveBeenCalled();
    expect(refused).toEqual({ error: 'file_too_large' });
  });

  it('converts ft²→m² on UPDATE for a sqft market too', async () => {
    const { updateListingAction } = await import('./_actions');
    await updateListingAction('en', 'l1', createForm('US'));
    expect(updateListing).toHaveBeenCalledTimes(1);
    const data = updateListing.mock.calls[0][2] as {
      m2: number;
      m2Covered: number;
    };
    expect(data.m2).toBe(74.32);
    expect(data.m2Covered).toBe(65.03);
  });

  it('refuses crafted updates to a sample listing', async () => {
    getListingPrivateMock.mockResolvedValueOnce({
      id: 'sample-1',
      status: 'active',
      priceCents: 100_00,
      isSample: true,
    });
    const { redirect } = await import('next/navigation');
    vi.mocked(redirect).mockClear();

    const { updateListingAction } = await import('./_actions');
    await updateListingAction('en', 'sample-1', createForm('US'));

    expect(updateListing).not.toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledWith(
      '/en/app/listings/sample-1?error=sample_read_only',
    );
  });

  it('bounces a read-only viewer to viewer_read_only', async () => {
    // The guard redirects to the viewer bounce, then falls through to rethrow
    // the ViewerReadOnlyError. In production redirect() throws NEXT_REDIRECT and
    // halts first; here redirect is a no-op so the rethrow surfaces — either way
    // updateListingService is never reached. Assert both the bounce target (the
    // load-bearing behavior) and that no update ran.
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
    const { redirect } = await import('next/navigation');
    vi.mocked(redirect).mockClear();

    const { updateListingAction } = await import('./_actions');
    await expect(
      updateListingAction('en', 'l1', createForm('US')),
    ).rejects.toThrow('viewer role is read-only');

    expect(redirect).toHaveBeenCalledWith(
      '/en/app/listings/l1?error=viewer_read_only',
    );
    expect(updateListing).not.toHaveBeenCalled();
  });

  it('settles the active slot after create and bounces the demoted listing to the cap error', async () => {
    settleActiveListingSlotMock.mockResolvedValueOnce({
      demoted: true,
      cap: 25,
      used: 25,
    });
    const { redirect } = await import('next/navigation');
    vi.mocked(redirect).mockClear();

    const { createListingAction } = await import('./_actions');
    await createListingAction('en', null, createForm('US'));

    expect(redirect).toHaveBeenLastCalledWith(
      `/en/app/listings/${MOCK_LISTING_ID}?error=listing_limit_exceeded`,
    );
  });

  it('checks the OSS listing cap decision with active count and target status', async () => {
    const { createListingAction } = await import('./_actions');
    const form = createForm('US');
    form.set('status', 'active');
    await createListingAction('en', null, form);

    expect(listingCapDecisionMock).toHaveBeenCalledWith(0, 'active');
    expect(settleActiveListingSlotMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u1',
        listingId: MOCK_LISTING_ID,
        fallbackStatus: 'draft',
      }),
    );
  });

  it('does not settle a create that never occupies a slot (draft)', async () => {
    const { createListingAction } = await import('./_actions');
    createListing.mockResolvedValueOnce({
      id: MOCK_LISTING_ID,
      orgId: null,
      status: 'draft',
    });
    const form = createForm('US');
    form.set('status', 'draft');

    await createListingAction('en', null, form);

    expect(settleActiveListingSlotMock).not.toHaveBeenCalled();
  });

  it('settles a draft→active flip against the cap and reverts it to draft', async () => {
    getListingPrivateMock.mockResolvedValueOnce({
      id: 'l1',
      status: 'draft',
      priceCents: null,
      isSample: false,
    });
    settleActiveListingSlotMock.mockResolvedValueOnce({
      demoted: true,
      cap: 25,
      used: 25,
    });
    const { redirect } = await import('next/navigation');
    vi.mocked(redirect).mockClear();

    const { updateListingAction } = await import('./_actions');
    const form = createForm('US');
    form.set('status', 'active');
    await updateListingAction('en', 'l1', form);

    expect(settleActiveListingSlotMock).toHaveBeenCalledWith({
      userId: 'u1',
      listingId: 'l1',
      fallbackStatus: 'draft',
    });
    expect(redirect).toHaveBeenLastCalledWith(
      '/en/app/listings/l1?tab=details&error=listing_limit_exceeded',
    );
  });

  it('reverts a sold→held flip to sold, never to draft', async () => {
    getListingPrivateMock.mockResolvedValueOnce({
      id: 'l1',
      status: 'sold',
      priceCents: null,
      isSample: false,
    });
    const { updateListingAction } = await import('./_actions');
    const form = createForm('US');
    form.set('status', 'held');
    await updateListingAction('en', 'l1', form);

    expect(settleActiveListingSlotMock).toHaveBeenCalledWith(
      expect.objectContaining({ fallbackStatus: 'sold' }),
    );
  });

  it('never settles an edit to an ALREADY-active listing (over-cap workspaces stay editable)', async () => {
    getListingPrivateMock.mockResolvedValueOnce({
      id: 'l1',
      status: 'active',
      priceCents: null,
      isSample: false,
    });
    const { updateListingAction } = await import('./_actions');
    const form = createForm('US');
    form.set('status', 'active');
    await updateListingAction('en', 'l1', form);

    expect(settleActiveListingSlotMock).not.toHaveBeenCalled();
  });

  it('never settles a flip INTO a terminal status', async () => {
    getListingPrivateMock.mockResolvedValueOnce({
      id: 'l1',
      status: 'draft',
      priceCents: null,
      isSample: false,
    });
    const { updateListingAction } = await import('./_actions');
    const form = createForm('US');
    form.set('status', 'sold');
    await updateListingAction('en', 'l1', form);

    expect(settleActiveListingSlotMock).not.toHaveBeenCalled();
  });

  it.each([
    ['active', 'sold', 1],
    ['pending', 'sold', 1],
    ['pending', 'rented', 1],
    ['active', 'pending', 0],
    ['sold', 'sold', 0],
  ])('from %s to %s: calls off the visits %i time(s)', async (from, to, times) => {
    const { cancelListingViewingsAndNotify } = await import('@/lib/cancel-listing-viewings');
    vi.mocked(cancelListingViewingsAndNotify).mockClear();
    getListingPrivateMock.mockResolvedValueOnce({ id: 'l1', status: from });
    const { updateListingAction } = await import('./_actions');
    const form = createForm('US');
    form.set('status', to);
    await updateListingAction('en', 'l1', form);
    expect(cancelListingViewingsAndNotify).toHaveBeenCalledTimes(times);
  });

  it('publishes after the photos are attached when intent=publish and status=active', async () => {
    const { createListingAction } = await import('./_actions');
    const form = createForm('AR');
    form.set('status', 'active');
    form.set('intent', 'publish');
    form.append('photoKeys', 'uploads/u1/own.jpg');
    form.append('photoIntentTokens', '11111111-1111-4111-8111-111111111111');
    await createListingAction('es-AR', null, form);
    expect(publishListingMock).toHaveBeenCalledWith(MOCK_LISTING_ID);
    expect(attachCreatedListingPhotosMock.mock.invocationCallOrder[0]).toBeLessThan(
      publishListingMock.mock.invocationCallOrder[0]!,
    );
    expect(refreshListingMatchesMock).toHaveBeenCalledWith('u1', MOCK_LISTING_ID, {
      alert: true,
    });
  });

  it('saves a draft when intent=draft, whatever the status came as', async () => {
    const { createListingAction } = await import('./_actions');
    const form = createForm('AR');
    form.set('status', 'active');
    form.set('intent', 'draft');
    await createListingAction('es-AR', null, form);
    expect(createListing).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ status: 'draft', isPublished: false }),
    );
    expect(publishListingMock).not.toHaveBeenCalled();
  });

  it('does not set isPublished=true when intent=publish but status=draft', async () => {
    const { createListingAction } = await import('./_actions');
    createListing.mockResolvedValueOnce({ id: MOCK_LISTING_ID, orgId: null, status: 'draft' });
    const form = createForm('AR');
    form.set('status', 'draft');
    form.set('intent', 'publish');
    await createListingAction('es-AR', null, form);
    expect(createListing).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ status: 'draft', isPublished: false }),
    );
    expect(publishListingMock).not.toHaveBeenCalled();
  });

  it('tells the form what is wrong instead of leaving the page', async () => {
    const { redirect } = await import('next/navigation');
    vi.mocked(redirect).mockClear();
    const { createListingAction } = await import('./_actions');
    const tooLong = createForm('AR');
    tooLong.set('descriptionLong', 'x'.repeat(8001));
    expect(await createListingAction('en', 'imp-1', tooLong)).toMatchObject({
      errorField: 'descriptionLong',
    });
    const noIntent = createForm('AR');
    noIntent.append('photoKeys', 'uploads/u1/a.jpg');
    expect(await createListingAction('en', 'imp-1', noIntent)).toEqual({
      error: 'upload_intent_required',
    });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('refreshes the public storefront when a listing is created published', async () => {
    const { revalidatePath } = await import('next/cache');
    vi.mocked(revalidatePath).mockClear();
    createListing.mockResolvedValueOnce({
      id: MOCK_LISTING_ID,
      orgId: null,
      status: 'active',
      isPublished: true,
      slug: 'flat',
      publicSlug: 'flat-abc',
    });
    const { createListingAction } = await import('./_actions');
    const form = createForm('AR');
    form.set('status', 'active');
    form.set('intent', 'publish');
    await createListingAction('en', null, form);
    const paths = vi.mocked(revalidatePath).mock.calls.map(([path]) => path);
    expect(paths).toEqual(
      expect.arrayContaining(['/en/u/agent', '/es-AR/u/agent', '/pt-BR/p/flat-abc']),
    );
  });
});
