import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  claimOutbox,
  createOrganization,
  db,
  jobOutbox,
  listingImports,
  listingPhotos,
  listings,
  markOutboxPublished,
  organizations,
  orgMembers,
  users,
} from '@reeltor/db';

// Track 05 — URL paste-to-import.
//
// Covers:
//   • detectSource — URL validation (Zonaprop + Bayut + rejects)
//   • importFromUrl — happy path persists a succeeded row
//   • importFromUrl — scraper throws → row written with status='failed'
//   • POST /api/listings/import-from-url — rejects unsupported sources
//   • POST /api/listings/import-from-url — happy + failure round-trip
//   • createImportWithScrapeOutbox — atomic domain+outbox, crash window,
//     duplicate-URL short window

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedUser(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({
      email: `${rnd()}@import-test.local`,
    })
    .returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}

/**
 * Reset fixtures this suite owns, and any leftover Team-assigned rows a prior
 * file may have left behind. Migration 0080's
 * `org_members_no_assigned_team_work` fence rejects deleting an active
 * membership while Team work (listings, imports, …) is still assigned to it —
 * so dependent work goes first, then memberships. Mirrors the order used by
 * photos/route.test.ts and listing-cap.test.ts.
 */
async function resetImportFixtures(): Promise<void> {
  await db.delete(jobOutbox);
  await db.delete(listingImports);
  // Prior suites (e.g. photos/classify's Viewer fence test) can leave a
  // Team-scoped listing + org_members pair; wipe listings before memberships.
  await db.delete(listingPhotos);
  await db.delete(listings);
  await db.update(users).set({ activeOrgId: null });
  await db.delete(orgMembers);
  await db.delete(organizations);
  await db.delete(users);
}

// Mock ensureUser before importing the route. Each test sets `mockUserId`
// to the row it just inserted, so route calls land on the right tenant.
let mockUserId: string | null = null;
vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => {
    if (!mockUserId) throw new Error('unauthenticated');
    const [u] = await db.select().from(users).where(eq(users.id, mockUserId));
    if (!u) throw new Error('unauthenticated');
    return u;
  },
  DEV_BYPASS_ACTIVE: false,
}));

// Mock the pipeline ingest so we don't spin up Playwright in tests.
// The lib's `importFromUrl` accepts a `scrape` dep for the same reason; this
// mock guards the API route which uses the default ingest path.
const mockIngest = vi.fn();
vi.mock('@reeltor/scrapers/ingest', () => ({
  ingest: (input: { sourceUrl?: string }) => mockIngest(input),
}));

// The route best-effort enqueues after the outbox commit; mock the queue so
// the route test doesn't need Redis. Crash-window tests skip this call.
const mockEnqueueScrape = vi.fn(
  async (
    _importId: string,
    _userId: string,
    _orgId: string | null,
    _url: string,
    _opts?: { jobId?: string },
  ) => {},
);
vi.mock('@/lib/scrape-listing-queue', () => ({
  enqueueScrapeListing: (
    importId: string,
    userId: string,
    orgId: string | null,
    url: string,
    opts?: { jobId?: string },
  ) => mockEnqueueScrape(importId, userId, orgId, url, opts),
}));

vi.mock('@/lib/team-access', () => ({
  getAppAccess: async () => ({ hasAccess: true }),
}));

vi.mock('@/lib/import-cap', () => ({
  importCapState: async () => ({ allowed: true, cap: 10, used: 0 }),
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: true, retryAfter: 0 }),
}));

import {
  createImportWithScrapeOutbox,
  detectSource,
  ImportWorkspaceAuthorizationError,
  importFromUrl,
  loadImportForUser,
  normalizeListingImportUrl,
} from '../src/lib/listing-import';

describe('detectSource (Track 05)', () => {
  it('accepts a Zonaprop hostname', async () => {
    await expect(
      detectSource(
        'https://www.zonaprop.com.ar/propiedades/recoleta-2amb-50000.html',
      ),
    ).resolves.toEqual({ source: 'zonaprop' });
  });

  it('accepts a Bayut hostname', async () => {
    await expect(
      detectSource('https://www.bayut.com/property/details-1234.html'),
    ).resolves.toEqual({ source: 'bayut' });
  });

  it('falls back to generic JSON-LD scraper for non-portal brokerage domains', async () => {
    await expect(
      detectSource('https://example.com/whatever'),
    ).resolves.toEqual({ source: 'generic' });
  });

  it('rejects a malformed URL', async () => {
    await expect(detectSource('not a url')).resolves.toBeNull();
  });

  it('rejects non-http(s) protocols', async () => {
    await expect(detectSource('javascript:alert(1)')).resolves.toBeNull();
  });

  it('does not false-positive on a substring like "zonaprop" in the path', async () => {
    await expect(
      detectSource('https://example.com/zonaprop/x'),
    ).resolves.toEqual({ source: 'generic' });
  });
});

describe('normalizeListingImportUrl', () => {
  it('lowercases host, strips hash and trailing slash', () => {
    expect(
      normalizeListingImportUrl(
        'https://WWW.Zonaprop.com.ar/propiedades/x/#section',
      ),
    ).toBe('https://www.zonaprop.com.ar/propiedades/x');
  });
});

describe('createImportWithScrapeOutbox — atomic + crash window', () => {
  beforeEach(async () => {
    await resetImportFixtures();
  });

  it('commits pending import and scrape-listing outbox in one transaction', async () => {
    const userId = await seedUser();
    const now = new Date('2026-07-10T15:00:00Z');
    const url = 'https://www.zonaprop.com.ar/propiedades/recoleta-1.html';
    const created = await createImportWithScrapeOutbox({ userId, url, now });

    expect(created.reused).toBe(false);
    expect(created.normalizedUrl).toBe(url);

    const [imp] = await db
      .select()
      .from(listingImports)
      .where(eq(listingImports.id, created.id));
    expect(imp?.status).toBe('pending');
    expect(imp?.userId).toBe(userId);
    expect(imp?.sourceUrl).toBe(url);

    const outbox = await db.select().from(jobOutbox);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({
      topic: 'scrape-listing',
      dedupeKey: `scrape-listing_${created.id}`,
      status: 'pending',
      payload: {
        importId: created.id,
        userId,
        orgId: null,
        url,
      },
    });
  });

  it('keeps the immutable Team scope in the scrape payload after the actor switches workspace', async () => {
    const userId = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: userId,
      name: 'Import Scope Team',
    });
    const created = await createImportWithScrapeOutbox({
      userId,
      url: 'https://www.bayut.com/property/details-scope.html',
      now: new Date('2026-07-10T15:00:00Z'),
    });
    await db
      .update(users)
      .set({ activeOrgId: null })
      .where(eq(users.id, userId));

    const [outbox] = await db.select().from(jobOutbox);
    expect(outbox?.payload).toMatchObject({
      importId: created.id,
      userId,
      orgId: org.id,
    });
    const [imp] = await db
      .select()
      .from(listingImports)
      .where(eq(listingImports.id, created.id));
    expect(imp?.orgId).toBe(org.id);
  });

  it('rejects atomically when an authorized Team agent becomes a viewer before creation', async () => {
    const ownerId = await seedUser();
    const memberId = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: ownerId,
      name: 'Import Authorization Team',
    });
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: memberId,
      role: 'agent',
      status: 'active',
    });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, memberId));

    let reachedBarrier!: () => void;
    let releaseBarrier!: () => void;
    const reached = new Promise<void>((resolve) => {
      reachedBarrier = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    const creation = createImportWithScrapeOutbox({
      userId: memberId,
      url: 'https://www.bayut.com/property/details-role-race.html',
      scope: {
        kind: 'organization',
        orgId: org.id,
        actorUserId: memberId,
        role: 'agent',
      },
      beforeAuthorizationRecheck: async () => {
        reachedBarrier();
        await release;
      },
    });

    await reached;
    await db
      .update(orgMembers)
      .set({ role: 'viewer' })
      .where(
        and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, memberId)),
      );
    releaseBarrier();

    await expect(creation).rejects.toBeInstanceOf(
      ImportWorkspaceAuthorizationError,
    );
    expect(await db.select().from(listingImports)).toHaveLength(0);
    expect(await db.select().from(jobOutbox)).toHaveLength(0);
  });

  it('survives the crash window: outbox remains claimable without Redis enqueue', async () => {
    // Simulate: DB commit succeeded, process died before enqueueScrapeListing.
    const userId = await seedUser();
    const now = new Date('2026-07-10T15:00:00Z');
    const created = await createImportWithScrapeOutbox({
      userId,
      url: 'https://www.bayut.com/property/details-99.html',
      now,
    });
    // Deliberately do NOT call enqueueScrapeListing.

    const [pendingOutbox] = await db.select().from(jobOutbox);
    expect(pendingOutbox?.status).toBe('pending');
    expect(pendingOutbox?.dedupeKey).toBe(`scrape-listing_${created.id}`);

    // Worker publisher recovers: claim → publish (simulated) → mark published.
    const claimed = await claimOutbox({
      workerId: 'publisher-test',
      limit: 10,
      now,
    });
    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.dedupeKey).toBe(`scrape-listing_${created.id}`);
    expect(claimed[0]?.claimToken).toBeTruthy();
    if (!claimed[0]?.claimToken) throw new Error('expected owned outbox claim');
    // BullMQ enqueue would use jobId=dedupeKey here.
    await markOutboxPublished(
      claimed[0].id,
      claimed[0].claimToken,
      new Date(now.getTime() + 1_000),
    );

    const [after] = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.id, claimed[0]!.id));
    expect(after?.status).toBe('published');

    // Import is still pending until the scrape worker runs — not stranded
    // without a durable publication event.
    const [imp] = await db
      .select()
      .from(listingImports)
      .where(eq(listingImports.id, created.id));
    expect(imp?.status).toBe('pending');
  });

  it('returns the same pending import for duplicate URL in the short window', async () => {
    const userId = await seedUser();
    const now = new Date('2026-07-10T15:00:00Z');
    const urlA = 'https://WWW.zonaprop.com.ar/propiedades/dup.html/';
    const urlB = 'https://www.zonaprop.com.ar/propiedades/dup.html';

    const first = await createImportWithScrapeOutbox({
      userId,
      url: urlA,
      now,
    });
    const second = await createImportWithScrapeOutbox({
      userId,
      url: urlB,
      now: new Date(now.getTime() + 30_000),
    });

    expect(second.id).toBe(first.id);
    expect(second.reused).toBe(true);
    expect(await db.select().from(listingImports)).toHaveLength(1);
    expect(await db.select().from(jobOutbox)).toHaveLength(1);
  });

  it('creates a new import outside the duplicate window', async () => {
    const userId = await seedUser();
    const t0 = new Date('2026-07-10T15:00:00Z');
    const url = 'https://www.zonaprop.com.ar/propiedades/later.html';
    const first = await createImportWithScrapeOutbox({
      userId,
      url,
      now: t0,
    });
    // Mark first terminal so the second isn't blocked by a live pending row
    // outside the window (status still pending but created_at too old).
    await db
      .update(listingImports)
      .set({ status: 'failed', error: 'stale' })
      .where(eq(listingImports.id, first.id));

    const later = new Date(t0.getTime() + 11 * 60 * 1000);
    const second = await createImportWithScrapeOutbox({
      userId,
      url,
      now: later,
    });
    expect(second.id).not.toBe(first.id);
    expect(second.reused).toBe(false);
    expect(await db.select().from(listingImports)).toHaveLength(2);
  });
});

describe('importFromUrl (Track 05)', () => {
  beforeEach(async () => {
    await resetImportFixtures();
    mockIngest.mockReset();
  });

  it('persists a succeeded row with the scraped payload', async () => {
    const userId = await seedUser();
    const payload = {
      photos: ['photos/a.jpg', 'photos/b.jpg', 'photos/c.jpg'],
      listingMeta: {
        address: 'Av. Santa Fe 1234, Recoleta',
        price: 'USD 250.000',
        beds: 2,
        baths: 1,
        sqm: 60,
        country: 'Argentina',
      },
    };
    const result = await importFromUrl(
      { userId, url: 'https://www.zonaprop.com.ar/x.html' },
      { scrape: async () => payload },
    );
    expect(result.status).toBe('succeeded');
    expect(result.id).toMatch(/^[0-9a-f-]{36}$/i);

    const [row] = await db
      .select()
      .from(listingImports)
      .where(eq(listingImports.id, result.id));
    expect(row).toBeDefined();
    expect(row?.status).toBe('succeeded');
    expect(row?.userId).toBe(userId);
    expect(row?.payload?.listingMeta?.address).toBe(
      'Av. Santa Fe 1234, Recoleta',
    );
    expect(row?.payload?.photos).toHaveLength(3);
    expect(row?.payload?.source).toBe('zonaprop');
    expect(row?.error).toBeNull();
  });

  it('writes a failed row when the scraper throws', async () => {
    const userId = await seedUser();
    const result = await importFromUrl(
      { userId, url: 'https://www.bayut.com/x' },
      {
        scrape: async () => {
          throw new Error('boom: scraper exploded');
        },
      },
    );
    expect(result.status).toBe('failed');
    expect(result.error).toMatch(/boom/);

    const [row] = await db
      .select()
      .from(listingImports)
      .where(eq(listingImports.id, result.id));
    expect(row?.status).toBe('failed');
    expect(row?.error).toMatch(/boom/);
    expect(row?.payload).toEqual({});
  });

  it('writes a failed row when the scraper times out', async () => {
    const userId = await seedUser();
    const result = await importFromUrl(
      { userId, url: 'https://www.zonaprop.com.ar/slow' },
      {
        scrape: () =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  photos: [],
                  listingMeta: { address: 'x', price: 'x' },
                }),
              100,
            ),
          ),
        timeoutMs: 10,
      },
    );
    expect(result.status).toBe('failed');
    expect(result.error).toMatch(/timeout/i);
  });

  it('loadImportForUser refuses cross-tenant reads', async () => {
    const ownerId = await seedUser();
    const otherId = await seedUser();
    const result = await importFromUrl(
      { userId: ownerId, url: 'https://www.bayut.com/x' },
      {
        scrape: async () => ({
          photos: [],
          listingMeta: { address: 'x', price: 'x' },
        }),
      },
    );
    expect(await loadImportForUser(result.id, ownerId, null)).not.toBeNull();
    expect(await loadImportForUser(result.id, otherId, null)).toBeNull();
  });

  it('loadImportForUser compares the immutable expected scope instead of current active workspace', async () => {
    const userId = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: userId,
      name: 'Stale Import Team',
    });
    const result = await importFromUrl(
      { userId, url: 'https://www.bayut.com/scope-switch' },
      {
        scrape: async () => ({
          photos: [],
          listingMeta: { address: 'x', price: 'x' },
        }),
      },
    );
    const [before] = await db
      .select()
      .from(listingImports)
      .where(eq(listingImports.id, result.id));
    expect(before?.orgId).toBe(org.id);

    await db
      .update(users)
      .set({ activeOrgId: null })
      .where(eq(users.id, userId));
    expect(await loadImportForUser(result.id, userId, org.id)).not.toBeNull();
    expect(await loadImportForUser(result.id, userId, null)).toBeNull();
  });
});

describe('POST /api/listings/import-from-url (Track 05)', () => {
  beforeEach(async () => {
    await resetImportFixtures();
    mockIngest.mockReset();
    mockEnqueueScrape.mockClear();
    mockUserId = null;
  });

  afterEach(() => {
    mockUserId = null;
  });

  it('returns 401 when no user is signed in', async () => {
    const { POST } =
      await import('../src/app/api/listings/import-from-url/route');
    const req = new Request('http://localhost/api/listings/import-from-url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.zonaprop.com.ar/x' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it('returns 400 for unsupported sources', async () => {
    mockUserId = await seedUser();
    const { POST } =
      await import('../src/app/api/listings/import-from-url/route');
    const req = new Request('http://localhost/api/listings/import-from-url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/listing' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('unsupported_source');
    expect(mockIngest).not.toHaveBeenCalled();
  });

  it('returns 400 for malformed JSON bodies', async () => {
    mockUserId = await seedUser();
    const { POST } =
      await import('../src/app/api/listings/import-from-url/route');
    const req = new Request('http://localhost/api/listings/import-from-url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'not json',
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it('inserts pending import + outbox and best-effort enqueues scrape', async () => {
    mockUserId = await seedUser();
    mockEnqueueScrape.mockClear();
    const { POST } =
      await import('../src/app/api/listings/import-from-url/route');
    const url = 'https://www.bayut.com/property/details-1.html';
    const req = new Request('http://localhost/api/listings/import-from-url', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; status: string };
    // The scrape runs async in the worker; the route only enqueues it.
    expect(body.status).toBe('pending');
    const [row] = await db
      .select()
      .from(listingImports)
      .where(eq(listingImports.id, body.id));
    expect(row?.userId).toBe(mockUserId);
    expect(row?.status).toBe('pending');
    expect(mockEnqueueScrape).toHaveBeenCalledWith(
      body.id,
      mockUserId,
      null,
      url,
      {
        jobId: `scrape-listing_${body.id}`,
      },
    );

    const outbox = await db.select().from(jobOutbox);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.dedupeKey).toBe(`scrape-listing_${body.id}`);
    expect(outbox[0]?.topic).toBe('scrape-listing');
  });

  it('still leaves a durable outbox row when immediate enqueue throws', async () => {
    mockUserId = await seedUser();
    mockEnqueueScrape.mockRejectedValueOnce(new Error('redis down'));
    const { POST } =
      await import('../src/app/api/listings/import-from-url/route');
    const url = 'https://www.zonaprop.com.ar/propiedades/crash.html';
    const res = await POST(
      new Request('http://localhost/api/listings/import-from-url', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url }),
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; status: string };
    expect(body.status).toBe('pending');

    const outbox = await db.select().from(jobOutbox);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.status).toBe('pending');
    expect(outbox[0]?.dedupeKey).toBe(`scrape-listing_${body.id}`);
  });
});
