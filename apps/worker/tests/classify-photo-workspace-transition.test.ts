import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

const publicDownload = vi.fn(async () => 'https://cdn.example/photo.jpg');
const classifyPhoto = vi.fn(async () => 'kitchen');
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
}

vi.mock('@reeltor/storage-notify/r2', () => ({
  publicDownload: (...args: unknown[]) => publicDownload(...(args as [])),
}));

vi.mock('@reeltor/media/classify-photo', () => ({
  classifyPhoto: (...args: unknown[]) => classifyPhoto(...(args as [])),
  PhotoClassificationError: MockPhotoClassificationError,
}));

type DbModule = typeof import('@reeltor/db');
type ClassifyModule = typeof import('../src/classify-photo.js');

let dbm: DbModule;
let processClassifyPhoto: ClassifyModule['processClassifyPhoto'];
let settleClassifyPhotoTerminalFailure: ClassifyModule['settleClassifyPhotoTerminalFailure'];
const createdUserIds: string[] = [];
const createdOutboxDedupeKeys: string[] = [];

function unique(label: string): string {
  return `${label}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

beforeAll(async () => {
  const globals = globalThis as {
    __reeltorDb__?: unknown;
    __reeltorPgClient__?: { end?: () => Promise<void> };
  };
  await globals.__reeltorPgClient__?.end?.().catch(() => {});
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  vi.resetModules();
  dbm = await import('@reeltor/db');
  ({ processClassifyPhoto, settleClassifyPhotoTerminalFailure } =
    await import('../src/classify-photo.js'));
});

afterEach(async () => {
  const dedupeKeys = createdOutboxDedupeKeys.splice(0);
  if (dedupeKeys.length > 0) {
    await dbm.db
      .delete(dbm.jobOutbox)
      .where(inArray(dbm.jobOutbox.dedupeKey, dedupeKeys));
  }
  for (const userId of createdUserIds.splice(0)) {
    const ownedListings = await dbm.db
      .select({ id: dbm.listings.id })
      .from(dbm.listings)
      .where(eq(dbm.listings.userId, userId));
    for (const listing of ownedListings) {
      await dbm.db
        .delete(dbm.listingPhotos)
        .where(eq(dbm.listingPhotos.listingId, listing.id));
    }
    await dbm.db.delete(dbm.listings).where(eq(dbm.listings.userId, userId));
    await dbm.db
      .update(dbm.users)
      .set({ activeOrgId: null })
      .where(eq(dbm.users.id, userId));
    const ownedOrgs = await dbm.db
      .select({ id: dbm.organizations.id })
      .from(dbm.organizations)
      .where(eq(dbm.organizations.ownerUserId, userId));
    for (const org of ownedOrgs) {
      await dbm.db
        .delete(dbm.orgMembers)
        .where(eq(dbm.orgMembers.orgId, org.id));
      await dbm.db
        .delete(dbm.organizations)
        .where(eq(dbm.organizations.id, org.id));
    }
    await dbm.db.delete(dbm.users).where(eq(dbm.users.id, userId));
  }
  vi.clearAllMocks();
});

describe('classify-photo Personal to Team reconciliation', () => {
  it('consumes a Personal payload claimed before Team creation after the root migrates', async () => {
    const [user] = await dbm.db
      .insert(dbm.users)
      .values({ email: `${unique('classify-transition')}@test.local` })
      .returning();
    if (!user) throw new Error('failed to seed transition user');
    createdUserIds.push(user.id);

    const [listing] = await dbm.db
      .insert(dbm.listings)
      .values({
        userId: user.id,
        slug: unique('classify-transition'),
        addressFull: '123 Transition Avenue',
      })
      .returning();
    if (!listing) throw new Error('failed to seed transition listing');
    const [photo] = await dbm.db
      .insert(dbm.listingPhotos)
      .values({
        listingId: listing.id,
        r2Key: `uploads/${user.id}/transition.jpg`,
      })
      .returning();
    if (!photo) throw new Error('failed to seed transition photo');

    const dedupeKey = `classify-photo_${photo.id}`;
    createdOutboxDedupeKeys.push(dedupeKey);
    await dbm.db.transaction(async (tx) => {
      await dbm.insertOutbox(tx, {
        topic: 'classify-photo',
        dedupeKey,
        payload: {
          photoId: photo.id,
          userId: user.id,
          orgId: null,
          listingId: listing.id,
          classificationGeneration: 1,
        },
      });
    });
    const claimToken = randomUUID();
    const [claimed] = await dbm.db
      .update(dbm.jobOutbox)
      .set({
        status: 'publishing',
        claimToken,
        claimedBy: unique('transition-worker'),
        attempts: 1,
      })
      .where(eq(dbm.jobOutbox.dedupeKey, dedupeKey))
      .returning();
    if (!claimed?.claimToken) throw new Error('failed to claim outbox row');
    const stalePayload = structuredClone(claimed.payload) as {
      photoId: string;
      userId: string;
      orgId: null;
      listingId: string;
      classificationGeneration: number;
    };

    const created = await dbm.createOrganization({
      ownerUserId: user.id,
      name: unique('Classify Transition Team'),
    });
    await dbm.markOutboxPublished(claimed.id, claimed.claimToken, new Date());

    expect(stalePayload).toMatchObject({
      photoId: photo.id,
      userId: user.id,
      orgId: null,
      listingId: listing.id,
      classificationGeneration: 1,
    });
    const [authoritative] = await dbm.db
      .select({
        userId: dbm.listings.userId,
        orgId: dbm.listings.orgId,
        teamOwnerUserId: dbm.organizations.ownerUserId,
      })
      .from(dbm.listings)
      .leftJoin(dbm.organizations, eq(dbm.organizations.id, dbm.listings.orgId))
      .where(eq(dbm.listings.id, listing.id));
    expect(authoritative).toMatchObject({
      userId: user.id,
      orgId: created.org.id,
      teamOwnerUserId: user.id,
    });

    await expect(processClassifyPhoto(stalePayload)).resolves.toEqual({
      ok: true,
      tag: 'kitchen',
    });
    const [persisted] = await dbm.db
      .select({
        orgId: dbm.listings.orgId,
        status: dbm.listingPhotos.classificationStatus,
        roomTag: dbm.listingPhotos.roomTag,
      })
      .from(dbm.listingPhotos)
      .innerJoin(dbm.listings, eq(dbm.listingPhotos.listingId, dbm.listings.id))
      .where(eq(dbm.listingPhotos.id, photo.id));
    expect(persisted).toMatchObject({
      orgId: created.org.id,
      status: 'classified',
      roomTag: 'kitchen',
    });
  });

  it('persists classification when Team creation commits during the provider call', async () => {
    const [user] = await dbm.db
      .insert(dbm.users)
      .values({ email: `${unique('classify-provider-transition')}@test.local` })
      .returning();
    if (!user) throw new Error('failed to seed provider transition user');
    createdUserIds.push(user.id);
    const [listing] = await dbm.db
      .insert(dbm.listings)
      .values({
        userId: user.id,
        slug: unique('classify-provider-transition'),
        addressFull: '456 Provider Boundary Road',
      })
      .returning();
    if (!listing) throw new Error('failed to seed provider listing');
    const [photo] = await dbm.db
      .insert(dbm.listingPhotos)
      .values({
        listingId: listing.id,
        r2Key: `uploads/${user.id}/provider-transition.jpg`,
      })
      .returning();
    if (!photo) throw new Error('failed to seed provider photo');

    let transitionedOrgId: string | null = null;
    classifyPhoto.mockImplementationOnce(async () => {
      const created = await dbm.createOrganization({
        ownerUserId: user.id,
        name: unique('Provider Boundary Team'),
      });
      transitionedOrgId = created.org.id;
      return 'kitchen';
    });

    await expect(
      processClassifyPhoto({
        photoId: photo.id,
        userId: user.id,
        orgId: null,
        listingId: listing.id,
        classificationGeneration: 1,
      }),
    ).resolves.toEqual({ ok: true, tag: 'kitchen' });

    const [persisted] = await dbm.db
      .select({
        orgId: dbm.listings.orgId,
        status: dbm.listingPhotos.classificationStatus,
        roomTag: dbm.listingPhotos.roomTag,
      })
      .from(dbm.listingPhotos)
      .innerJoin(dbm.listings, eq(dbm.listingPhotos.listingId, dbm.listings.id))
      .where(eq(dbm.listingPhotos.id, photo.id));
    expect(persisted).toMatchObject({
      orgId: transitionedOrgId,
      status: 'classified',
      roomTag: 'kitchen',
    });
  });

  it('fences a backed-off generation from a manual retry generation and ignores stale settlement', async () => {
    const [user] = await dbm.db
      .insert(dbm.users)
      .values({ email: `${unique('classify-generation')}@test.local` })
      .returning();
    if (!user) throw new Error('failed to seed generation user');
    createdUserIds.push(user.id);
    const [listing] = await dbm.db
      .insert(dbm.listings)
      .values({
        userId: user.id,
        slug: unique('classify-generation'),
        addressFull: '789 Generation Fence Lane',
      })
      .returning();
    if (!listing) throw new Error('failed to seed generation listing');
    const [photo] = await dbm.db
      .insert(dbm.listingPhotos)
      .values({ listingId: listing.id, r2Key: `uploads/${user.id}/g.jpg` })
      .returning();
    if (!photo) throw new Error('failed to seed generation photo');

    const generationOne = {
      photoId: photo.id,
      userId: user.id,
      orgId: null,
      listingId: listing.id,
      classificationGeneration: 1,
    };
    classifyPhoto.mockRejectedValueOnce(
      new MockPhotoClassificationError(
        'missing_openrouter_key',
        'provider request cannot begin without local configuration',
      ),
    );
    await expect(processClassifyPhoto(generationOne)).rejects.toThrow(
      'classification_configuration_unavailable',
    );
    const [afterBackoff] = await dbm.db
      .select({
        status: dbm.listingPhotos.classificationStatus,
        generation: dbm.listingPhotos.classificationGeneration,
      })
      .from(dbm.listingPhotos)
      .where(eq(dbm.listingPhotos.id, photo.id));
    expect(afterBackoff).toEqual({ status: 'pending', generation: 1 });

    let terminalToken = '';
    classifyPhoto.mockRejectedValueOnce(
      new MockPhotoClassificationError(
        'missing_openrouter_key',
        'provider request cannot begin without local configuration',
      ),
    );
    await expect(
      processClassifyPhoto(generationOne, {
        isFinalAttempt: true,
        onClaim: async (token) => {
          terminalToken = token;
        },
      }),
    ).rejects.toThrow('classification_configuration_unavailable');
    await dbm.db
      .update(dbm.listingPhotos)
      .set({
        classificationStatus: 'pending',
        classificationGeneration: 2,
        classificationError: null,
      })
      .where(eq(dbm.listingPhotos.id, photo.id));

    classifyPhoto.mockClear();
    classifyPhoto.mockResolvedValue('kitchen');
    const generationTwo = { ...generationOne, classificationGeneration: 2 };
    const [staleRun, activeRun] = await Promise.all([
      processClassifyPhoto(generationOne),
      processClassifyPhoto(generationTwo),
    ]);
    expect(staleRun).toMatchObject({ ok: false, skipped: true });
    expect(activeRun).toEqual({ ok: true, tag: 'kitchen' });
    expect(classifyPhoto).toHaveBeenCalledTimes(1);
    await expect(
      settleClassifyPhotoTerminalFailure(
        generationOne,
        terminalToken,
        new Error('late g1 failed event'),
      ),
    ).resolves.toBe(false);

    const [persisted] = await dbm.db
      .select({
        status: dbm.listingPhotos.classificationStatus,
        generation: dbm.listingPhotos.classificationGeneration,
        roomTag: dbm.listingPhotos.roomTag,
      })
      .from(dbm.listingPhotos)
      .where(eq(dbm.listingPhotos.id, photo.id));
    expect(persisted).toEqual({
      status: 'classified',
      generation: 2,
      roomTag: 'kitchen',
    });
  });

  it('blocks duplicate paid work under a live lease and reclaims an expired crash lease', async () => {
    const [user] = await dbm.db
      .insert(dbm.users)
      .values({ email: `${unique('classify-lease')}@test.local` })
      .returning();
    if (!user) throw new Error('failed to seed lease user');
    createdUserIds.push(user.id);
    const [listing] = await dbm.db
      .insert(dbm.listings)
      .values({
        userId: user.id,
        slug: unique('classify-lease'),
        addressFull: '901 Lease Recovery Way',
      })
      .returning();
    if (!listing) throw new Error('failed to seed lease listing');
    const crashToken = randomUUID();
    const [photo] = await dbm.db
      .insert(dbm.listingPhotos)
      .values({
        listingId: listing.id,
        r2Key: `uploads/${user.id}/lease.jpg`,
        classificationClaimToken: crashToken,
        classificationClaimProtocolVersion: 2,
        classificationClaimExpiresAt: new Date('2099-01-01T00:00:00Z'),
      })
      .returning();
    if (!photo) throw new Error('failed to seed lease photo');
    const job = {
      photoId: photo.id,
      userId: user.id,
      orgId: null,
      listingId: listing.id,
      classificationGeneration: 1,
    };

    classifyPhoto.mockClear();
    await expect(processClassifyPhoto(job)).resolves.toEqual({
      ok: false,
      error: 'classification_claim_active',
    });
    expect(classifyPhoto).not.toHaveBeenCalled();

    await dbm.db
      .update(dbm.listingPhotos)
      .set({ classificationClaimExpiresAt: new Date('2000-01-01T00:00:00Z') })
      .where(eq(dbm.listingPhotos.id, photo.id));
    await expect(
      settleClassifyPhotoTerminalFailure(
        job,
        crashToken,
        new Error('crashed worker'),
      ),
    ).resolves.toBe(true);
    const replacementCrashToken = randomUUID();
    await dbm.db
      .update(dbm.listingPhotos)
      .set({
        classificationStatus: 'pending',
        classificationError: null,
        classificationClaimToken: replacementCrashToken,
        classificationClaimProtocolVersion: 2,
        classificationClaimExpiresAt: new Date('2000-01-01T00:00:00Z'),
      })
      .where(eq(dbm.listingPhotos.id, photo.id));
    classifyPhoto.mockResolvedValueOnce('kitchen');
    await expect(processClassifyPhoto(job)).resolves.toEqual({
      ok: true,
      tag: 'kitchen',
    });
    expect(classifyPhoto).toHaveBeenCalledTimes(1);
  });

  it('prevents an expired old worker from settling or clearing a reclaimed token', async () => {
    const [user] = await dbm.db
      .insert(dbm.users)
      .values({ email: `${unique('classify-lost-claim')}@test.local` })
      .returning();
    if (!user) throw new Error('failed to seed lost-claim user');
    createdUserIds.push(user.id);
    const [listing] = await dbm.db
      .insert(dbm.listings)
      .values({
        userId: user.id,
        slug: unique('classify-lost-claim'),
        addressFull: '902 Lost Claim Court',
      })
      .returning();
    if (!listing) throw new Error('failed to seed lost-claim listing');
    const [photo] = await dbm.db
      .insert(dbm.listingPhotos)
      .values({
        listingId: listing.id,
        r2Key: `uploads/${user.id}/lost.jpg`,
      })
      .returning();
    if (!photo) throw new Error('failed to seed lost-claim photo');

    let releaseProvider!: (tag: string) => void;
    const providerGate = new Promise<string>((resolve) => {
      releaseProvider = resolve;
    });
    classifyPhoto.mockImplementationOnce(async () => providerGate);
    const oldRun = processClassifyPhoto({
      photoId: photo.id,
      userId: user.id,
      orgId: null,
      listingId: listing.id,
      classificationGeneration: 1,
    });
    await vi.waitFor(() => expect(classifyPhoto).toHaveBeenCalledTimes(1));

    const replacementToken = randomUUID();
    await dbm.db
      .update(dbm.listingPhotos)
      .set({
        classificationClaimToken: replacementToken,
        classificationClaimProtocolVersion: 2,
        classificationClaimExpiresAt: new Date('2099-01-01T00:00:00Z'),
      })
      .where(eq(dbm.listingPhotos.id, photo.id));
    releaseProvider('kitchen');

    await expect(oldRun).resolves.toMatchObject({
      ok: false,
      skipped: true,
    });
    const [persisted] = await dbm.db
      .select({
        status: dbm.listingPhotos.classificationStatus,
        claimToken: dbm.listingPhotos.classificationClaimToken,
      })
      .from(dbm.listingPhotos)
      .where(eq(dbm.listingPhotos.id, photo.id));
    expect(persisted).toEqual({
      status: 'pending',
      claimToken: replacementToken,
    });
  });

  it('renews a live provider lease so an expiry race cannot start a second paid call', async () => {
    const [user] = await dbm.db
      .insert(dbm.users)
      .values({ email: `${unique('classify-heartbeat')}@test.local` })
      .returning();
    if (!user) throw new Error('failed to seed heartbeat user');
    createdUserIds.push(user.id);
    const [listing] = await dbm.db
      .insert(dbm.listings)
      .values({
        userId: user.id,
        slug: unique('classify-heartbeat'),
        addressFull: '903 Heartbeat Avenue',
      })
      .returning();
    if (!listing) throw new Error('failed to seed heartbeat listing');
    const [photo] = await dbm.db
      .insert(dbm.listingPhotos)
      .values({
        listingId: listing.id,
        r2Key: `uploads/${user.id}/heartbeat.jpg`,
      })
      .returning();
    if (!photo) throw new Error('failed to seed heartbeat photo');
    const job = {
      photoId: photo.id,
      userId: user.id,
      orgId: null,
      listingId: listing.id,
      classificationGeneration: 1,
    };

    let releaseProvider!: (tag: string) => void;
    const providerGate = new Promise<string>((resolve) => {
      releaseProvider = resolve;
    });
    classifyPhoto.mockReset();
    classifyPhoto
      .mockImplementationOnce(async () => providerGate)
      .mockResolvedValue('kitchen');
    const liveRun = processClassifyPhoto(job, { heartbeatEveryMs: 10 });
    await vi.waitFor(() => expect(classifyPhoto).toHaveBeenCalledTimes(1));
    await dbm.db
      .update(dbm.listingPhotos)
      .set({ classificationClaimExpiresAt: new Date('2000-01-01T00:00:00Z') })
      .where(eq(dbm.listingPhotos.id, photo.id));
    await new Promise((resolve) => setTimeout(resolve, 50));

    const contender = await processClassifyPhoto(job);
    releaseProvider('kitchen');
    const liveResult = await liveRun;
    expect(contender).toEqual({
      ok: false,
      error: 'classification_claim_active',
    });
    expect(liveResult).toEqual({ ok: true, tag: 'kitchen' });
    expect(classifyPhoto).toHaveBeenCalledTimes(1);
  });

  it('binds delayed terminal settlement to the exact reclaimed claim token', async () => {
    const [user] = await dbm.db
      .insert(dbm.users)
      .values({ email: `${unique('classify-terminal-token')}@test.local` })
      .returning();
    if (!user) throw new Error('failed to seed terminal-token user');
    createdUserIds.push(user.id);
    const [listing] = await dbm.db
      .insert(dbm.listings)
      .values({
        userId: user.id,
        slug: unique('classify-terminal-token'),
        addressFull: '904 Terminal Token Road',
      })
      .returning();
    if (!listing) throw new Error('failed to seed terminal-token listing');
    const tokenA = randomUUID();
    const tokenB = randomUUID();
    const [photo] = await dbm.db
      .insert(dbm.listingPhotos)
      .values({
        listingId: listing.id,
        r2Key: `uploads/${user.id}/terminal-token.jpg`,
        classificationClaimToken: tokenB,
        classificationClaimProtocolVersion: 2,
        classificationClaimExpiresAt: new Date('2000-01-01T00:00:00Z'),
      })
      .returning();
    if (!photo) throw new Error('failed to seed terminal-token photo');
    const job = {
      photoId: photo.id,
      userId: user.id,
      orgId: null,
      listingId: listing.id,
      classificationGeneration: 1,
    };

    await expect(
      settleClassifyPhotoTerminalFailure(
        job,
        tokenA,
        new Error('delayed token A terminal event'),
      ),
    ).resolves.toBe(false);
    const [afterA] = await dbm.db
      .select({
        status: dbm.listingPhotos.classificationStatus,
        claimToken: dbm.listingPhotos.classificationClaimToken,
      })
      .from(dbm.listingPhotos)
      .where(eq(dbm.listingPhotos.id, photo.id));
    expect(afterA).toEqual({ status: 'pending', claimToken: tokenB });

    await expect(
      settleClassifyPhotoTerminalFailure(
        job,
        tokenB,
        new Error('authoritative token B terminal event'),
      ),
    ).resolves.toBe(true);
  });

  it('settles a final attempt when persisting the BullMQ claim token fails', async () => {
    const [user] = await dbm.db
      .insert(dbm.users)
      .values({ email: `${unique('classify-claim-persist-fail')}@test.local` })
      .returning();
    if (!user) throw new Error('failed to seed claim-persist user');
    createdUserIds.push(user.id);
    const [listing] = await dbm.db
      .insert(dbm.listings)
      .values({
        userId: user.id,
        slug: unique('classify-claim-persist-fail'),
        addressFull: '905 Claim Persistence Drive',
      })
      .returning();
    if (!listing) throw new Error('failed to seed claim-persist listing');
    const [photo] = await dbm.db
      .insert(dbm.listingPhotos)
      .values({
        listingId: listing.id,
        r2Key: `uploads/${user.id}/claim-persist.jpg`,
      })
      .returning();
    if (!photo) throw new Error('failed to seed claim-persist photo');
    const job = {
      photoId: photo.id,
      userId: user.id,
      orgId: null,
      listingId: listing.id,
      classificationGeneration: 1,
    };

    classifyPhoto.mockClear();
    await expect(
      processClassifyPhoto(job, {
        isFinalAttempt: true,
        onClaim: async () => {
          throw new Error('redis updateData unavailable');
        },
      }),
    ).rejects.toThrow('classification_internal_error');
    expect(classifyPhoto).not.toHaveBeenCalled();
    const [persisted] = await dbm.db
      .select({
        status: dbm.listingPhotos.classificationStatus,
        claimToken: dbm.listingPhotos.classificationClaimToken,
        errorCode: dbm.listingPhotos.classificationError,
      })
      .from(dbm.listingPhotos)
      .where(eq(dbm.listingPhotos.id, photo.id));
    expect(persisted).toEqual({
      status: 'failed',
      claimToken: null,
      errorCode: 'classification_internal_error',
    });
  });

  it('revalidates ownership after a hung token persist before paid provider work', async () => {
    const [user] = await dbm.db
      .insert(dbm.users)
      .values({ email: `${unique('classify-hung-persist')}@test.local` })
      .returning();
    if (!user) throw new Error('failed to seed hung-persist user');
    createdUserIds.push(user.id);
    const [listing] = await dbm.db
      .insert(dbm.listings)
      .values({
        userId: user.id,
        slug: unique('classify-hung-persist'),
        addressFull: '906 Hung Persistence Lane',
      })
      .returning();
    if (!listing) throw new Error('failed to seed hung-persist listing');
    const [photo] = await dbm.db
      .insert(dbm.listingPhotos)
      .values({
        listingId: listing.id,
        r2Key: `uploads/${user.id}/hung-persist.jpg`,
      })
      .returning();
    if (!photo) throw new Error('failed to seed hung-persist photo');
    const job = {
      photoId: photo.id,
      userId: user.id,
      orgId: null,
      listingId: listing.id,
      classificationGeneration: 1,
    };

    let releasePersist!: () => void;
    const persistGate = new Promise<void>((resolve) => {
      releasePersist = resolve;
    });
    classifyPhoto.mockClear();
    const staleRun = processClassifyPhoto(job, {
      onClaim: async () => persistGate,
    });
    await vi.waitFor(async () => {
      const [claimed] = await dbm.db
        .select({ token: dbm.listingPhotos.classificationClaimToken })
        .from(dbm.listingPhotos)
        .where(eq(dbm.listingPhotos.id, photo.id));
      expect(claimed?.token).not.toBeNull();
    });

    await dbm.db
      .update(dbm.listingPhotos)
      .set({
        classificationStatus: 'pending',
        classificationGeneration: 2,
        classificationClaimToken: null,
        classificationClaimProtocolVersion: null,
        classificationClaimExpiresAt: null,
      })
      .where(eq(dbm.listingPhotos.id, photo.id));
    releasePersist();

    await expect(staleRun).resolves.toEqual({
      ok: false,
      error: 'classification_claim_replaced',
      skipped: true,
    });
    expect(classifyPhoto).not.toHaveBeenCalled();
  });

  it('recovers a persisted provider result after finalization fails without a second provider call', async () => {
    const [user] = await dbm.db
      .insert(dbm.users)
      .values({ email: `${unique('classify-result-recovery')}@test.local` })
      .returning();
    if (!user) throw new Error('failed to seed result-recovery user');
    createdUserIds.push(user.id);
    const [listing] = await dbm.db
      .insert(dbm.listings)
      .values({
        userId: user.id,
        slug: unique('classify-result-recovery'),
        addressFull: '907 Durable Result Road',
      })
      .returning();
    if (!listing) throw new Error('failed to seed result-recovery listing');
    const [photo] = await dbm.db
      .insert(dbm.listingPhotos)
      .values({
        listingId: listing.id,
        r2Key: `uploads/${user.id}/result-recovery.jpg`,
      })
      .returning();
    if (!photo) throw new Error('failed to seed result-recovery photo');
    const job = {
      photoId: photo.id,
      userId: user.id,
      orgId: null,
      listingId: listing.id,
      classificationGeneration: 1,
    };

    await dbm.db.execute(sql`
      CREATE OR REPLACE FUNCTION test_fail_classification_finalize()
      RETURNS trigger AS $body$
      BEGIN
        RAISE EXCEPTION 'simulated final classification write failure';
      END;
      $body$ LANGUAGE plpgsql
    `);
    await dbm.db.execute(sql`
      CREATE TRIGGER test_fail_classification_finalize
      BEFORE UPDATE OF classification_status ON listing_photos
      FOR EACH ROW
      WHEN (
        OLD.classification_status = 'pending'
        AND NEW.classification_status = 'classified'
      )
      EXECUTE FUNCTION test_fail_classification_finalize()
    `);

    classifyPhoto.mockClear();
    try {
      await expect(processClassifyPhoto(job)).rejects.toThrow();
    } finally {
      await dbm.db.execute(sql`
        DROP TRIGGER IF EXISTS test_fail_classification_finalize
        ON listing_photos
      `);
      await dbm.db.execute(sql`
        DROP FUNCTION IF EXISTS test_fail_classification_finalize()
      `);
    }

    await expect(processClassifyPhoto(job)).resolves.toEqual({
      ok: true,
      tag: 'kitchen',
    });
    expect(classifyPhoto).toHaveBeenCalledTimes(1);
    const [persisted] = await dbm.db
      .select({
        status: dbm.listingPhotos.classificationStatus,
        roomTag: dbm.listingPhotos.roomTag,
      })
      .from(dbm.listingPhotos)
      .where(eq(dbm.listingPhotos.id, photo.id));
    expect(persisted).toEqual({ status: 'classified', roomTag: 'kitchen' });
  });

  it.each([
    ['HTTP 408', 'openrouter_http_error', 'OpenRouter failed with HTTP 408'],
    ['HTTP 429', 'openrouter_http_error', 'OpenRouter failed with HTTP 429'],
    ['HTTP 500', 'openrouter_http_error', 'OpenRouter failed with HTTP 500'],
    ['HTTP 503', 'openrouter_http_error', 'OpenRouter failed with HTTP 503'],
    ['transport timeout', 'openrouter_request_failed', 'request timed out'],
  ] as const)(
    'quarantines a post-egress %s failure and never replays the paid attempt',
    async (_label, code, message) => {
      const [user] = await dbm.db
        .insert(dbm.users)
        .values({ email: `${unique('classify-ambiguous-http')}@test.local` })
        .returning();
      if (!user) throw new Error('failed to seed ambiguous-http user');
      createdUserIds.push(user.id);
      const [listing] = await dbm.db
        .insert(dbm.listings)
        .values({
          userId: user.id,
          slug: unique('classify-ambiguous-http'),
          addressFull: '908 Ambiguous Provider Boundary',
        })
        .returning();
      if (!listing) throw new Error('failed to seed ambiguous-http listing');
      const [photo] = await dbm.db
        .insert(dbm.listingPhotos)
        .values({
          listingId: listing.id,
          r2Key: `uploads/${user.id}/ambiguous-http.jpg`,
        })
        .returning();
      if (!photo) throw new Error('failed to seed ambiguous-http photo');
      const job = {
        photoId: photo.id,
        userId: user.id,
        orgId: null,
        listingId: listing.id,
        classificationGeneration: 1,
      };

      classifyPhoto.mockReset();
      classifyPhoto
        .mockRejectedValueOnce(new MockPhotoClassificationError(code, message))
        .mockResolvedValue('kitchen');

      await expect(processClassifyPhoto(job)).resolves.toEqual({
        ok: false,
        error: 'classification_outcome_unknown',
        skipped: true,
      });
      await expect(processClassifyPhoto(job)).resolves.toEqual({
        ok: false,
        error: 'classification_outcome_unknown',
        skipped: true,
      });
      expect(classifyPhoto).toHaveBeenCalledTimes(1);

      const [persisted] = await dbm.db
        .select({
          status: dbm.listingPhotos.classificationStatus,
          error: dbm.listingPhotos.classificationError,
          claimToken: dbm.listingPhotos.classificationClaimToken,
          providerState: dbm.listingPhotos.classificationProviderState,
          providerAttemptToken:
            dbm.listingPhotos.classificationProviderAttemptToken,
          providerStartedAt:
            dbm.listingPhotos.classificationProviderStartedAt,
        })
        .from(dbm.listingPhotos)
        .where(eq(dbm.listingPhotos.id, photo.id));
      expect(persisted).toMatchObject({
        status: 'failed',
        error: 'classification_outcome_unknown',
        claimToken: null,
        providerState: 'outcome_unknown',
        providerAttemptToken: expect.any(String),
        providerStartedAt: expect.any(Date),
      });
    },
  );

  it('quarantines a crashed provider-started attempt on retry without paying again', async () => {
    const [user] = await dbm.db
      .insert(dbm.users)
      .values({ email: `${unique('classify-provider-crash')}@test.local` })
      .returning();
    if (!user) throw new Error('failed to seed provider-crash user');
    createdUserIds.push(user.id);
    const [listing] = await dbm.db
      .insert(dbm.listings)
      .values({
        userId: user.id,
        slug: unique('classify-provider-crash'),
        addressFull: '909 Provider Crash Recovery Road',
      })
      .returning();
    if (!listing) throw new Error('failed to seed provider-crash listing');
    const attemptToken = randomUUID();
    const [photo] = await dbm.db
      .insert(dbm.listingPhotos)
      .values({
        listingId: listing.id,
        r2Key: `uploads/${user.id}/provider-crash.jpg`,
        classificationClaimToken: attemptToken,
        classificationClaimProtocolVersion: 2,
        classificationClaimExpiresAt: new Date('2000-01-01T00:00:00Z'),
        classificationProviderState: 'in_flight',
        classificationProviderAttemptToken: attemptToken,
        classificationProviderStartedAt: new Date('2000-01-01T00:00:00Z'),
      })
      .returning();
    if (!photo) throw new Error('failed to seed provider-crash photo');
    const job = {
      photoId: photo.id,
      userId: user.id,
      orgId: null,
      listingId: listing.id,
      classificationGeneration: 1,
    };

    classifyPhoto.mockClear();
    await expect(processClassifyPhoto(job)).resolves.toEqual({
      ok: false,
      error: 'classification_outcome_unknown',
      skipped: true,
    });
    await expect(processClassifyPhoto(job)).resolves.toEqual({
      ok: false,
      error: 'classification_outcome_unknown',
      skipped: true,
    });
    expect(classifyPhoto).not.toHaveBeenCalled();
  });

  it('never replays a completed invalid provider response until an operator advances generation', async () => {
    const [user] = await dbm.db
      .insert(dbm.users)
      .values({ email: `${unique('classify-invalid-result')}@test.local` })
      .returning();
    if (!user) throw new Error('failed to seed invalid-result user');
    createdUserIds.push(user.id);
    const [listing] = await dbm.db
      .insert(dbm.listings)
      .values({
        userId: user.id,
        slug: unique('classify-invalid-result'),
        addressFull: '908 Invalid Result Road',
      })
      .returning();
    if (!listing) throw new Error('failed to seed invalid-result listing');
    const [photo] = await dbm.db
      .insert(dbm.listingPhotos)
      .values({
        listingId: listing.id,
        r2Key: `uploads/${user.id}/invalid-result.jpg`,
      })
      .returning();
    if (!photo) throw new Error('failed to seed invalid-result photo');
    const generationOne = {
      photoId: photo.id,
      userId: user.id,
      orgId: null,
      listingId: listing.id,
      classificationGeneration: 1,
    };

    classifyPhoto.mockReset();
    classifyPhoto.mockResolvedValue('kitchen');
    classifyPhoto.mockRejectedValueOnce(
      new MockPhotoClassificationError(
        'openrouter_invalid_response',
        'provider returned a completed but invalid tag',
      ),
    );
    await expect(processClassifyPhoto(generationOne)).resolves.toEqual({
      ok: false,
      error: 'classification_invalid_response',
      skipped: true,
    });
    await expect(processClassifyPhoto(generationOne)).resolves.toEqual({
      ok: false,
      error: 'classification_outcome_unknown',
      skipped: true,
    });
    expect(classifyPhoto).toHaveBeenCalledTimes(1);

    const dbApi = dbm as DbModule & {
      getPhotoClassificationOperatorStatus: (
        photoId: string,
      ) => Promise<{ attemptReference?: string | null }>;
      reconcilePhotoClassificationOperator: (input: {
        photoId: string;
        attemptReference: string;
        reason: string;
        outcome: { status: 'not_completed' };
        audit: {
          actorUserId: string;
          actorEmail: string;
        };
      }) => Promise<string>;
    };
    const status = await dbApi.getPhotoClassificationOperatorStatus(photo.id);
    if (!status.attemptReference) throw new Error('missing attempt reference');
    await expect(
      dbApi.reconcilePhotoClassificationOperator({
        photoId: photo.id,
        attemptReference: status.attemptReference,
        reason: 'Provider evidence confirms the request did not complete.',
        outcome: { status: 'not_completed' },
        audit: {
          actorUserId: user.id,
          actorEmail: user.email,
        },
      }),
    ).resolves.toBe('applied');

    classifyPhoto.mockResolvedValueOnce('kitchen');
    await expect(
      processClassifyPhoto({ ...generationOne, classificationGeneration: 2 }),
    ).resolves.toEqual({ ok: true, tag: 'kitchen' });
    expect(classifyPhoto).toHaveBeenCalledTimes(2);
  });

  it('normalizes only a verified generation-one legacy job persisted in Redis', async () => {
    const [user] = await dbm.db
      .insert(dbm.users)
      .values({ email: `${unique('classify-legacy-redis')}@test.local` })
      .returning();
    if (!user) throw new Error('failed to seed legacy Redis user');
    createdUserIds.push(user.id);
    const [listing] = await dbm.db
      .insert(dbm.listings)
      .values({
        userId: user.id,
        slug: unique('classify-legacy-redis'),
        addressFull: '908 Rolling Deploy Way',
      })
      .returning();
    if (!listing) throw new Error('failed to seed legacy Redis listing');
    const [photo] = await dbm.db
      .insert(dbm.listingPhotos)
      .values({
        listingId: listing.id,
        r2Key: `uploads/${user.id}/legacy-redis.jpg`,
      })
      .returning();
    if (!photo) throw new Error('failed to seed legacy Redis photo');
    const jobId = `classify-photo_${photo.id}`;
    createdOutboxDedupeKeys.push(jobId);
    await dbm.db.transaction(async (tx) => {
      await dbm.insertOutbox(tx, {
        topic: 'classify-photo',
        dedupeKey: jobId,
        payload: {
          photoId: photo.id,
          userId: user.id,
          orgId: null,
          listingId: listing.id,
          classificationGeneration: 1,
        },
      });
    });

    const prefix = `reeltor-classify-legacy-${randomUUID()}`;
    const connection = new IORedis(
      process.env.WORKER_TEST_REDIS_URL ?? 'redis://localhost:6379/15',
      { maxRetriesPerRequest: null },
    );
    const queue = new Queue('classify-photo', { connection, prefix });
    try {
      await queue.add(
        'classify',
        {
          photoId: photo.id,
          userId: user.id,
          orgId: null,
          listingId: listing.id,
        },
        { jobId },
      );
      const persistedJob = await queue.getJob(jobId);
      expect(persistedJob).not.toBeNull();
      expect(persistedJob?.data).not.toHaveProperty(
        'classificationGeneration',
      );

      const classifyModule = (await import('../src/classify-photo.js')) as {
        normalizeClassifyPhotoJobData?: (
          data: unknown,
          persistedJobId: string | undefined,
        ) => Promise<{
          photoId: string;
          userId: string;
          orgId: string | null;
          listingId: string;
          classificationGeneration: number;
        } | null>;
      };
      expect(classifyModule.normalizeClassifyPhotoJobData).toBeTypeOf(
        'function',
      );
      if (!classifyModule.normalizeClassifyPhotoJobData) {
        throw new Error('legacy classification normalizer is unavailable');
      }
      const normalized = await classifyModule.normalizeClassifyPhotoJobData(
        persistedJob?.data,
        persistedJob?.id,
      );
      expect(normalized).toMatchObject({ classificationGeneration: 1 });

      await expect(processClassifyPhoto(normalized!)).resolves.toEqual({
        ok: true,
        tag: 'kitchen',
      });
      expect(classifyPhoto).toHaveBeenCalledTimes(1);

      await expect(
        classifyModule.normalizeClassifyPhotoJobData(
          { ...persistedJob?.data, listingId: randomUUID() },
          persistedJob?.id,
        ),
      ).resolves.toBeNull();
    } finally {
      await queue.obliterate({ force: true }).catch(() => {});
      await queue.close();
      await connection.quit();
    }
  });
});
