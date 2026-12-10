import { beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

type DbModule = typeof import('@reeltor/db');
type ExpandModule = typeof import('../src/expand-import-batch.js');

let dbm: DbModule;
let processExpandImportBatch: ExpandModule['processExpandImportBatch'];

const rnd = () => Math.random().toString(36).slice(2, 10);

const PROFILE = 'https://www.bayut.com/brokers/acme-real-estate-1234';
const HTML = `
<a href="/property/details-7000001.html">A</a>
<a href="/property/details-7000002.html">B</a>
<a href="/brokers/">nav</a>
`;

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
  ({ processExpandImportBatch } = await import('../src/expand-import-batch.js'));
});

async function seedBatch(profileUrl = PROFILE, source = 'bayut') {
  const [u] = await dbm.db
    .insert(dbm.users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed user failed');
  const { id } = await dbm.createImportBatchWithExpandOutbox({
    userId: u.id,
    orgId: null,
    profileUrl,
    source,
  });
  return { userId: u.id, batchId: id };
}

describe('processExpandImportBatch', () => {
  it('crawls the profile and queues one import per listing URL', async () => {
    const { userId, batchId } = await seedBatch();
    const enqueued: string[] = [];

    await processExpandImportBatch(
      { batchId, userId, orgId: null },
      {
        fetchHtml: async () => HTML,
        enqueueScrape: async (data) => {
          enqueued.push(data.url);
        },
      },
    );

    const batch = await dbm.loadImportBatch(batchId, userId, null);
    expect(batch?.status).toBe('queued');
    expect(batch?.queuedCount).toBe(2);
    expect(enqueued).toHaveLength(2);

    const rows = await dbm.db
      .select({ url: dbm.listingImports.sourceUrl })
      .from(dbm.listingImports)
      .where(and(eq(dbm.listingImports.batchId, batchId), isNull(dbm.listingImports.orgId)));
    expect(rows).toHaveLength(2);
    expect(await dbm.listImportBatchItems(batchId)).toHaveLength(2);
  });

  it('marks a portal we do not read yet without pretending it failed to load', async () => {
    const { userId, batchId } = await seedBatch(
      'https://www.olx.com.br/imoveis/agencia/acme',
      'unknown',
    );

    await processExpandImportBatch(
      { batchId, userId, orgId: null },
      {
        fetchHtml: async () => {
          throw new Error('should not fetch an unsupported portal');
        },
      },
    );

    const batch = await dbm.loadImportBatch(batchId, userId, null);
    expect(batch?.status).toBe('failed');
    expect(batch?.failureCode).toBe('unsupported_profile_source');
  });

  it('classifies an anti-bot block with the shared failure taxonomy', async () => {
    const { userId, batchId } = await seedBatch();

    await processExpandImportBatch(
      { batchId, userId, orgId: null },
      {
        fetchHtml: async () => {
          throw new Error('web-unlocker: all providers failed');
        },
      },
    );

    const batch = await dbm.loadImportBatch(batchId, userId, null);
    expect(batch?.failureCode).toBe('blocked_by_portal');
  });

  it('records an empty profile page as no listing data', async () => {
    const { userId, batchId } = await seedBatch();

    await processExpandImportBatch(
      { batchId, userId, orgId: null },
      { fetchHtml: async () => '<p>nothing here</p>' },
    );

    const batch = await dbm.loadImportBatch(batchId, userId, null);
    expect(batch?.failureCode).toBe('no_listing_data');
  });
});
