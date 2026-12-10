import { describe, it, expect, afterEach } from 'vitest';
import { db, users, listings, videos } from '@reeltor/db';
import { eq } from 'drizzle-orm';
import { getReadyVideoForListingInLanguage } from '../src/services';

const EMAIL = 'video-lang@reeltor.local';

async function seedListingWithVideos(langs: (string | null)[]) {
  const [u] = await db.insert(users).values({ email: EMAIL }).returning();
  const [l] = await db
    .insert(listings)
    .values({ userId: u!.id, slug: 'vl-listing', status: 'active', addressFull: 'Test St 1' })
    .returning();
  for (const lang of langs) {
    await db.insert(videos).values({
      userId: u!.id,
      listingId: l!.id,
      language: lang,
      status: 'ready',
      inputType: 'url',
      outputMasterR2Key: `seed/${lang ?? 'none'}.mp4`,
      completedAt: new Date(),
    });
  }
  return l!.id;
}

afterEach(async () => {
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.email, EMAIL));
  if (u) await db.delete(users).where(eq(users.id, u.id));
});

describe('getReadyVideoForListingInLanguage', () => {
  it('returns the video whose language matches the locale', async () => {
    const id = await seedListingWithVideos(['es', 'en', 'pt']);
    const v = await getReadyVideoForListingInLanguage(id, 'en');
    expect(v?.masterR2Key).toBe('seed/en.mp4');
  });

  it('falls back to es when the requested locale has no video', async () => {
    const id = await seedListingWithVideos(['es', 'en']);
    const v = await getReadyVideoForListingInLanguage(id, 'pt');
    expect(v?.masterR2Key).toBe('seed/es.mp4');
  });

  it('falls back to the newest ready video when neither locale nor es exists', async () => {
    const id = await seedListingWithVideos(['en']);
    const v = await getReadyVideoForListingInLanguage(id, 'pt');
    expect(v?.masterR2Key).toBe('seed/en.mp4');
  });

  it('returns null when the listing has no ready video', async () => {
    const [u] = await db.insert(users).values({ email: EMAIL }).returning();
    const [l] = await db
      .insert(listings)
      .values({ userId: u!.id, slug: 'vl-empty', status: 'active', addressFull: 'Test St 1' })
      .returning();
    expect(await getReadyVideoForListingInLanguage(l!.id, 'es')).toBeNull();
  });
});
