/**
 * W3b / Task 9: imports stranded in pending/downloading with no BullMQ failed
 * event must be reaped to status='failed' and the owner notified once.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

type DbModule = typeof import('@reeltor/db');
type SweepModule = typeof import('../src/stale-import-sweep.js');

let dbm: DbModule;
let runStaleImportSweep: SweepModule['runStaleImportSweep'];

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
  ({ runStaleImportSweep } = await import('../src/stale-import-sweep.js'));
});

async function seedUser(): Promise<{ id: string; email: string }> {
  const email = `${rnd()}@test.local`;
  const [u] = await dbm.db
    .insert(dbm.users)
    .values({ email })
    .returning();
  if (!u) throw new Error('seed user failed');
  return { id: u.id, email };
}

async function seedImport(
  userId: string,
  opts: {
    status: string;
    createdAt: Date;
    sourceUrl?: string;
    payload?: Record<string, unknown>;
  },
): Promise<string> {
  const [row] = await dbm.db
    .insert(dbm.listingImports)
    .values({
      userId,
      sourceUrl: opts.sourceUrl ?? `https://example.com/listing/${rnd()}`,
      status: opts.status,
      payload: opts.payload ?? {},
      createdAt: opts.createdAt,
    })
    .returning();
  if (!row) throw new Error('seed import failed');
  return row.id;
}

describe('runStaleImportSweep (W3b)', () => {
  beforeEach(async () => {
    await dbm.db.delete(dbm.listingImports);
    await dbm.db.delete(dbm.users);
  });

  it('flips stale pending imports to failed and notifies once (idempotent)', async () => {
    const user = await seedUser();
    const now = new Date('2026-07-16T12:00:00Z');
    const staleAt = new Date(now.getTime() - 45 * 60_000); // 45 min ago
    const freshAt = new Date(now.getTime() - 10 * 60_000); // 10 min ago

    const sourceUrl = `https://www.zonaprop.com.ar/propiedades/${rnd()}.html`;
    const staleId = await seedImport(user.id, {
      status: 'pending',
      createdAt: staleAt,
      sourceUrl,
    });
    const freshId = await seedImport(user.id, {
      status: 'pending',
      createdAt: freshAt,
    });
    const alreadyFailedId = await seedImport(user.id, {
      status: 'failed',
      createdAt: staleAt,
    });
    const succeededId = await seedImport(user.id, {
      status: 'succeeded',
      createdAt: staleAt,
    });

    const notify = vi.fn().mockResolvedValue({ sent: true });

    const first = await runStaleImportSweep({
      olderThanMinutes: 30,
      now,
      hasLiveScrapeJob: async () => false,
      notifyImportFailed: notify,
    });
    expect(first.reaped).toBe(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        to: user.email,
        sourceUrl,
      }),
    );

    const [stale] = await dbm.db
      .select()
      .from(dbm.listingImports)
      .where(eq(dbm.listingImports.id, staleId));
    expect(stale?.status).toBe('failed');
    expect(stale?.error).toBeTruthy();

    const [fresh] = await dbm.db
      .select()
      .from(dbm.listingImports)
      .where(eq(dbm.listingImports.id, freshId));
    expect(fresh?.status).toBe('pending');

    const [already] = await dbm.db
      .select()
      .from(dbm.listingImports)
      .where(eq(dbm.listingImports.id, alreadyFailedId));
    expect(already?.status).toBe('failed');

    const [ok] = await dbm.db
      .select()
      .from(dbm.listingImports)
      .where(eq(dbm.listingImports.id, succeededId));
    expect(ok?.status).toBe('succeeded');

    // Idempotent re-run: no second notify, no extra reaps.
    const second = await runStaleImportSweep({
      olderThanMinutes: 30,
      now,
      hasLiveScrapeJob: async () => false,
      notifyImportFailed: notify,
    });
    expect(second.reaped).toBe(0);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('keeps an old pending import whose scrape job is still queued', async () => {
    const user = await seedUser();
    const now = new Date('2026-07-16T12:00:00Z');
    const queuedId = await seedImport(user.id, {
      status: 'pending',
      createdAt: new Date(now.getTime() - 90 * 60_000),
    });
    const lostId = await seedImport(user.id, {
      status: 'pending',
      createdAt: new Date(now.getTime() - 90 * 60_000),
    });

    const res = await runStaleImportSweep({
      now,
      hasLiveScrapeJob: async (id) => id === queuedId,
      notifyImportFailed: vi.fn().mockResolvedValue({ sent: true }),
    });

    expect(res.reaped).toBe(1);
    const rows = await dbm.db.select().from(dbm.listingImports);
    expect(rows.find((r) => r.id === queuedId)?.status).toBe('pending');
    expect(rows.find((r) => r.id === lostId)?.status).toBe('failed');
  });

  it('reaps a succeeded import stranded mid photo-download and notifies once', async () => {
    // status='succeeded' + photoStatus='downloading' is the real stranded shape:
    // the scrape finished, the photo worker was hard-killed, no BullMQ failed
    // event ever fired. Staleness keys on photoPhaseStartedAt, not createdAt.
    const user = await seedUser();
    const now = new Date('2026-07-16T12:00:00Z');
    const sourceUrl = `https://www.zonaprop.com.ar/propiedades/${rnd()}.html`;
    const id = await seedImport(user.id, {
      status: 'succeeded',
      createdAt: new Date(now.getTime() - 120 * 60_000), // created long ago
      sourceUrl,
      payload: {
        photoStatus: 'downloading',
        photoPhaseStartedAt: new Date(now.getTime() - 45 * 60_000).toISOString(),
      },
    });
    const notify = vi.fn().mockResolvedValue({ sent: true });

    const first = await runStaleImportSweep({
      olderThanMinutes: 30,
      now,
      hasLiveScrapeJob: async () => false,
      notifyImportFailed: notify,
    });
    expect(first.reaped).toBe(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ to: user.email, sourceUrl }),
    );

    const [row] = await dbm.db
      .select()
      .from(dbm.listingImports)
      .where(eq(dbm.listingImports.id, id));
    // Terminal shape mirrors handlePhotoTerminalFailure: status stays 'succeeded'
    // (the scrape did succeed), only payload.photoStatus flips to 'failed'.
    expect(row?.status).toBe('succeeded');
    expect((row?.payload as { photoStatus?: string }).photoStatus).toBe('failed');

    // Double-run does not double-notify: the row is no longer stranded.
    const second = await runStaleImportSweep({
      olderThanMinutes: 30,
      now,
      hasLiveScrapeJob: async () => false,
      notifyImportFailed: notify,
    });
    expect(second.reaped).toBe(0);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('does NOT reap a fresh photo-download row (photo phase just started)', async () => {
    const user = await seedUser();
    const now = new Date('2026-07-16T12:00:00Z');
    const id = await seedImport(user.id, {
      status: 'succeeded',
      // Created long ago (e.g. a slow scrape / retry) but the photo phase only
      // just started — must NOT false-positive on createdAt alone.
      createdAt: new Date(now.getTime() - 180 * 60_000),
      payload: {
        photoStatus: 'downloading',
        photoPhaseStartedAt: new Date(now.getTime() - 5 * 60_000).toISOString(),
      },
    });
    const notify = vi.fn().mockResolvedValue({ sent: true });

    const res = await runStaleImportSweep({
      olderThanMinutes: 30,
      now,
      hasLiveScrapeJob: async () => false,
      notifyImportFailed: notify,
    });
    expect(res.reaped).toBe(0);
    expect(notify).not.toHaveBeenCalled();

    const [row] = await dbm.db
      .select()
      .from(dbm.listingImports)
      .where(eq(dbm.listingImports.id, id));
    expect((row?.payload as { photoStatus?: string }).photoStatus).toBe('downloading');
  });

  it('does NOT reap a succeeded import whose photos already downloaded (photoStatus=done)', async () => {
    const user = await seedUser();
    const now = new Date('2026-07-16T12:00:00Z');
    const id = await seedImport(user.id, {
      status: 'succeeded',
      createdAt: new Date(now.getTime() - 120 * 60_000),
      payload: {
        photoStatus: 'done',
        photoPhaseStartedAt: new Date(now.getTime() - 90 * 60_000).toISOString(),
      },
    });
    const notify = vi.fn().mockResolvedValue({ sent: true });

    const res = await runStaleImportSweep({
      olderThanMinutes: 30,
      now,
      hasLiveScrapeJob: async () => false,
      notifyImportFailed: notify,
    });
    expect(res.reaped).toBe(0);
    expect(notify).not.toHaveBeenCalled();

    const [row] = await dbm.db
      .select()
      .from(dbm.listingImports)
      .where(eq(dbm.listingImports.id, id));
    expect((row?.payload as { photoStatus?: string }).photoStatus).toBe('done');
  });

  it('reaps a stranded photo-download row missing photoPhaseStartedAt, keyed on createdAt', async () => {
    // Backward compat: rows whose photo phase started before this field existed
    // fall back to createdAt via GREATEST, so an old stranded row still reaps.
    const user = await seedUser();
    const now = new Date('2026-07-16T12:00:00Z');
    const id = await seedImport(user.id, {
      status: 'succeeded',
      createdAt: new Date(now.getTime() - 90 * 60_000),
      payload: { photoStatus: 'downloading' },
    });
    const notify = vi.fn().mockResolvedValue({ sent: true });

    const res = await runStaleImportSweep({
      olderThanMinutes: 30,
      now,
      hasLiveScrapeJob: async () => false,
      notifyImportFailed: notify,
    });
    expect(res.reaped).toBe(1);
    expect(notify).toHaveBeenCalledTimes(1);
    const [row] = await dbm.db
      .select()
      .from(dbm.listingImports)
      .where(eq(dbm.listingImports.id, id));
    expect((row?.payload as { photoStatus?: string }).photoStatus).toBe('failed');
  });
});
