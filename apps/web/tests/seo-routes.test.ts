import { describe, it, expect, vi } from 'vitest';

// @/env parses process.env ONCE at import; vitest singleFork + tests/_setup.ts does NOT set APP_URL,
// so setting process.env.APP_URL here would be too late. robots/llms.txt/pricing.md read env.APP_URL
// directly, so mock the env module.
vi.mock('@/env', () => ({ env: { APP_URL: 'https://example.com' } }));

// sitemap.ts imports @reeltor/db which calls postgres() at module load time, trying to establish
// a connection. Since the sitemap test only exercises the pure buildSitemapEntries helper (no DB
// calls), we stub out the db client + schema symbols that sitemap.ts imports at the top level.
vi.mock('@reeltor/db', () => ({
  db: {
    delete: () => ({
      where: () => ({
        returning: async () => [],
      }),
    }),
  },
  // users is imported by tests/_setup.ts afterAll teardown via dynamic import;
  // without this stub the singleFork teardown throws "No 'users' export defined".
  getSettings: async () => ({}),
  users: { email: 'users.email' },
  agentProfile: { slug: 'agentProfile.slug', updatedAt: 'agentProfile.updatedAt' },
  listings: {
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
  },
  eq: () => undefined,
  and: () => undefined,
}));

describe('robots', () => {
  it('allows AI search bots and blocks Bytespider, restating private disallows', async () => {
    // Wave 13: MetadataRoute.robots.ts was replaced by a plain-text
    // /robots.txt route so we can advertise /llms.txt comments. Assert the
    // same crawl policy against the generated body.
    const { buildRobotsTxt } = await import('../src/lib/robots-txt');
    const body = buildRobotsTxt({ baseUrl: 'https://example.com' });
    expect(body).toContain('User-agent: GPTBot');
    expect(body).toContain('User-agent: PerplexityBot');
    expect(body).toContain('User-agent: ClaudeBot');
    expect(body).toMatch(/User-agent: Bytespider\nDisallow: \//);
    expect(body).toContain('Disallow: /*/app/');
    expect(body).toContain('Sitemap: https://example.com/sitemap.xml');
    expect(body).toContain('https://example.com/llms.txt');
  });
});

describe('llms.txt', () => {
  it('returns markdown with product links', async () => {
    const { GET } = await import('../src/app/llms.txt/route');
    const res = await GET(new Request('https://example.com/llms.txt') as any);
    expect(res.headers.get('content-type')).toMatch(/text\/markdown/);
    const body = await res.text();
    expect(body).toContain('# Realtor');
  });
});

describe('sitemap entries', () => {
  it('emits x-default, lastModified, storefront + /p + /v', async () => {
    const { buildSitemapEntries } = await import('../src/app/sitemap');
    const entries = buildSitemapEntries({
      base: 'https://example.com',
      agents: [{ slug: 'jane', updatedAt: new Date('2026-06-01'), displayName: 'jane', contactEnabled: true, publicListingCount: 1 }],
      listingRows: [
        {
          agentSlug: 'jane',
          listingSlug: 'sunny-2br',
          publicSlug: 'ab12cd',
          status: 'active',
          isPublished: true,
          isSample: false,
          isDemo: false,
          updatedAt: new Date('2026-06-02'),
        },
      ],
      videoRows: [{ slug: 'vid9', updatedAt: new Date('2026-06-03'), listingStatus: 'active', listingIsPublished: true, listingIsSample: false, listingIsDemo: false }],
    });
    expect(entries.some((e) => e.url.endsWith('/u/jane'))).toBe(true);
    // Only the canonical /p/ URL ships; the /u/.../listings/ alias would split
    // crawl budget and ranking signals.
    expect(entries.some((e) => e.url.includes('/u/jane/listings/sunny-2br'))).toBe(false);
    expect(entries.some((e) => e.url.includes('/p/ab12cd'))).toBe(true);
    expect(entries.some((e) => e.url.includes('/v/vid9'))).toBe(true);
    const p = entries.find((e) => e.url.includes('/p/ab12cd'));
    expect(p?.alternates?.languages?.['x-default']).toBe('https://example.com/es-AR/p/ab12cd');
  });
});

// ── Step 4 (3.3): sitemap invariants — draft/held/sample exclusion, lastModified, host ───
describe('sitemap invariants (Step 4 — 3.3)', () => {
  // isPublishable allows: active, pending, sold, rented.
  // Non-publishable statuses: draft, held (and anything else).
  const NON_PUBLISHABLE_STATUSES = ['draft', 'held', 'archived'];

  it('excludes draft listings from sitemap URLs', async () => {
    const { buildSitemapEntries } = await import('../src/app/sitemap');
    const entries = buildSitemapEntries({
      base: 'https://example.com',
      agents: [],
      listingRows: [
        {
          agentSlug: 'jane',
          listingSlug: 'draft-listing',
          publicSlug: 'draftpub',
          status: 'draft',
          isPublished: true,
          isSample: false,
          isDemo: false,
          updatedAt: new Date('2026-06-01'),
        },
      ],
      videoRows: [],
    });
    const urls = entries.map((e) => e.url);
    expect(urls.some((u) => u.includes('draft-listing'))).toBe(false);
    expect(urls.some((u) => u.includes('draftpub'))).toBe(false);
  });

  it('excludes held listings from sitemap URLs', async () => {
    const { buildSitemapEntries } = await import('../src/app/sitemap');
    const entries = buildSitemapEntries({
      base: 'https://example.com',
      agents: [],
      listingRows: [
        {
          agentSlug: 'jane',
          listingSlug: 'held-listing',
          publicSlug: 'heldpub',
          status: 'held',
          isPublished: true,
          isSample: false,
          isDemo: false,
          updatedAt: new Date('2026-06-01'),
        },
      ],
      videoRows: [],
    });
    const urls = entries.map((e) => e.url);
    expect(urls.some((u) => u.includes('held-listing'))).toBe(false);
    expect(urls.some((u) => u.includes('heldpub'))).toBe(false);
  });

  it('excludes isSample=true listings even when status is active', async () => {
    const { buildSitemapEntries } = await import('../src/app/sitemap');
    const entries = buildSitemapEntries({
      base: 'https://example.com',
      agents: [],
      listingRows: [
        {
          agentSlug: 'jane',
          listingSlug: 'onboarding-sample',
          publicSlug: 'samplepub',
          status: 'active',
          isPublished: true,
          isSample: true,
          isDemo: false,
          updatedAt: new Date('2026-06-01'),
        },
      ],
      videoRows: [],
    });
    const urls = entries.map((e) => e.url);
    expect(urls.some((u) => u.includes('onboarding-sample'))).toBe(false);
    expect(urls.some((u) => u.includes('samplepub'))).toBe(false);
  });

  it('includes all publishable statuses (active, pending, sold, rented) in sitemap', async () => {
    const { buildSitemapEntries } = await import('../src/app/sitemap');
    const publishableStatuses = ['active', 'pending', 'sold', 'rented'] as const;
    const entries = buildSitemapEntries({
      base: 'https://example.com',
      agents: [],
      listingRows: publishableStatuses.map((status, i) => ({
        agentSlug: 'jane',
        listingSlug: `listing-${status}`,
        publicSlug: `pub-${status}`,
        status,
        isPublished: true,
        isSample: false,
        isDemo: false,
        updatedAt: new Date('2026-06-01'),
      })),
      videoRows: [],
    });
    const urls = entries.map((e) => e.url);
    for (const status of publishableStatuses) {
      expect(urls.some((u) => u.endsWith(`/p/pub-${status}`)), `status=${status} should be included`).toBe(true);
    }
  });

  it('dynamic entries (profile, /p, /v) all have lastModified defined', async () => {
    const { buildSitemapEntries } = await import('../src/app/sitemap');
    const entries = buildSitemapEntries({
      base: 'https://example.com',
      agents: [{ slug: 'jane', updatedAt: new Date('2026-06-01'), displayName: 'jane', contactEnabled: true, publicListingCount: 1 }],
      listingRows: [
        {
          agentSlug: 'jane',
          listingSlug: 'sunny-2br',
          publicSlug: 'ab12cd',
          status: 'active',
          isPublished: true,
          isSample: false,
          isDemo: false,
          updatedAt: new Date('2026-06-02'),
        },
      ],
      videoRows: [{ slug: 'vid9', updatedAt: new Date('2026-06-03'), listingStatus: 'active', listingIsPublished: true, listingIsSample: false, listingIsDemo: false }],
    });

    // Identify dynamic entries (not static marketing pages).
    const dynamicEntries = entries.filter(
      (e) =>
        e.url.includes('/u/') ||
        e.url.includes('/p/') ||
        e.url.includes('/v/'),
    );

    expect(dynamicEntries.length).toBeGreaterThan(0);
    for (const entry of dynamicEntries) {
      expect(
        entry.lastModified,
        `entry ${entry.url} should have lastModified defined`,
      ).toBeDefined();
    }
  });

  it('all entry URLs are absolute on the same single host', async () => {
    const { buildSitemapEntries } = await import('../src/app/sitemap');
    const entries = buildSitemapEntries({
      base: 'https://example.com',
      agents: [{ slug: 'jane', updatedAt: new Date('2026-06-01'), displayName: 'jane', contactEnabled: true, publicListingCount: 1 }],
      listingRows: [
        {
          agentSlug: 'jane',
          listingSlug: 'sunny-2br',
          publicSlug: 'ab12cd',
          status: 'active',
          isPublished: true,
          isSample: false,
          isDemo: false,
          updatedAt: new Date('2026-06-02'),
        },
      ],
      videoRows: [{ slug: 'vid9', updatedAt: new Date('2026-06-03'), listingStatus: 'active', listingIsPublished: true, listingIsSample: false, listingIsDemo: false }],
    });

    const expectedHost = 'example.com';
    for (const entry of entries) {
      expect(entry.url, `${entry.url} should start with https://`).toMatch(/^https:\/\//);
      const parsed = new URL(entry.url);
      expect(parsed.hostname, `${entry.url} host should be ${expectedHost}`).toBe(expectedHost);
    }
  });

  it('all dynamic entries have alternates.languages[x-default]', async () => {
    const { buildSitemapEntries } = await import('../src/app/sitemap');
    const entries = buildSitemapEntries({
      base: 'https://example.com',
      agents: [{ slug: 'jane', updatedAt: new Date('2026-06-01'), displayName: 'jane', contactEnabled: true, publicListingCount: 1 }],
      listingRows: [
        {
          agentSlug: 'jane',
          listingSlug: 'sunny-2br',
          publicSlug: 'ab12cd',
          status: 'active',
          isPublished: true,
          isSample: false,
          isDemo: false,
          updatedAt: new Date('2026-06-02'),
        },
      ],
      videoRows: [{ slug: 'vid9', updatedAt: new Date('2026-06-03'), listingStatus: 'active', listingIsPublished: true, listingIsSample: false, listingIsDemo: false }],
    });

    // Dynamic entries include profile, /p, /v and storefront paths.
    const dynamicEntries = entries.filter(
      (e) =>
        e.url.includes('/u/') ||
        e.url.includes('/p/') ||
        e.url.includes('/v/'),
    );

    expect(dynamicEntries.length).toBeGreaterThan(0);
    for (const entry of dynamicEntries) {
      expect(
        entry.alternates?.languages?.['x-default'],
        `entry ${entry.url} should have alternates.languages['x-default']`,
      ).toBeDefined();
    }
  });

  it('mixed input: only publishable non-sample listings appear, samples and drafts excluded', async () => {
    const { buildSitemapEntries } = await import('../src/app/sitemap');
    const entries = buildSitemapEntries({
      base: 'https://example.com',
      agents: [{ slug: 'jane', updatedAt: new Date('2026-06-01'), displayName: 'jane', contactEnabled: true, publicListingCount: 1 }],
      listingRows: [
        // Should appear.
        {
          agentSlug: 'jane',
          listingSlug: 'good-active',
          publicSlug: 'good-pub',
          status: 'active',
          isPublished: true,
          isSample: false,
          isDemo: false,
          updatedAt: new Date('2026-06-01'),
        },
        // Must NOT appear — draft.
        {
          agentSlug: 'jane',
          listingSlug: 'bad-draft',
          publicSlug: 'draft-pub',
          status: 'draft',
          isPublished: true,
          isSample: false,
          isDemo: false,
          updatedAt: new Date('2026-06-01'),
        },
        // Must NOT appear — held.
        {
          agentSlug: 'jane',
          listingSlug: 'bad-held',
          publicSlug: 'held-pub',
          status: 'held',
          isPublished: true,
          isSample: false,
          isDemo: false,
          updatedAt: new Date('2026-06-01'),
        },
        // Must NOT appear — sample even though active.
        {
          agentSlug: 'jane',
          listingSlug: 'bad-sample',
          publicSlug: 'sample-pub',
          status: 'active',
          isPublished: true,
          isSample: true,
          isDemo: false,
          updatedAt: new Date('2026-06-01'),
        },
      ],
      videoRows: [],
    });

    const urls = entries.map((e) => e.url);

    // The good listing must appear.
    expect(urls.some((u) => u.endsWith('/p/good-pub'))).toBe(true);

    // None of the excluded listings must appear anywhere in URLs.
    expect(urls.some((u) => u.includes('bad-draft') || u.includes('draft-pub'))).toBe(false);
    expect(urls.some((u) => u.includes('bad-held') || u.includes('held-pub'))).toBe(false);
    expect(urls.some((u) => u.includes('bad-sample') || u.includes('sample-pub'))).toBe(false);
  });

  // H2/M1 twin-surface: /v now 404s a video whose linked listing is
  // draft/held/sample. The sitemap must not advertise those /v URLs (soft-404 +
  // wasted crawl budget). Videos with NO linked listing have nothing to gate on
  // and stay in the sitemap.
  it('excludes /v URLs whose linked listing is non-publishable or sample, keeps publishable + listing-less videos', async () => {
    const { buildSitemapEntries } = await import('../src/app/sitemap');
    const entries = buildSitemapEntries({
      base: 'https://example.com',
      agents: [],
      listingRows: [],
      videoRows: [
        // Keep — linked listing is active (publishable, non-sample).
        {
          slug: 'vid-active',
          updatedAt: new Date('2026-06-03'),
          listingStatus: 'active',
          listingIsPublished: true,
          listingIsSample: false,
          listingIsDemo: false,
        },
        // Drop — linked listing is a draft.
        {
          slug: 'vid-draft',
          updatedAt: new Date('2026-06-03'),
          listingStatus: 'draft',
          listingIsPublished: true,
          listingIsSample: false,
          listingIsDemo: false,
        },
        // Drop — linked listing is held.
        {
          slug: 'vid-held',
          updatedAt: new Date('2026-06-03'),
          listingStatus: 'held',
          listingIsPublished: true,
          listingIsSample: false,
          listingIsDemo: false,
        },
        // Drop — linked listing is the onboarding sample even though active.
        {
          slug: 'vid-sample',
          updatedAt: new Date('2026-06-03'),
          listingStatus: 'active',
          listingIsPublished: true,
          listingIsSample: true,
          listingIsDemo: false,
        },
        // Drop — deleted listing (listingId SET NULL).
        {
          slug: 'vid-orphan',
          updatedAt: new Date('2026-06-03'),
          listingStatus: null,
          listingIsPublished: null,
          listingIsSample: null,
          listingIsDemo: null,
        },
      ],
    });

    const urls = entries.map((e) => e.url);
    expect(urls.some((u) => u.includes('/v/vid-active'))).toBe(true);
    expect(urls.some((u) => u.includes('/v/vid-orphan'))).toBe(false);
    expect(urls.some((u) => u.includes('/v/vid-draft'))).toBe(false);
    expect(urls.some((u) => u.includes('/v/vid-held'))).toBe(false);
    expect(urls.some((u) => u.includes('/v/vid-sample'))).toBe(false);
  });
});

// ── L3: every emitted lastModified must serialise to valid W3C/ISO-8601 ───────
// The /v query selected `sql<Date>COALESCE(completedAt, createdAt)`, which
// bypasses Drizzle's timestamp→Date coercion and returns node-postgres' raw
// string ('2026-06-02 20:15:43.738+00'). Next serialises that verbatim into
// the sitemap — invalid vs the '...Z' ISO that column-selected Date entries
// produce. buildSitemapEntries must coerce whatever it receives into a Date so
// every lastModified serialises to a valid ISO-8601 timestamp.
describe('sitemap lastModified is valid ISO-8601 (L3)', () => {
  // W3C Datetime / ISO 8601: has a 'T' separator and a UTC 'Z' or ±HH:MM offset.
  const ISO_8601 = /T.*(Z|[+-]\d{2}:?\d{2})$/;

  // Normalise a Date | string lastModified to the string Next would emit.
  const toEmitted = (lm: unknown): string => (lm instanceof Date ? lm.toISOString() : String(lm));

  it('emits valid ISO-8601 lastModified for /v entries even from a raw postgres string', async () => {
    const { buildSitemapEntries } = await import('../src/app/sitemap');
    // The exact runtime payload of `sql<Date>COALESCE(...)`: a raw node-postgres
    // timestamp string (space separator, '+00' offset) — NOT an ISO Date. The
    // TS type claims Date, so we cast through unknown to model production.
    const rawPgTimestamp = '2026-06-02 20:15:43.738+00' as unknown as Date;
    const entries = buildSitemapEntries({
      base: 'https://example.com',
      agents: [],
      listingRows: [],
      videoRows: [
        {
          slug: 'vid9',
          updatedAt: rawPgTimestamp,
          listingStatus: 'active',
          listingIsPublished: true,
          listingIsSample: false,
          listingIsDemo: false,
        },
      ],
    });
    const v = entries.find((e) => e.url.includes('/v/vid9'));
    expect(v?.lastModified).toBeDefined();
    expect(toEmitted(v?.lastModified)).toMatch(ISO_8601);
  });

  it('every emitted lastModified (agent/p/v) is valid ISO-8601', async () => {
    const { buildSitemapEntries } = await import('../src/app/sitemap');
    const entries = buildSitemapEntries({
      base: 'https://example.com',
      agents: [{ slug: 'jane', updatedAt: new Date('2026-06-01'), displayName: 'jane', contactEnabled: true, publicListingCount: 1 }],
      listingRows: [
        {
          agentSlug: 'jane',
          listingSlug: 'sunny-2br',
          publicSlug: 'ab12cd',
          status: 'active',
          isPublished: true,
          isSample: false,
          isDemo: false,
          updatedAt: new Date('2026-06-02'),
        },
      ],
      // Raw postgres string again — the production /v payload.
      videoRows: [
        {
          slug: 'vid9',
          updatedAt: '2026-06-03 11:22:33.444+00' as unknown as Date,
          listingStatus: null,
          listingIsPublished: null,
          listingIsSample: null,
          listingIsDemo: null,
        },
      ],
    });
    const withLastMod = entries.filter((e) => e.lastModified != null);
    expect(withLastMod.length).toBeGreaterThan(0);
    for (const entry of withLastMod) {
      expect(toEmitted(entry.lastModified), `entry ${entry.url} lastModified must be ISO-8601`).toMatch(ISO_8601);
    }
  });
});


describe('incomplete public profiles SEO', () => {
  it('excludes incomplete agent profiles from the sitemap', async () => {
    const { buildSitemapEntries } = await import('../src/app/sitemap');
    const entries = buildSitemapEntries({
      base: 'https://example.com',
      agents: [
        {
          slug: 'empty-agent',
          updatedAt: new Date('2026-06-01'),
          displayName: 'Empty',
          contactEnabled: false,
          publicListingCount: 0,
        },
        {
          slug: 'complete-agent',
          updatedAt: new Date('2026-06-01'),
          displayName: 'Complete',
          contactEnabled: true,
          publicListingCount: 2,
        },
      ],
      listingRows: [],
      videoRows: [],
    });
    expect(entries.some((e) => e.url.includes('/u/empty-agent'))).toBe(false);
    expect(entries.some((e) => e.url.includes('/u/complete-agent'))).toBe(true);
  });
});
