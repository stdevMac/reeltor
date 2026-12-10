/**
 * W3a / Task 8: photo + scrape terminal-failure gates must match the video
 * worker — stall-killed UnrecoverableError jobs (attemptsMade < attempts)
 * still write terminal state and notify the owner.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

type DbModule = typeof import('@reeltor/db');
type HandlerModule = typeof import('../src/import-terminal-failure.js');
type ScrapeModule = typeof import('../src/scrape-listing.js');

let dbm: DbModule;
let isTerminalJobFailure: HandlerModule['isTerminalJobFailure'];
let handlePhotoTerminalFailure: HandlerModule['handlePhotoTerminalFailure'];
let handleScrapeTerminalFailure: HandlerModule['handleScrapeTerminalFailure'];
let processScrapeListing: ScrapeModule['processScrapeListing'];

function rnd(): string {
  return Math.random().toString(36).slice(2);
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
  ({
    isTerminalJobFailure,
    handlePhotoTerminalFailure,
    handleScrapeTerminalFailure,
  } = await import('../src/import-terminal-failure.js'));
  ({ processScrapeListing } = await import('../src/scrape-listing.js'));
});

async function seedUser(): Promise<{ id: string; email: string }> {
  const email = `${rnd()}@test.local`;
  const [u] = await dbm.db.insert(dbm.users).values({ email }).returning();
  if (!u) throw new Error('seed user failed');
  return { id: u.id, email };
}

async function seedImport(
  userId: string,
  opts: {
    status?: string;
    payload?: Record<string, unknown>;
    sourceUrl?: string;
    orgId?: string | null;
  } = {},
): Promise<string> {
  const [row] = await dbm.db
    .insert(dbm.listingImports)
    .values({
      userId,
      orgId: opts.orgId ?? null,
      sourceUrl: opts.sourceUrl ?? `https://example.com/listing/${rnd()}`,
      status: opts.status ?? 'pending',
      payload: opts.payload ?? { photoStatus: 'downloading', photos: [] },
    })
    .returning();
  if (!row) throw new Error('seed import failed');
  return row.id;
}

describe('isTerminalJobFailure (W3a gate)', () => {
  it('treats UnrecoverableError as terminal even when attempts remain', () => {
    // BullMQ 5 stall path: attemptsMade=1, attempts=2, err.name=UnrecoverableError
    expect(
      isTerminalJobFailure(
        { attemptsMade: 1, opts: { attempts: 2 } },
        { name: 'UnrecoverableError' },
      ),
    ).toBe(true);
  });

  it('does NOT treat retryable errors as terminal mid-attempt budget', () => {
    expect(
      isTerminalJobFailure(
        { attemptsMade: 1, opts: { attempts: 2 } },
        { name: 'Error' },
      ),
    ).toBe(false);
  });

  it('treats exhausted attempts as terminal', () => {
    expect(
      isTerminalJobFailure(
        { attemptsMade: 2, opts: { attempts: 2 } },
        { name: 'Error' },
      ),
    ).toBe(true);
  });
});

describe('handlePhotoTerminalFailure (W3a)', () => {
  beforeEach(async () => {
    await dbm.db.delete(dbm.listingImports);
    await dbm.db.delete(dbm.users);
  });

  it('writes photoStatus=failed and notifies on UnrecoverableError stall path', async () => {
    const user = await seedUser();
    const importId = await seedImport(user.id, {
      status: 'succeeded',
      payload: {
        photoStatus: 'downloading',
        photos: ['https://cdn.example/a.jpg'],
      },
    });
    const notify = vi.fn().mockResolvedValue({ sent: true });

    await handlePhotoTerminalFailure(
      importId,
      { userId: user.id, orgId: null },
      Object.assign(new Error('job stalled more than allowable limit'), {
        name: 'UnrecoverableError',
      }),
      { notifyImportFailed: notify },
    );

    const [row] = await dbm.db
      .select()
      .from(dbm.listingImports)
      .where(eq(dbm.listingImports.id, importId));
    expect((row?.payload as { photoStatus?: string })?.photoStatus).toBe(
      'failed',
    );
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        to: user.email,
        reason: 'job stalled more than allowable limit',
      }),
    );
  });

  it('uses immutable Team scope and notifies the current assignee after reassignment', async () => {
    const oldAssignee = await seedUser();
    const currentAssignee = await seedUser();
    const [org] = await dbm.db
      .insert(dbm.organizations)
      .values({
        name: `Team ${rnd()}`,
        slug: `team-${rnd()}`,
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
        userId: currentAssignee.id,
        role: 'agent',
        status: 'active',
      },
    ]);
    const importId = await seedImport(oldAssignee.id, {
      orgId: org.id,
      status: 'succeeded',
      payload: { photoStatus: 'downloading', photos: [] },
    });
    await dbm.db
      .update(dbm.listingImports)
      .set({ userId: currentAssignee.id })
      .where(eq(dbm.listingImports.id, importId));
    const notify = vi.fn().mockResolvedValue({ sent: true });

    await handlePhotoTerminalFailure(
      importId,
      { userId: oldAssignee.id, orgId: org.id },
      new Error('stalled'),
      { notifyImportFailed: notify },
    );

    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ to: currentAssignee.email }),
    );
  });

  it('cannot overwrite a worker-completed photo phase or re-notify it', async () => {
    const user = await seedUser();
    const importId = await seedImport(user.id, {
      status: 'succeeded',
      payload: {
        photoStatus: 'done',
        downloadedPhotos: [{ sourceUrl: 'https://x/a.jpg', r2Key: 'a.jpg' }],
      },
    });
    const notify = vi.fn().mockResolvedValue({ sent: true });

    await handlePhotoTerminalFailure(
      importId,
      { userId: user.id, orgId: null },
      new Error('late failed event'),
      { notifyImportFailed: notify },
    );

    const [row] = await dbm.db
      .select({ payload: dbm.listingImports.payload })
      .from(dbm.listingImports)
      .where(eq(dbm.listingImports.id, importId));
    expect((row?.payload as { photoStatus?: string }).photoStatus).toBe('done');
    expect(notify).not.toHaveBeenCalled();
  });
});

describe('handleScrapeTerminalFailure (W3a)', () => {
  beforeEach(async () => {
    await dbm.db.delete(dbm.listingImports);
    await dbm.db.delete(dbm.users);
  });

  it('marks pending import failed and notifies once on terminal scrape failure', async () => {
    const user = await seedUser();
    const sourceUrl = `https://www.zonaprop.com.ar/propiedades/${rnd()}.html`;
    const importId = await seedImport(user.id, {
      status: 'pending',
      sourceUrl,
      payload: {},
    });
    const notify = vi.fn().mockResolvedValue({ sent: true });

    await handleScrapeTerminalFailure(
      importId,
      { userId: user.id, orgId: null },
      Object.assign(new Error('job stalled more than allowable limit'), {
        name: 'UnrecoverableError',
      }),
      { sourceUrl, notifyImportFailed: notify },
    );

    const [row] = await dbm.db
      .select()
      .from(dbm.listingImports)
      .where(eq(dbm.listingImports.id, importId));
    expect(row?.status).toBe('failed');
    expect(row?.error).toBe('job stalled more than allowable limit');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        to: user.email,
        sourceUrl,
        reason: 'job stalled more than allowable limit',
      }),
    );
  });

  it('does not re-notify when import is already failed (processScrapeListing path)', async () => {
    const user = await seedUser();
    const importId = await seedImport(user.id, {
      status: 'failed',
      payload: {},
    });
    // Pre-set error from processScrapeListing catch.
    await dbm.db
      .update(dbm.listingImports)
      .set({ error: 'scrape timeout' })
      .where(eq(dbm.listingImports.id, importId));
    const notify = vi.fn().mockResolvedValue({ sent: true });

    await handleScrapeTerminalFailure(
      importId,
      { userId: user.id, orgId: null },
      new Error('scrape timeout'),
      { notifyImportFailed: notify },
    );

    expect(notify).not.toHaveBeenCalled();
    const [row] = await dbm.db
      .select()
      .from(dbm.listingImports)
      .where(eq(dbm.listingImports.id, importId));
    expect(row?.status).toBe('failed');
    expect(row?.error).toBe('scrape timeout');
  });

  it('cannot overwrite a worker-completed scrape or notify after success', async () => {
    const user = await seedUser();
    const importId = await seedImport(user.id, {
      status: 'succeeded',
      payload: { title: 'Already scraped' },
    });
    const notify = vi.fn().mockResolvedValue({ sent: true });

    await handleScrapeTerminalFailure(
      importId,
      { userId: user.id, orgId: null },
      new Error('late failed event'),
      { notifyImportFailed: notify },
    );

    const [row] = await dbm.db
      .select({
        status: dbm.listingImports.status,
        error: dbm.listingImports.error,
      })
      .from(dbm.listingImports)
      .where(eq(dbm.listingImports.id, importId));
    expect(row).toMatchObject({ status: 'succeeded', error: null });
    expect(notify).not.toHaveBeenCalled();
  });

  it('a resumed worker cannot overwrite a terminal failure claim', async () => {
    const user = await seedUser();
    const sourceUrl = `https://www.zonaprop.com.ar/propiedades/${rnd()}.html`;
    const importId = await seedImport(user.id, {
      status: 'pending',
      sourceUrl,
      payload: {},
    });
    let reached!: () => void;
    let release!: () => void;
    const reachedBarrier = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const releaseBarrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const enqueuePhotos = vi.fn().mockResolvedValue(undefined);
    const work = processScrapeListing(
      { importId, userId: user.id, orgId: null, url: sourceUrl },
      {
        enqueuePhotos,
        scrape: async () => {
          reached();
          await releaseBarrier;
          return {
            title: 'Late scrape',
            address: 'Race St',
            photos: ['https://images.example/a.jpg'],
            source: 'zonaprop',
          };
        },
      },
    );

    await reachedBarrier;
    await handleScrapeTerminalFailure(
      importId,
      { userId: user.id, orgId: null },
      new Error('terminal timeout'),
      { notifyImportFailed: vi.fn().mockResolvedValue({ sent: true }) },
    );
    release();
    await work;

    const [row] = await dbm.db
      .select({
        status: dbm.listingImports.status,
        error: dbm.listingImports.error,
      })
      .from(dbm.listingImports)
      .where(eq(dbm.listingImports.id, importId));
    expect(row).toMatchObject({ status: 'failed', error: 'terminal timeout' });
    expect(enqueuePhotos).not.toHaveBeenCalled();
  });
});
