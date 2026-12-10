import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ImportFailedEmail } from '@reeltor/storage-notify/notify';

// Capture every db.update().set({ payload }) so we can assert the FINAL import
// row state after the download (+ fallback) completes. No real DB or network:
// the photo fetch, R2 upload, and context.dev client are all injected deps.
const setCalls: Array<{ payload?: Record<string, unknown> }> = [];
let currentRow: Record<string, unknown> | null = null;
const ownerRow = {
  email: 'agent@example.com',
  locale: 'es-AR' as string | null,
};
const notifyImportFailed = vi.fn(async (_opts: ImportFailedEmail) => ({
  sent: true,
}));

vi.mock('@reeltor/db', () => {
  const where = vi.fn(() => {
    const result = currentRow
      ? [{ id: currentRow.id, userId: currentRow.userId }]
      : [];
    return {
      returning: vi.fn().mockResolvedValue(result),
      then: (resolve: (value: unknown) => unknown) =>
        Promise.resolve(undefined).then(resolve),
    };
  });
  const set = vi.fn((payload: { payload?: Record<string, unknown> }) => {
    setCalls.push(payload);
    return { where };
  });
  const update = vi.fn(() => ({ set }));
  // Select chains: listingImports → currentRow; users → ownerRow (for notify).
  // `from(table)` discriminates; chains are thenable so both `.where()` and
  // `.where().limit(1)` resolve to the right rows.
  const select = vi.fn(() => {
    let rows: unknown[] = [];
    const chain: Record<string, unknown> = {};
    const resolve = () => rows;
    for (const m of ['where', 'limit', 'for']) {
      chain[m] = vi.fn(() => chain);
    }
    chain.from = vi.fn(
      (table: { email?: string; payload?: string; ownerUserId?: string }) => {
        if (table && table.email === 'email') rows = [ownerRow];
        else if (table && table.ownerUserId === 'owner-user-id') {
          rows = [{ ownerUserId: 'user-1' }];
        } else rows = currentRow ? [currentRow] : [];
        return chain;
      },
    );
    chain.then = (
      onFulfilled: (v: unknown) => unknown,
      onRejected?: (e: unknown) => unknown,
    ) => Promise.resolve(resolve()).then(onFulfilled, onRejected);
    return chain;
  });
  const mockedDb: Record<string, unknown> = { select, update };
  mockedDb.execute = vi.fn().mockResolvedValue(undefined);
  mockedDb.transaction = vi.fn(async (callback: (tx: unknown) => unknown) =>
    callback(mockedDb),
  );
  return {
    db: mockedDb,
    listingImports: { id: 'id', payload: 'payload' },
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
vi.mock('@reeltor/storage-notify/r2', () => ({
  putObject: vi.fn(),
  deleteObject: vi.fn(),
}));
vi.mock('@reeltor/scrapers', () => ({
  PHOTO_CDN_DOMAINS: { argenprop: ['argenprop.com'] },
  PHOTO_PATH_HINTS: { argenprop: ['/static-content/'] },
  fetchHostedListingImages: vi.fn(),
}));
vi.mock('@reeltor/storage-notify/notify', () => ({
  notifyImportFailed: (opts: ImportFailedEmail) => notifyImportFailed(opts),
}));

import {
  processImportPhotos,
  isUsableImageResponse,
} from '../src/import-photos.js';

const JOB = { importId: 'imp-1', userId: 'user-1', orgId: 'org-1' };
const ARGENPROP_ROW = {
  id: 'imp-1',
  userId: 'user-1',
  orgId: 'org-1',
  sourceUrl: 'https://www.argenprop.com/casa--123',
  payload: {
    source: 'argenprop',
    photos: [
      'https://www.argenprop.com/static-content/1.jpg',
      'https://www.argenprop.com/static-content/2.jpg',
    ],
    photoStatus: 'pending',
  },
};

function imageResponse(): Response {
  return new Response(Buffer.from([0xff, 0xd8, 0xff, 0xd9, 0x00, 0x01]), {
    status: 200,
    headers: { 'content-type': 'image/jpeg' },
  });
}
// The exact anti-bot soft-block we saw in prod: empty 200 text/html.
function wafBlockedResponse(): Response {
  return new Response('', {
    status: 200,
    headers: { 'content-type': 'text/html' },
  });
}

function finalPayload(): Record<string, unknown> {
  return setCalls.at(-1)!.payload as Record<string, unknown>;
}

beforeEach(() => {
  setCalls.length = 0;
  currentRow = structuredClone(ARGENPROP_ROW);
  vi.clearAllMocks();
  notifyImportFailed.mockReset();
  notifyImportFailed.mockResolvedValue({ sent: true });
});

describe('isUsableImageResponse', () => {
  it('accepts a non-empty image/* response', () => {
    expect(isUsableImageResponse('image/jpeg', 1024)).toBe(true);
  });
  it('rejects an empty body (0 bytes) even with an image type', () => {
    expect(isUsableImageResponse('image/jpeg', 0)).toBe(false);
  });
  it('rejects a non-image content-type (the WAF soft-block)', () => {
    expect(isUsableImageResponse('text/html', 0)).toBe(false);
    expect(isUsableImageResponse('text/html', 500)).toBe(false);
  });
});

describe('processImportPhotos — direct download succeeds', () => {
  it('stores each image and never invokes the context.dev fallback', async () => {
    const imageFetch = vi.fn(async () => imageResponse());
    const putObject = vi.fn().mockResolvedValue(undefined);
    const fetchHostedImages = vi.fn();

    await processImportPhotos(JOB, {
      imageFetch,
      putObject,
      fetchHostedImages,
    });

    expect(putObject).toHaveBeenCalledTimes(2);
    expect(fetchHostedImages).not.toHaveBeenCalled();
    const fp = finalPayload();
    expect(fp.photoStatus).toBe('done');
    expect(fp.downloadedPhotos).toHaveLength(2);
  });

  it('executes a Team job after reassignment using the current assignee namespace', async () => {
    currentRow = { ...ARGENPROP_ROW, userId: 'user-2' };
    const imageFetch = vi.fn(async () => imageResponse());
    const putObject = vi.fn().mockResolvedValue(undefined);

    await processImportPhotos(JOB, { imageFetch, putObject });

    expect(putObject).toHaveBeenCalledTimes(2);
    expect(
      putObject.mock.calls.every(([key]) =>
        String(key).startsWith('uploads/user-2/imports/imp-1/'),
      ),
    ).toBe(true);
    expect(finalPayload().photoStatus).toBe('done');
  });

  it('does not download or mutate when the immutable Team scope differs', async () => {
    currentRow = { ...ARGENPROP_ROW, orgId: 'org-other' };
    const imageFetch = vi.fn(async () => imageResponse());
    const putObject = vi.fn().mockResolvedValue(undefined);

    await processImportPhotos(JOB, { imageFetch, putObject });

    expect(imageFetch).not.toHaveBeenCalled();
    expect(putObject).not.toHaveBeenCalled();
    expect(setCalls).toHaveLength(0);
  });

  it('reconciles a claimed Personal job to the same owner Team for every persisted photo write', async () => {
    currentRow = { ...ARGENPROP_ROW, orgId: 'org-transitioned' };
    const personalJob = { ...JOB, orgId: null };
    const imageFetch = vi.fn(async () => imageResponse());
    const putObject = vi.fn().mockResolvedValue(undefined);

    await processImportPhotos(personalJob, { imageFetch, putObject });

    expect(putObject).toHaveBeenCalledTimes(2);
    expect(finalPayload().photoStatus).toBe('done');
  });
});

describe('processImportPhotos — WAF block triggers context.dev fallback', () => {
  it('skips the empty 200s, then downloads the hosted CDN copies', async () => {
    // Direct argenprop fetches are WAF-blocked (empty 200 text/html); the
    // context.dev CDN copies download as real images.
    const imageFetch = vi.fn(async (url: string) =>
      url.includes('cdn.context.dev') ? imageResponse() : wafBlockedResponse(),
    );
    const putObject = vi.fn().mockResolvedValue(undefined);
    const fetchHostedImages = vi.fn().mockResolvedValue([
      {
        src: 'https://www.argenprop.com/static-content/1.jpg',
        hostedUrl: 'https://cdn.context.dev/a.jpg',
        mimetype: 'image/jpeg',
      },
      {
        src: 'https://www.argenprop.com/static-content/2.jpg',
        hostedUrl: 'https://cdn.context.dev/b.jpg',
        mimetype: 'image/jpeg',
      },
    ]);

    await processImportPhotos(JOB, {
      imageFetch,
      putObject,
      fetchHostedImages,
    });

    // Fallback called with the page URL, the source CDN domains, AND the
    // source photo-path hint.
    expect(fetchHostedImages).toHaveBeenCalledWith(
      'https://www.argenprop.com/casa--123',
      ['argenprop.com'],
      ['/static-content/'],
    );
    // The empty argenprop 200s are NEVER stored — only the 2 hosted copies.
    expect(putObject).toHaveBeenCalledTimes(2);
    const stored = putObject.mock.calls.map((c) => c[0] as string);
    expect(
      stored.every((k) => k.startsWith('uploads/user-1/imports/imp-1/')),
    ).toBe(true);

    const fp = finalPayload();
    expect(fp.photoStatus).toBe('done');
    expect(fp.downloadedPhotos).toEqual([
      expect.objectContaining({
        sourceUrl: 'https://www.argenprop.com/static-content/1.jpg',
      }),
      expect.objectContaining({
        sourceUrl: 'https://www.argenprop.com/static-content/2.jpg',
      }),
    ]);
  });

  it('skips when photoStatus is already done unless force is set (JOB-02)', async () => {
    currentRow = {
      ...ARGENPROP_ROW,
      payload: {
        ...ARGENPROP_ROW.payload,
        photoStatus: 'done',
        downloadedPhotos: [
          { sourceUrl: 'https://x/1.jpg', r2Key: 'already/there.jpg' },
        ],
      },
    };
    const imageFetch = vi.fn(async () => imageResponse());
    const putObject = vi.fn(async () => undefined);
    await processImportPhotos(JOB, { imageFetch, putObject });
    expect(imageFetch).not.toHaveBeenCalled();
    expect(putObject).not.toHaveBeenCalled();
    expect(setCalls).toHaveLength(0);
  });

  it('re-downloads when force=true even if photoStatus is done', async () => {
    currentRow = {
      ...ARGENPROP_ROW,
      payload: {
        ...ARGENPROP_ROW.payload,
        photoStatus: 'done',
        downloadedPhotos: [
          { sourceUrl: 'https://x/1.jpg', r2Key: 'already/there.jpg' },
        ],
      },
    };
    const imageFetch = vi.fn(async () => imageResponse());
    const putObject = vi.fn(async () => undefined);
    await processImportPhotos(
      { ...JOB, force: true },
      { imageFetch, putObject },
    );
    expect(imageFetch).toHaveBeenCalled();
    expect(putObject).toHaveBeenCalled();
  });

  it('ends in photoStatus=failed (not a 0-byte success) when the fallback also yields nothing', async () => {
    const imageFetch = vi.fn(async () => wafBlockedResponse());
    const putObject = vi.fn().mockResolvedValue(undefined);
    const fetchHostedImages = vi.fn().mockResolvedValue([]); // e.g. no API key / no photos

    await processImportPhotos(JOB, {
      imageFetch,
      putObject,
      fetchHostedImages,
    });

    expect(putObject).not.toHaveBeenCalled();
    const fp = finalPayload();
    expect(fp.photoStatus).toBe('failed');
    expect(fp.downloadedPhotos).toHaveLength(0);
  });

  it('PIPE-11: emails the agent when zero photos download (job still completes)', async () => {
    // Every direct download + context.dev fallback yields nothing. The job
    // persists photoStatus=failed and COMPLETES (retrying would re-hit the same
    // blocked URLs) — so the failed-handler email never runs. Notify inline.
    const imageFetch = vi.fn(async () => wafBlockedResponse());
    const putObject = vi.fn().mockResolvedValue(undefined);
    const fetchHostedImages = vi.fn().mockResolvedValue([]);

    await expect(
      processImportPhotos(JOB, { imageFetch, putObject, fetchHostedImages }),
    ).resolves.toBeUndefined();

    expect(notifyImportFailed).toHaveBeenCalledTimes(1);
    expect(notifyImportFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'agent@example.com',
        locale: 'es-AR',
        sourceUrl: 'https://www.argenprop.com/casa--123',
      }),
    );
    expect(finalPayload().photoStatus).toBe('failed');
  });

  it('does not email the agent when at least one photo lands', async () => {
    const imageFetch = vi.fn(async () => imageResponse());
    const putObject = vi.fn().mockResolvedValue(undefined);
    await processImportPhotos(JOB, { imageFetch, putObject });
    expect(notifyImportFailed).not.toHaveBeenCalled();
    expect(finalPayload().photoStatus).toBe('done');
  });
});
