import { beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

type DbModule = typeof import('@reeltor/db');
type PhotosModule = typeof import('../src/import-photos.js');

let dbm: DbModule;
let processImportPhotos: PhotosModule['processImportPhotos'];

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

function imageResponse(): Response {
  return new Response(Buffer.from([0xff, 0xd8, 0xff, 0xd9, 0x00, 0x01]), {
    status: 200,
    headers: { 'content-type': 'image/jpeg' },
  });
}

beforeAll(async () => {
  const g = globalThis as {
    __reeltorDb__?: unknown;
    __reeltorPgClient__?: { end?: () => Promise<void> };
  };
  await g.__reeltorPgClient__?.end?.().catch(() => {});
  g.__reeltorDb__ = undefined;
  g.__reeltorPgClient__ = undefined;
  vi.resetModules();
  dbm = await import('@reeltor/db');
  ({ processImportPhotos } = await import('../src/import-photos.js'));
});

async function seedUser() {
  const [user] = await dbm.db
    .insert(dbm.users)
    .values({ email: `${rnd()}@upload-fence.test` })
    .returning();
  if (!user) throw new Error('seed user failed');
  return user;
}

async function seedImport(userId: string, orgId: string | null) {
  const [row] = await dbm.db
    .insert(dbm.listingImports)
    .values({
      userId,
      orgId,
      sourceUrl: 'https://images.example/listing',
      status: 'succeeded',
      payload: {
        source: 'test',
        photoStatus: 'pending',
        photos: ['https://images.example/a.jpg'],
      },
    })
    .returning();
  if (!row) throw new Error('seed import failed');
  return row;
}

function barrier() {
  let reached!: () => void;
  let release!: () => void;
  const reachedPromise = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const releasePromise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { reached, release, reachedPromise, releasePromise };
}

describe('import photo external-write deletion fence', () => {
  it('compensates an uploaded object when durable key persistence fails', async () => {
    const user = await seedUser();
    const row = await seedImport(user.id, null);
    const putObject = vi.fn().mockResolvedValue(undefined);
    const deleteObject = vi.fn().mockResolvedValue(undefined);

    await processImportPhotos(
      { importId: row.id, userId: user.id, orgId: null },
      {
        imageFetch: vi.fn(async () => imageResponse()),
        putObject,
        deleteObject,
        persistUploadedObject: vi
          .fn()
          .mockRejectedValue(new Error('db persist failed')),
        fetchHostedImages: vi.fn().mockResolvedValue([]),
        notifyImportFailed: vi.fn().mockResolvedValue(undefined),
      },
    );

    expect(putObject).toHaveBeenCalledTimes(1);
    expect(deleteObject).toHaveBeenCalledWith(putObject.mock.calls[0]?.[0]);
    const [current] = await dbm.db
      .select({ payload: dbm.listingImports.payload })
      .from(dbm.listingImports)
      .where(eq(dbm.listingImports.id, row.id));
    expect(
      (current?.payload as { downloadedPhotos?: unknown[] }).downloadedPhotos,
    ).toEqual([]);
  });

  it('deletes the deterministic candidate when R2 commits and then throws', async () => {
    const user = await seedUser();
    const row = await seedImport(user.id, null);
    const putObject = vi
      .fn()
      .mockRejectedValue(new Error('response lost after provider commit'));
    const deleteObject = vi.fn().mockResolvedValue(undefined);

    await processImportPhotos(
      { importId: row.id, userId: user.id, orgId: null },
      {
        imageFetch: vi.fn(async () => imageResponse()),
        putObject,
        deleteObject,
        fetchHostedImages: vi.fn().mockResolvedValue([]),
        notifyImportFailed: vi.fn().mockResolvedValue(undefined),
      },
    );

    expect(putObject).toHaveBeenCalledTimes(1);
    expect(deleteObject).toHaveBeenCalledWith(putObject.mock.calls[0]?.[0]);
  });

  it('durably queues an ambiguous PUT candidate when synchronous cleanup fails', async () => {
    const user = await seedUser();
    const row = await seedImport(user.id, null);
    const putObject = vi
      .fn()
      .mockRejectedValue(new Error('response lost after provider commit'));
    const deleteObject = vi
      .fn()
      .mockRejectedValue(new Error('transient R2 delete failure'));

    await processImportPhotos(
      { importId: row.id, userId: user.id, orgId: null },
      {
        imageFetch: vi.fn(async () => imageResponse()),
        putObject,
        deleteObject,
        fetchHostedImages: vi.fn().mockResolvedValue([]),
        notifyImportFailed: vi.fn().mockResolvedValue(undefined),
      },
    );

    expect(putObject).toHaveBeenCalledTimes(1);
    const candidateKey = String(putObject.mock.calls[0]?.[0]);
    expect(deleteObject).toHaveBeenCalledWith(candidateKey);
    const cleanup = await dbm.db
      .select({
        kind: dbm.dataCleanupJobs.kind,
        payload: dbm.dataCleanupJobs.payload,
        status: dbm.dataCleanupJobs.status,
      })
      .from(dbm.dataCleanupJobs)
      .where(eq(dbm.dataCleanupJobs.userIdSnapshot, user.id));
    expect(cleanup).toContainEqual({
      kind: 'r2_delete',
      payload: { keys: [candidateKey] },
      status: 'pending',
    });
  });

  it('uses a new object generation so queued cleanup cannot delete a retry result', async () => {
    const user = await seedUser();
    const row = await seedImport(user.id, null);
    const firstPut = vi
      .fn()
      .mockRejectedValue(new Error('response lost after provider commit'));
    const failedDelete = vi
      .fn()
      .mockRejectedValue(new Error('transient R2 delete failure'));

    await processImportPhotos(
      { importId: row.id, userId: user.id, orgId: null },
      {
        imageFetch: vi.fn(async () => imageResponse()),
        putObject: firstPut,
        deleteObject: failedDelete,
        fetchHostedImages: vi.fn().mockResolvedValue([]),
        notifyImportFailed: vi.fn().mockResolvedValue(undefined),
      },
    );
    const failedGenerationKey = String(firstPut.mock.calls[0]?.[0]);

    await dbm.db
      .update(dbm.listingImports)
      .set({
        payload: {
          source: 'test',
          photoStatus: 'pending',
          photos: ['https://images.example/a.jpg'],
        },
      })
      .where(eq(dbm.listingImports.id, row.id));
    const retryPut = vi.fn().mockResolvedValue(undefined);
    await processImportPhotos(
      { importId: row.id, userId: user.id, orgId: null, force: true },
      {
        imageFetch: vi.fn(async () => imageResponse()),
        putObject: retryPut,
        deleteObject: vi.fn().mockResolvedValue(undefined),
        fetchHostedImages: vi.fn().mockResolvedValue([]),
        notifyImportFailed: vi.fn().mockResolvedValue(undefined),
      },
    );

    const liveGenerationKey = String(retryPut.mock.calls[0]?.[0]);
    expect(liveGenerationKey).not.toBe(failedGenerationKey);
    const [current] = await dbm.db
      .select({ payload: dbm.listingImports.payload })
      .from(dbm.listingImports)
      .where(eq(dbm.listingImports.id, row.id));
    expect(current?.payload.downloadedPhotos).toContainEqual({
      sourceUrl: 'https://images.example/a.jpg',
      r2Key: liveGenerationKey,
    });
    const cleanup = await dbm.db
      .select({ payload: dbm.dataCleanupJobs.payload })
      .from(dbm.dataCleanupJobs)
      .where(eq(dbm.dataCleanupJobs.userIdSnapshot, user.id));
    expect(cleanup).toContainEqual({
      payload: { keys: [failedGenerationKey] },
    });
    expect(
      cleanup.some((job) =>
        (job.payload as { keys?: string[] }).keys?.includes(liveGenerationKey),
      ),
    ).toBe(false);
  });

  it('does not upload after Personal deletion has inventoried and removed the row', async () => {
    const user = await seedUser();
    const row = await seedImport(user.id, null);
    const gate = barrier();
    const putObject = vi.fn().mockResolvedValue(undefined);
    let first = true;

    const work = processImportPhotos(
      { importId: row.id, userId: user.id, orgId: null },
      {
        imageFetch: vi.fn(async () => imageResponse()),
        putObject,
        fetchHostedImages: vi.fn().mockResolvedValue([]),
        beforeExternalWrite: async () => {
          if (!first) return;
          first = false;
          gate.reached();
          await gate.releasePromise;
        },
      },
    );

    await gate.reachedPromise;
    await dbm.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`account-delete:${user.id}`}, 0))`,
      );
      await tx.delete(dbm.users).where(eq(dbm.users.id, user.id));
    });
    gate.release();
    await work;

    expect(putObject).not.toHaveBeenCalled();
  });

  it('persists an uploaded key before deletion can inventory the account', async () => {
    const user = await seedUser();
    const row = await seedImport(user.id, null);
    const gate = barrier();
    const putObject = vi.fn().mockResolvedValue(undefined);
    let inventoriedPayload: unknown;

    const work = processImportPhotos(
      { importId: row.id, userId: user.id, orgId: null },
      {
        imageFetch: vi.fn(async () => imageResponse()),
        putObject,
        fetchHostedImages: vi.fn().mockResolvedValue([]),
        afterExternalWrite: async () => {
          gate.reached();
          await gate.releasePromise;
        },
      },
    );

    await gate.reachedPromise;
    const deletion = dbm.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`account-delete:${user.id}`}, 0))`,
      );
      const [inventory] = await tx
        .select({ payload: dbm.listingImports.payload })
        .from(dbm.listingImports)
        .where(eq(dbm.listingImports.id, row.id));
      inventoriedPayload = inventory?.payload;
      await tx.delete(dbm.users).where(eq(dbm.users.id, user.id));
    });
    gate.release();
    await Promise.all([work, deletion]);

    expect(putObject).toHaveBeenCalledTimes(1);
    expect(
      (inventoriedPayload as { downloadedPhotos?: Array<{ r2Key: string }> })
        .downloadedPhotos,
    ).toContainEqual({
      sourceUrl: 'https://images.example/a.jpg',
      r2Key: putObject.mock.calls[0]?.[0],
    });
  });

  it('uses the current Team assignee namespace after deletion-time reassignment', async () => {
    const oldAssignee = await seedUser();
    const newAssignee = await seedUser();
    const [org] = await dbm.db
      .insert(dbm.organizations)
      .values({
        name: `Upload Fence ${rnd()}`,
        slug: `upload-fence-${rnd()}`,
        ownerUserId: oldAssignee.id,
      })
      .returning();
    if (!org) throw new Error('seed org failed');
    await dbm.db.insert(dbm.orgMembers).values([
      {
        orgId: org.id,
        userId: oldAssignee.id,
        role: 'manager',
        status: 'active',
      },
      {
        orgId: org.id,
        userId: newAssignee.id,
        role: 'agent',
        status: 'active',
      },
    ]);
    const row = await seedImport(oldAssignee.id, org.id);
    const gate = barrier();
    const putObject = vi.fn().mockResolvedValue(undefined);

    const work = processImportPhotos(
      { importId: row.id, userId: oldAssignee.id, orgId: org.id },
      {
        imageFetch: vi.fn(async () => imageResponse()),
        putObject,
        beforeExternalWrite: async () => {
          gate.reached();
          await gate.releasePromise;
        },
      },
    );

    await gate.reachedPromise;
    await dbm.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`account-delete:${oldAssignee.id}`}, 0))`,
      );
      await tx
        .update(dbm.listingImports)
        .set({ userId: newAssignee.id })
        .where(eq(dbm.listingImports.id, row.id));
    });
    gate.release();
    await work;

    expect(putObject).toHaveBeenCalledTimes(1);
    expect(String(putObject.mock.calls[0]?.[0])).toMatch(
      new RegExp(`^uploads/${newAssignee.id}/imports/${row.id}/`),
    );
  });
});
