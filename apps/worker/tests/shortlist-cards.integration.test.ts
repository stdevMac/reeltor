/** Every carousel card links to a public page that opens. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { FakeTransport } from '@reeltor/messaging';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

vi.mock('@reeltor/storage-notify/r2', async (original) => ({
  ...(await original<object>()),
  channelMediaUrl: async (key: string) => `https://files.test/${key}`,
}));

const userId = randomUUID();
let dbm: typeof import('@reeltor/db');
let composition: typeof import('../src/messaging/composition');
let service: typeof import('@reeltor/listings');

beforeAll(async () => {
  const globals = globalThis as { __reeltorDb__?: unknown; __reeltorPgClient__?: unknown };
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  vi.resetModules();
  dbm = await import('@reeltor/db');
  composition = await import('../src/messaging/composition');
  service = await import('@reeltor/listings');
  await dbm.db.insert(dbm.users).values({ id: userId, email: `${userId}@test.local` });
  await dbm.db.insert(dbm.agentProfile).values({
    userId,
    slug: `cards-${userId}`,
    displayName: 'Caro',
    interactiveCarouselEnabled: true,
  });
});

afterAll(async () => {
  await dbm.db.delete(dbm.users).where(eq(dbm.users.id, userId));
});

it('skips listings without a public page and links the rest by public slug', async () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
  const base = { userId, addressFull: 'Calle 1', status: 'active' as const };
  const rows = await dbm.db
    .insert(dbm.listings)
    .values([
      { ...base, slug: 'draft', publicSlug: `draft-${userId}`, isPublished: false, createdAt: at(1) },
      { ...base, slug: 'open', publicSlug: `open-${userId}`, isPublished: true, createdAt: at(2) },
    ])
    .returning();
  await dbm.db.insert(dbm.listingPhotos).values(
    rows.map((l) => ({
      listingId: l.id,
      userId,
      r2Key: `${l.slug}.jpg`,
      orderIndex: 0,
      isPublic: true,
    })),
  );
  const engine = composition.buildAgentEngine({
    userId,
    agentLocale: 'es-AR',
    agentWorkOwnJid: '5491100000001@s.whatsapp.net',
    agentPersonalJid: '5491100000002@s.whatsapp.net',
    transport: new FakeTransport({ ownJid: '5491100000001@s.whatsapp.net' }),
    llm: null,
    appUrl: 'https://app.test/',
  });
  const { opts } = engine as unknown as {
    opts: import('../src/messaging/engine').EngineOptions;
  };
  const cards = await opts.resolveShortlistCards!('b@s.whatsapp.net', 1, 'pt');
  expect(cards.map((c) => c.ctaUrl)).toEqual([`https://app.test/pt-BR/p/open-${userId}`]);
  expect(await service.getListingByPublicSlug(`open-${userId}`)).not.toBeNull();
});
