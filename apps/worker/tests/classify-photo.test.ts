import { beforeEach, describe, expect, it, vi } from 'vitest';

const selectedRows: Array<Record<string, unknown>> = [];
const setCalls: Array<Record<string, unknown>> = [];
const updateReturnRows: unknown[][] = [];
const publicDownload = vi.fn(async () => 'https://cdn.example/photo.jpg');
const classifyPhoto = vi.fn(async () => 'kitchen');
const MockPhotoClassificationError = vi.hoisted(
  () =>
    class MockPhotoClassificationError extends Error {
      constructor(
        readonly code:
          | 'missing_openrouter_key'
          | 'openrouter_http_error'
          | 'openrouter_invalid_response'
          | 'openrouter_request_failed',
        message: string,
      ) {
        super(message);
        this.name = 'PhotoClassificationError';
      }
    },
);

vi.mock('@reeltor/db', () => {
  const where = vi.fn(() => ({
    returning: vi.fn(
      async () =>
        updateReturnRows.shift() ?? [{ id: 'photo-1', tag: 'kitchen' }],
    ),
    then: (resolve: (value: unknown) => unknown) => resolve(undefined),
  }));
  const set = vi.fn((value: Record<string, unknown>) => {
    setCalls.push(value);
    return { where };
  });
  const chain: Record<string, unknown> = {};
  for (const method of ['from', 'innerJoin', 'leftJoin', 'where', 'limit']) {
    chain[method] = vi.fn(() => chain);
  }
  chain.then = (resolve: (value: unknown) => unknown) =>
    resolve(selectedRows.splice(0));
  return {
    db: {
      select: vi.fn(() => chain),
      update: vi.fn(() => ({ set })),
    },
    listingPhotos: {
      id: 'photo.id',
      listingId: 'photo.listingId',
      r2Key: 'photo.r2Key',
      roomTag: 'photo.roomTag',
      classificationStatus: 'photo.classificationStatus',
      classificationGeneration: 'photo.classificationGeneration',
      classificationClaimToken: 'photo.classificationClaimToken',
      classificationClaimProtocolVersion:
        'photo.classificationClaimProtocolVersion',
      classificationClaimExpiresAt: 'photo.classificationClaimExpiresAt',
      classificationProviderState: 'photo.classificationProviderState',
      classificationProviderAttemptToken:
        'photo.classificationProviderAttemptToken',
      classificationProviderStartedAt:
        'photo.classificationProviderStartedAt',
      classificationProviderResult: 'photo.classificationProviderResult',
      classificationProviderReconciliationOutcome:
        'photo.classificationProviderReconciliationOutcome',
      classificationProviderReconciliationReason:
        'photo.classificationProviderReconciliationReason',
      classificationProviderReconciledAttemptReference:
        'photo.classificationProviderReconciledAttemptReference',
      classificationProviderReconciledAt:
        'photo.classificationProviderReconciledAt',
    },
    listings: {
      id: 'listing.id',
      userId: 'listing.userId',
      orgId: 'listing.orgId',
    },
    organizations: {
      id: 'organization.id',
      ownerUserId: 'organization.ownerUserId',
    },
  };
});

vi.mock('drizzle-orm', () => ({
  and: vi.fn((...values: unknown[]) => ({ and: values })),
  eq: vi.fn((left: unknown, right: unknown) => ({ eq: [left, right] })),
  gt: vi.fn((left: unknown, right: unknown) => ({ gt: [left, right] })),
  exists: vi.fn((value: unknown) => ({ exists: value })),
  inArray: vi.fn((left: unknown, right: unknown) => ({
    inArray: [left, right],
  })),
  isNull: vi.fn((value: unknown) => ({ isNull: value })),
  lte: vi.fn((left: unknown, right: unknown) => ({ lte: [left, right] })),
  or: vi.fn((...values: unknown[]) => ({ or: values })),
  sql: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({
    sql: [Array.from(strings), values],
  })),
}));

vi.mock('@reeltor/storage-notify/r2', () => ({
  publicDownload: (...args: unknown[]) => publicDownload(...(args as [])),
}));

vi.mock('@reeltor/media/classify-photo', () => ({
  classifyPhoto: (...args: unknown[]) => classifyPhoto(...(args as [])),
  PhotoClassificationError: MockPhotoClassificationError,
  ROOM_TAGS: [
    'general', 'kitchen', 'bathroom', 'bedroom', 'living', 'dining',
    'balcony', 'hallway', 'exterior', 'pool', 'garage', 'laundry',
    'closet', 'office',
  ],
}));

import { processClassifyPhoto } from '../src/classify-photo.js';

const TEAM_JOB = {
  photoId: 'photo-1',
  userId: 'user-old',
  orgId: 'org-1',
  listingId: 'listing-1',
  classificationGeneration: 1,
};

beforeEach(() => {
  selectedRows.length = 0;
  setCalls.length = 0;
  updateReturnRows.length = 0;
  vi.clearAllMocks();
});

describe('processClassifyPhoto durable scope', () => {
  it('returns the persisted room tag when an already-classified job is replayed', async () => {
    selectedRows.push({
      id: 'photo-1',
      listingId: 'listing-1',
      r2Key: 'uploads/user-new/photo.jpg',
      roomTag: 'bedroom',
      classificationStatus: 'classified',
      classificationGeneration: 1,
      classificationClaimToken: null,
      classificationProviderState: 'succeeded',
      userId: 'user-new',
      orgId: 'org-1',
    });

    await expect(processClassifyPhoto(TEAM_JOB)).resolves.toEqual({
      ok: true,
      tag: 'bedroom',
    });

    expect(publicDownload).not.toHaveBeenCalled();
    expect(classifyPhoto).not.toHaveBeenCalled();
  });

  it.each([null, 'attic'])(
    'does not report a classified replay with invalid persisted tag %s as success',
    async (roomTag) => {
      selectedRows.push({
        id: 'photo-1',
        listingId: 'listing-1',
        r2Key: 'uploads/user-new/photo.jpg',
        roomTag,
        classificationStatus: 'classified',
        classificationGeneration: 1,
        classificationClaimToken: null,
        classificationProviderState: 'not_started',
        userId: 'user-new',
        orgId: 'org-1',
      });

      await expect(processClassifyPhoto(TEAM_JOB)).resolves.toEqual({
        ok: false,
        error: 'classification_invalid_response',
        skipped: true,
      });

      expect(publicDownload).not.toHaveBeenCalled();
      expect(classifyPhoto).not.toHaveBeenCalled();
    },
  );

  it('executes a Team job after its listing is reassigned to another member', async () => {
    selectedRows.push({
      id: 'photo-1',
      listingId: 'listing-1',
      r2Key: 'uploads/user-new/photo.jpg',
      classificationStatus: 'pending',
      classificationGeneration: 1,
      classificationClaimToken: null,
      classificationProviderState: 'not_started',
      userId: 'user-new',
      orgId: 'org-1',
    });

    await expect(processClassifyPhoto(TEAM_JOB)).resolves.toEqual({
      ok: true,
      tag: 'kitchen',
    });

    expect(publicDownload).not.toHaveBeenCalled();
    expect(classifyPhoto).toHaveBeenCalledWith({
      r2Key: 'uploads/user-new/photo.jpg',
    });
    expect(setCalls[0]).toMatchObject({
      classificationClaimToken: expect.any(String),
      classificationClaimProtocolVersion: 2,
    });
    expect(setCalls.at(-1)).toMatchObject({
      classificationStatus: 'classified',
      classificationClaimProtocolVersion: null,
      classificationProviderState: 'succeeded',
    });
  });

  it('rejects a photo whose parent listing does not match the queued identity', async () => {
    selectedRows.push({
      id: 'photo-1',
      listingId: 'listing-other',
      r2Key: 'uploads/user-new/photo.jpg',
      classificationStatus: 'pending',
      classificationGeneration: 1,
      classificationClaimToken: null,
      classificationProviderState: 'not_started',
      userId: 'user-new',
      orgId: 'org-1',
    });

    await expect(processClassifyPhoto(TEAM_JOB)).resolves.toEqual({
      ok: false,
      error: 'photo_not_found',
      skipped: true,
    });

    expect(publicDownload).not.toHaveBeenCalled();
    expect(classifyPhoto).not.toHaveBeenCalled();
    expect(setCalls).toHaveLength(0);
  });

  it('does not report success when the final fenced write no longer owns the root', async () => {
    selectedRows.push({
      id: 'photo-1',
      listingId: 'listing-1',
      r2Key: 'uploads/user-new/photo.jpg',
      classificationStatus: 'pending',
      classificationGeneration: 1,
      classificationClaimToken: null,
      classificationProviderState: 'not_started',
      userId: 'user-new',
      orgId: 'org-1',
    });
    updateReturnRows.push(
      [{ id: 'photo-1' }],
      [{ id: 'photo-1' }],
      [{ id: 'photo-1' }],
      [{ id: 'photo-1' }],
      [],
    );

    await expect(processClassifyPhoto(TEAM_JOB)).resolves.toEqual({
      ok: false,
      error: 'photo_scope_changed',
      skipped: true,
    });
    expect(setCalls).toHaveLength(5);
  });

  it('does not reach the paid provider for a stale generation', async () => {
    selectedRows.push({
      id: 'photo-1',
      listingId: 'listing-1',
      r2Key: 'uploads/user-new/photo.jpg',
      classificationStatus: 'pending',
      classificationGeneration: 2,
      classificationClaimToken: null,
      classificationProviderState: 'not_started',
      userId: 'user-new',
      orgId: 'org-1',
    });

    await expect(processClassifyPhoto(TEAM_JOB)).resolves.toMatchObject({
      ok: false,
      skipped: true,
    });

    expect(publicDownload).not.toHaveBeenCalled();
    expect(classifyPhoto).not.toHaveBeenCalled();
  });

  it('settles once, without retrying, when no vision model is configured', async () => {
    selectedRows.push({
      id: 'photo-1',
      listingId: 'listing-1',
      r2Key: 'uploads/user-new/photo.jpg',
      classificationStatus: 'pending',
      classificationGeneration: 1,
      classificationClaimToken: null,
      classificationProviderState: 'not_started',
      userId: 'user-new',
      orgId: 'org-1',
    });
    classifyPhoto.mockImplementationOnce(async () => {
      selectedRows.push({ state: 'in_flight' });
      throw new MockPhotoClassificationError(
        'missing_openrouter_key',
        'provider request cannot begin without local configuration',
      );
    });

    await expect(processClassifyPhoto(TEAM_JOB)).resolves.toEqual({
      ok: false,
      error: 'classification_configuration_unavailable',
      skipped: true,
    });

    expect(setCalls.at(-1)).toMatchObject({
      classificationStatus: 'failed',
      classificationError: 'classification_configuration_unavailable',
      classificationClaimToken: null,
      classificationClaimProtocolVersion: null,
      classificationClaimExpiresAt: null,
    });
    expect(setCalls).toContainEqual(
      expect.objectContaining({
        classificationProviderState: 'not_started',
        classificationProviderAttemptToken: null,
        classificationProviderStartedAt: null,
        classificationProviderResult: null,
      }),
    );
  });

  it('does not pay while another worker holds an unexpired generation claim', async () => {
    selectedRows.push({
      id: 'photo-1',
      listingId: 'listing-1',
      r2Key: 'uploads/user-new/photo.jpg',
      classificationStatus: 'pending',
      classificationGeneration: 1,
      classificationClaimToken: 'live-claim',
      classificationClaimExpiresAt: new Date('2099-01-01T00:00:00Z'),
      classificationProviderState: 'not_started',
      userId: 'user-new',
      orgId: 'org-1',
    });
    updateReturnRows.push([]);

    await expect(processClassifyPhoto(TEAM_JOB)).resolves.toEqual({
      ok: false,
      error: 'classification_claim_active',
    });
    expect(publicDownload).not.toHaveBeenCalled();
    expect(classifyPhoto).not.toHaveBeenCalled();
  });
});
