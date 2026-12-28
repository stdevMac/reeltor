import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { agentProfile, db, ImportCapExceededError, listingImports, users } from '@reeltor/db';
import {
  createImportWithScrapeOutbox,
  createTextImport,
} from './listing-import';

const userIds: string[] = [];

async function seedAgent(): Promise<string> {
  const [user] = await db
    .insert(users)
    .values({ email: `${randomUUID()}@import-reserve.test` })
    .returning();
  userIds.push(user!.id);
  return user!.id;
}

afterAll(async () => {
  await db.delete(users).where(inArray(users.id, userIds));
});

const listing = { title: 'Depto', address: 'Honduras 4800', photos: [], source: 'paste_text' };

describe('import cap reservation', () => {
  it('never lets concurrent imports of any kind exceed the cap', async () => {
    const userId = await seedAgent();
    const attempts = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        i % 2
          ? createTextImport({ userId, listing, maxImports: 3 })
          : createImportWithScrapeOutbox({
              userId,
              url: `https://www.zonaprop.com.ar/propiedades/x-${i}.html`,
              maxImports: 3,
            }),
      ),
    );

    const rejected = attempts.filter((a) => a.status === 'rejected');
    expect(rejected).toHaveLength(7);
    for (const r of rejected) {
      expect(r.reason).toBeInstanceOf(ImportCapExceededError);
    }
    expect(
      await db.select().from(listingImports).where(eq(listingImports.userId, userId)),
    ).toHaveLength(3);
  });

  it('gives the slot back when an import fails', async () => {
    const userId = await seedAgent();
    const first = await createTextImport({ userId, listing, maxImports: 1 });
    await expect(
      createTextImport({ userId, listing, maxImports: 1 }),
    ).rejects.toBeInstanceOf(ImportCapExceededError);

    await db
      .update(listingImports)
      .set({ status: 'failed' })
      .where(eq(listingImports.id, first.id));
    await expect(
      createTextImport({ userId, listing, maxImports: 1 }),
    ).resolves.toBeTruthy();
  });
});

describe('createTextImport', () => {
  it('stores pasted text as a ready import in the agent market', async () => {
    const userId = await seedAgent();
    await db.insert(agentProfile).values({
      userId,
      slug: `paste-${randomUUID()}`,
      displayName: 'Paste',
      market: 'AR',
    });
    const { id } = await createTextImport({ userId, listing });
    const [row] = await db.select().from(listingImports).where(eq(listingImports.id, id));
    expect(row).toMatchObject({
      status: 'succeeded',
      payload: { source: 'paste_text', photos: [], listingMeta: { market: 'AR' } },
    });
  });
});
