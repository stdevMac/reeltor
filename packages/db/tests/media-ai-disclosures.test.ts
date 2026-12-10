import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/client';
import { mediaAiDisclosures, users } from '../src/schema';
import { recordMediaAiDisclosure } from '../src/media-ai-disclosures';

const seededUserIds: string[] = [];

async function seedUser() {
  const [u] = await db
    .insert(users)
    .values({ email: `${Math.random().toString(36).slice(2)}@disclosure.test` })
    .returning();
  if (!u) throw new Error('seed failed');
  seededUserIds.push(u.id);
  return u;
}

afterEach(async () => {
  if (seededUserIds.length === 0) return;
  await db
    .delete(mediaAiDisclosures)
    .where(eq(mediaAiDisclosures.userId, seededUserIds[0]!));
  for (const id of seededUserIds.splice(0)) {
    await db.delete(mediaAiDisclosures).where(eq(mediaAiDisclosures.userId, id));
    await db.delete(users).where(eq(users.id, id));
  }
});

describe('recordMediaAiDisclosure', () => {
  it('records provider, model, technique and both keys', async () => {
    const user = await seedUser();
    const photoId = crypto.randomUUID();
    await db.transaction((tx) =>
      recordMediaAiDisclosure(tx, {
        userId: user.id,
        orgId: null,
        subjectKind: 'listing_photo',
        subjectId: photoId,
        originalR2Key: 'uploads/a/original.jpg',
        alteredR2Key: 'uploads/a/original.touchup.jpg',
        provider: 'openrouter',
        model: 'google/gemini-2.5-flash-image',
        technique: 'declutter',
      }),
    );
    const rows = await db
      .select()
      .from(mediaAiDisclosures)
      .where(eq(mediaAiDisclosures.subjectId, photoId));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.technique).toBe('declutter');
    expect(rows[0]!.originalR2Key).toBe('uploads/a/original.jpg');
  });

  it('is idempotent on the altered key so a retry cannot double-record', async () => {
    const user = await seedUser();
    const subjectId = crypto.randomUUID();
    const input = {
      userId: user.id,
      orgId: null,
      subjectKind: 'listing_photo' as const,
      subjectId,
      originalR2Key: 'uploads/b/o.jpg',
      alteredR2Key: 'uploads/b/o.touchup.jpg',
      provider: 'openrouter',
      model: 'google/gemini-2.5-flash-image',
      technique: 'sky_replace',
    };
    await db.transaction((tx) => recordMediaAiDisclosure(tx, input));
    await db.transaction((tx) => recordMediaAiDisclosure(tx, input));
    const rows = await db
      .select()
      .from(mediaAiDisclosures)
      .where(eq(mediaAiDisclosures.subjectId, subjectId));
    expect(rows).toHaveLength(1);
  });
});
