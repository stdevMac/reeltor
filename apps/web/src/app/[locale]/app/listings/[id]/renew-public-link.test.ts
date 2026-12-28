import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { agentProfile, db, listings, users, videos } from '@reeltor/db';
import { getListingByPublicSlug } from '@reeltor/listings';
import { revalidatePath } from 'next/cache';

const session = vi.hoisted(() => ({ id: '', viewer: false }));
vi.mock('@/lib/ensure-user', () => ({ ensureUser: async () => ({ id: session.id }) }));
vi.mock('@/lib/indexnow', () => ({ notifyIndexNowPaths: async () => {} }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock('@/lib/org-context', async (original) => {
  const actual = await original<typeof import('@/lib/org-context')>();
  return {
    ...actual,
    assertNotViewer: async () => {
      if (session.viewer) throw new actual.ViewerReadOnlyError();
    },
  };
});

import { renewPublicLinkAction } from './_actions';

async function clear() {
  await db.delete(listings);
  await db.delete(agentProfile);
  await db.delete(users);
}

async function seed(over: Partial<typeof listings.$inferInsert> = {}) {
  const [user] = await db
    .insert(users)
    .values({ email: `${crypto.randomUUID()}@test.local` })
    .returning();
  await db.insert(agentProfile).values({ userId: user!.id, slug: 'ana', displayName: 'Ana' });
  const [listing] = await db
    .insert(listings)
    .values({
      userId: user!.id,
      slug: 'arce-950',
      publicSlug: 'arce-950',
      addressFull: 'Arce 950',
      neighborhood: 'Palermo',
      propertyType: 'apartment',
      market: 'AR',
      status: 'active',
      isPublished: true,
      ...over,
    })
    .returning();
  session.id = user!.id;
  return listing!.id;
}

const publicSlug = async (id: string) =>
  (await db.select().from(listings).where(eq(listings.id, id)))[0]!.publicSlug;

beforeEach(async () => {
  await clear();
  session.viewer = false;
  vi.mocked(revalidatePath).mockClear();
});
afterAll(clear);

describe('renewPublicLinkAction', () => {
  it('makes a new link and drops the old page in every language', async () => {
    const id = await seed();
    await renewPublicLinkAction('en', id);
    expect(await publicSlug(id)).toBe('departamento-en-palermo');
    expect(await getListingByPublicSlug('arce-950')).toBeNull();
    const paths = vi.mocked(revalidatePath).mock.calls.map(([path]) => path);
    for (const locale of ['en', 'es-AR', 'pt-BR']) {
      expect(paths).toContain(`/${locale}/p/arce-950`);
      expect(paths).toContain(`/${locale}/p/departamento-en-palermo`);
      expect(paths).toContain(`/${locale}/u/ana/listings/arce-950`);
    }
  });

  it('replaces every video link that is not random, whatever it says', async () => {
    const id = await seed({ publicSlug: 'departamento-en-palermo', slug: 'departamento-en-palermo' });
    const video = (slug: string) => ({
      userId: session.id,
      listingId: id,
      inputType: 'upload' as const,
      publicSlug: slug,
    });
    await db
      .insert(videos)
      .values([video('arce-950-0123456789abcdef'), video('av-c-rdoba-1234-0123456789abcdef'), video('video-0123456789abcdef')]);
    await renewPublicLinkAction('en', id);
    expect(await publicSlug(id)).toBe('departamento-en-palermo');
    const slugs = (await db.select().from(videos)).map((v) => v.publicSlug!);
    expect(slugs).toHaveLength(3);
    expect(slugs).toContain('video-0123456789abcdef');
    for (const slug of slugs) expect(slug).toMatch(/^video-[0-9a-f]{16}$/);
    const paths = vi.mocked(revalidatePath).mock.calls.map(([path]) => path);
    expect(paths).toContain('/es-AR/v/arce-950-0123456789abcdef');
    expect(paths).toContain('/es-AR/v/av-c-rdoba-1234-0123456789abcdef');
    for (const slug of slugs) expect(paths).toContain(`/es-AR/v/${slug}`);
  });

  it('changes nothing for a viewer, a stranger or a sample', async () => {
    const id = await seed();
    session.viewer = true;
    await expect(renewPublicLinkAction('en', id)).rejects.toThrow('viewer_read_only');
    session.viewer = false;
    const [stranger] = await db
      .insert(users)
      .values({ email: `${crypto.randomUUID()}@test.local` })
      .returning();
    session.id = stranger!.id;
    await renewPublicLinkAction('en', id);
    expect(await publicSlug(id)).toBe('arce-950');
    await clear();
    const sample = await seed({ isSample: true });
    await expect(renewPublicLinkAction('en', sample)).rejects.toThrow('sample_read_only');
    expect(await publicSlug(sample)).toBe('arce-950');
  });
});
