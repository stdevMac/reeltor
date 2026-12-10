import { describe, it, expect, vi } from 'vitest';

vi.mock('@/env', () => ({ env: { APP_URL: 'https://example.com' } }));

vi.mock('@reeltor/db', () => ({
  db: { delete: vi.fn(() => ({ where: vi.fn(() => ({ returning: vi.fn(async () => []) })) })) },
  users: {},
  agentProfile: { slug: 'agentProfile.slug', updatedAt: 'agentProfile.updatedAt', userId: 'agentProfile.userId' },
  listings: {
    id: 'listings.id',
    slug: 'listings.slug',
    publicSlug: 'listings.publicSlug',
    status: 'listings.status',
    isPublished: 'listings.isPublished',
    isSample: 'listings.isSample',
    isDemo: 'listings.isDemo',
    updatedAt: 'listings.updatedAt',
    userId: 'listings.userId',
  },
  videos: {
    publicSlug: 'videos.publicSlug',
    createdAt: 'videos.createdAt',
    completedAt: 'videos.completedAt',
    status: 'videos.status',
    listingId: 'videos.listingId',
  },
  whatsappSessions: {
    userId: 'whatsappSessions.userId',
    workJid: 'whatsappSessions.workJid',
  },
}));

describe('sitemap excludes isDemo listings', () => {
  const base = 'https://example.com';
  const baseRow = { agentSlug: 'jane', status: 'active' as const, isPublished: true, isSample: false, updatedAt: new Date('2026-06-01') };

  it('omits isDemo listings from /p entries', async () => {
    const { buildSitemapEntries } = await import('@/app/sitemap');
    const entries = buildSitemapEntries({
      base,
      agents: [],
      listingRows: [
        { ...baseRow, listingSlug: 'real-listing', publicSlug: 'real-listing', isDemo: false },
        { ...baseRow, listingSlug: 'demo-listing', publicSlug: 'demo-listing', isDemo: true },
      ],
      videoRows: [],
    });
    const urls = entries.map((e) => e.url);
    expect(urls.some((u) => u.includes('real-listing'))).toBe(true);
    expect(urls.some((u) => u.includes('demo-listing'))).toBe(false);
  });

  it('includes the /demo hub (one entry, all locales in alternates) but no /demo/<slug> detail pages', async () => {
    const { buildSitemapEntries } = await import('@/app/sitemap');
    const entries = buildSitemapEntries({ base, agents: [], listingRows: [], videoRows: [] });
    // The hub is a static localised route: one entry keyed to the default
    // locale (es-AR), with every locale listed in alternates.languages.
    const hub = entries.find((e) => e.url === `${base}/es-AR/demo`);
    expect(hub).toBeTruthy();
    expect(Object.values(hub!.alternates!.languages!)).toContain(`${base}/en/demo`);
    expect(Object.values(hub!.alternates!.languages!)).toContain(`${base}/pt-BR/demo`);
    // No per-listing demo detail page (/demo/<slug>) is ever emitted.
    const urls = entries.map((e) => e.url);
    expect(urls.some((u) => /\/demo\/[^/]+$/.test(u))).toBe(false);
  });

  it('omits the /demo hub when the seeded demo account is unavailable', async () => {
    const { buildSitemapEntries } = await import('@/app/sitemap');
    const entries = buildSitemapEntries({
      base,
      agents: [],
      listingRows: [],
      videoRows: [],
      includeDemoHub: false,
    });
    const urls = entries.map((e) => e.url);
    expect(urls).not.toContain(`${base}/es-AR/demo`);
    expect(urls).not.toContain(`${base}/es-AR/pricing`);
    expect(urls).toContain(`${base}/es-AR/help`);
  });
});
