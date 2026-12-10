import { describe, it, expect } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/client';
import { listingImports, users } from '../src/schema';

const rnd = () => Math.random().toString(36).slice(2, 10);

async function seedUser(): Promise<{ id: string }> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed user failed');
  return u;
}

describe('listing_imports.source_kind', () => {
  it('defaults to url for rows that do not set it (backward compatible)', async () => {
    const user = await seedUser();
    const [row] = await db
      .insert(listingImports)
      .values({ userId: user.id, sourceUrl: 'https://www.vivareal.com.br/imovel/1/', payload: {} })
      .returning();
    expect(row!.sourceKind).toBe('url');
  });

  it('accepts image and rejects anything else', async () => {
    const user = await seedUser();
    const [row] = await db
      .insert(listingImports)
      .values({ userId: user.id, sourceUrl: 'flyer:abc', payload: {}, sourceKind: 'image' })
      .returning();
    expect(row!.sourceKind).toBe('image');

    let rejected: unknown;
    try {
      await db.execute(sql`
        UPDATE listing_imports SET source_kind = 'telepathy' WHERE id = ${row!.id}::uuid
      `);
    } catch (err) {
      rejected = err;
    }
    expect(rejected).toBeTruthy();
    const text = [
      rejected instanceof Error ? rejected.message : String(rejected),
      rejected instanceof Error && rejected.cause instanceof Error
        ? rejected.cause.message
        : '',
    ].join(' ');
    expect(text).toMatch(/listing_imports_source_kind_check|check constraint|Failed query/i);

    await db.delete(listingImports).where(eq(listingImports.id, row!.id));
  });
});
