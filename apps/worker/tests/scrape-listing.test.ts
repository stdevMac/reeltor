import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ImportFailedEmail } from '@reeltor/storage-notify/notify';

// Capture every db.update().set(...) payload so we can assert the FINAL state
// of the import row after the scrape (and the enqueue attempt) completes.
const setCalls: Array<Record<string, unknown>> = [];
const selectQueue: unknown[][] = [];
const notifyImportFailed = vi.fn(async (_opts: ImportFailedEmail) => ({
  sent: true,
}));

vi.mock('@reeltor/db', () => {
  const where = vi.fn(() => ({
    returning: vi.fn().mockResolvedValue([{ id: 'imp-1' }]),
    then: (resolve: (value: unknown) => unknown) =>
      Promise.resolve(undefined).then(resolve),
  }));
  const set = vi.fn((payload: Record<string, unknown>) => {
    setCalls.push(payload);
    return { where };
  });
  const update = vi.fn(() => ({ set }));
  // select().from().where() / .limit() drains a queue so success vs fail
  // paths can return import rows and owner email rows independently.
  const select = vi.fn(() => {
    const rows = selectQueue.length ? selectQueue.shift()! : [];
    const chain: Record<string, unknown> = {};
    for (const m of ['from', 'where', 'limit']) {
      chain[m] = vi.fn(() => chain);
    }
    chain.then = (resolve: (v: unknown) => unknown) => resolve(rows);
    return chain;
  });
  return {
    db: { select, update },
    listingImports: { id: 'id' },
    organizations: { id: 'org-id', ownerUserId: 'owner-user-id' },
    users: { id: 'id', email: 'email', locale: 'locale' },
  };
});

vi.mock('drizzle-orm', () => ({
  and: vi.fn((...values: unknown[]) => ({ and: values })),
  eq: vi.fn((left: unknown, right: unknown) => ({ eq: [left, right] })),
  isNull: vi.fn((value: unknown) => ({ isNull: value })),
  or: vi.fn((...values: unknown[]) => ({ or: values })),
  sql: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({
    sql: [Array.from(strings), values],
  })),
}));

vi.mock('@reeltor/storage-notify/notify', () => ({
  notifyImportFailed: (opts: ImportFailedEmail) => notifyImportFailed(opts),
}));

// ScraperRegistry resolves a fake scraper that yields one photo so the photo
// branch (and the enqueue) runs.
const scrapeFn = vi.fn().mockResolvedValue({ raw: true });
vi.mock('@reeltor/scrapers', () => ({
  ScraperRegistry: {
    resolve: vi.fn(() => ({
      source: 'zonaprop',
      scrape: (...args: unknown[]) => scrapeFn(...args),
    })),
    resolveWithFallback: vi.fn(() => ({
      source: 'zonaprop',
      scrape: (...args: unknown[]) => scrapeFn(...args),
    })),
  },
  scrapedToImportMeta: vi.fn(() => ({
    listingMeta: { address: '123 Test St' },
    photos: ['https://x/1.jpg'],
  })),
  resolveImportGeo: vi.fn().mockResolvedValue(null),
  classifyScrapeFailure: vi.fn((message: string) => {
    if (/captcha|anti-bot|403|blocked/i.test(message)) return 'blocked_by_portal';
    return 'unknown';
  }),
}));

import { processScrapeListing } from '../src/scrape-listing.js';

const job = {
  importId: 'imp-1',
  userId: 'user-1',
  orgId: 'org-1',
  url: 'https://zonaprop.com/x',
};

describe('processScrapeListing — photo-enqueue failure', () => {
  beforeEach(() => {
    setCalls.length = 0;
    selectQueue.length = 0;
    scrapeFn.mockReset();
    scrapeFn.mockResolvedValue({ raw: true });
    notifyImportFailed.mockReset();
    notifyImportFailed.mockResolvedValue({ sent: true });
  });

  it('marks photoStatus=failed (not pending) when enqueue throws, keeping status=succeeded', async () => {
    const enqueuePhotos = vi.fn().mockRejectedValue(new Error('redis down'));
    selectQueue.push([
      { id: 'imp-1', userId: 'user-1', orgId: 'org-1', sourceUrl: job.url },
    ]);

    // The scrape itself succeeds, so the job does NOT throw — a failed enqueue
    // must not re-run the whole Playwright scrape.
    await expect(
      processScrapeListing(job, { enqueuePhotos }),
    ).resolves.toBeUndefined();

    expect(enqueuePhotos).toHaveBeenCalledTimes(1);

    // The row first went succeeded+pending, then must be corrected to
    // succeeded+failed so the UI shows a terminal state with a retry hint
    // instead of spinning on 'pending' forever.
    const final = setCalls.at(-1) as {
      status?: string;
      payload?: { photoStatus?: string };
    };
    expect((final.payload as { photoStatus?: string }).photoStatus).toBe(
      'failed',
    );
    // Status stays succeeded — the scrape DID succeed; only photo download
    // couldn't be queued.
    const succeededUpdate = setCalls.find((c) => c.status === 'succeeded');
    expect(succeededUpdate).toBeTruthy();
    // No update ever leaves photoStatus on 'pending' as the final state.
    expect((final.payload as { photoStatus?: string }).photoStatus).not.toBe(
      'pending',
    );
  });

  it('leaves photoStatus=pending when enqueue succeeds (download will run)', async () => {
    const enqueuePhotos = vi.fn().mockResolvedValue(undefined);
    selectQueue.push([
      { id: 'imp-1', userId: 'user-1', orgId: 'org-1', sourceUrl: job.url },
    ]);

    await processScrapeListing(job, { enqueuePhotos });

    expect(enqueuePhotos).toHaveBeenCalledTimes(1);
    const final = setCalls.at(-1) as { payload?: { photoStatus?: string } };
    expect((final.payload as { photoStatus?: string }).photoStatus).toBe(
      'pending',
    );
  });

  it('PIPE-11: emails the agent on terminal scrape failure', async () => {
    selectQueue.push(
      [{ id: 'imp-1', userId: 'user-1', orgId: 'org-1', sourceUrl: job.url }], // initial import load
      [{ email: 'agent@example.com', locale: 'es-AR' }], // owner email for notify
    );
    scrapeFn.mockRejectedValue(new Error('captcha wall'));
    const enqueuePhotos = vi.fn();

    await expect(processScrapeListing(job, { enqueuePhotos })).rejects.toThrow(
      'captcha wall',
    );

    expect(enqueuePhotos).not.toHaveBeenCalled();
    expect(setCalls.some((c) => c.status === 'failed')).toBe(true);
    expect(notifyImportFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'agent@example.com',
        locale: 'es-AR',
        sourceUrl: job.url,
        reason: 'captcha wall',
      }),
    );
  });

  it('does not scrape or mutate when the queued scope differs from the immutable import row', async () => {
    selectQueue.push([
      {
        id: 'imp-1',
        userId: 'user-1',
        orgId: 'another-org',
        sourceUrl: job.url,
      },
    ]);
    const enqueuePhotos = vi.fn();

    await expect(
      processScrapeListing(job, { enqueuePhotos }),
    ).resolves.toBeUndefined();

    expect(scrapeFn).not.toHaveBeenCalled();
    expect(enqueuePhotos).not.toHaveBeenCalled();
    expect(setCalls).toHaveLength(0);
  });

  it('executes a Team job after reassignment and chains photos to the current assignee', async () => {
    selectQueue.push([
      {
        id: 'imp-1',
        userId: 'user-2',
        orgId: 'org-1',
        sourceUrl: job.url,
      },
    ]);
    const enqueuePhotos = vi.fn().mockResolvedValue(undefined);

    await processScrapeListing(job, { enqueuePhotos });

    expect(scrapeFn).toHaveBeenCalledTimes(1);
    expect(enqueuePhotos).toHaveBeenCalledWith('imp-1', 'user-2', 'org-1');
    expect(setCalls.some((call) => call.status === 'succeeded')).toBe(true);
  });

  it('reconciles a claimed Personal job to the same owner Team for all writes and the photo enqueue', async () => {
    const personalJob = { ...job, orgId: null };
    selectQueue.push(
      [
        {
          id: 'imp-1',
          userId: 'user-1',
          orgId: 'org-transitioned',
          sourceUrl: job.url,
        },
      ],
      [{ ownerUserId: 'user-1' }],
    );
    const enqueuePhotos = vi.fn().mockResolvedValue(undefined);

    await processScrapeListing(personalJob, { enqueuePhotos });

    expect(scrapeFn).toHaveBeenCalledTimes(1);
    expect(enqueuePhotos).toHaveBeenCalledWith(
      'imp-1',
      'user-1',
      'org-transitioned',
    );
    expect(setCalls.some((call) => call.status === 'succeeded')).toBe(true);
  });
});
