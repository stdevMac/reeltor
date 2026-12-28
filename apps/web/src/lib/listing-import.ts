/**
 * Track 05 — URL paste-to-import.
 *
 * Wraps @reeltor/pipeline scraper services so the web API can:
 *   • validate the URL belongs to a supported source (via ScraperRegistry)
 *   • call the matching scraper with a hard 20s timeout
 *   • persist the result (succeeded or failed) into listing_imports
 *
 * Async path (primary): create pending import + scrape-listing outbox event
 * in one DB transaction. Redis/BullMQ is delivery only — the worker outbox
 * publisher recovers the process-death window between commit and enqueue.
 *
 * Why we keep this thin: the /api/listings/import-from-url route uses it,
 * and tests mock the underlying scraper to exercise both happy and failure
 * paths without touching Playwright or the real network.
 */
import { and, desc, eq, gte, isNull } from 'drizzle-orm';
import {
  actorRecordPredicate,
  assertImportSlot,
  db,
  importCapWorkspaceFromScope,
  insertOutbox,
  listingImports,
  orgMembers,
  resolveWorkspaceScope,
  users,
  workspaceOrgId,
  type ListingImport,
  type WorkspaceScope,
} from '@reeltor/db';
import type { IngestResult } from '@reeltor/media/types';
import type { ScrapedListing } from '@reeltor/scrapers/types';
import {
  normalizeListingUrl,
  scrapedToImportMeta,
} from '@reeltor/scrapers';
import { getAgentProfileByUserId } from '@reeltor/listings';
import { enqueueImportPhotos } from './import-photos-queue';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Reuse a pending import for the same user+URL within this window. */
export const DUPLICATE_IMPORT_WINDOW_MS = 10 * 60 * 1000;

/** The workspace selected and authorized by the route changed before commit. */
export class ImportWorkspaceAuthorizationError extends Error {
  readonly code = 'IMPORT_WORKSPACE_AUTHORIZATION_CHANGED' as const;

  constructor() {
    super('workspace authorization changed before import creation');
    this.name = 'ImportWorkspaceAuthorizationError';
  }
}

async function getRegistry() {
  const { ScraperRegistry } = await import('@reeltor/scrapers');
  return ScraperRegistry;
}

async function runScrape(url: string): Promise<ScrapedListing> {
  const Registry = await getRegistry();
  const scraper = Registry.resolveWithFallback(url);
  if (!scraper) throw new Error(`unsupported source URL: ${url}`);
  return scraper.scrape(url);
}

export async function detectSource(
  rawUrl: string,
): Promise<{ source: string } | null> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const Registry = await getRegistry();
  const scraper = Registry.resolveWithFallback(rawUrl);
  if (!scraper) return null;
  return { source: scraper.source };
}

/**
 * Agency/broker PROFILE page to source. `null` covers both "not a URL we can
 * parse" and "a portal whose profile pages we do not read yet" so the route
 * has one unsupported state to render for every market.
 */
export async function detectProfileSource(
  rawUrl: string,
): Promise<{ source: string } | null> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const Registry = await getRegistry();
  const crawler = Registry.resolveProfile(rawUrl);
  return crawler ? { source: crawler.source } : null;
}

/**
 * Normalize listing URLs for dedupe. The single implementation now lives in
 * @reeltor/pipeline/scrapers so the bulk fan-out in the worker dedupes exactly
 * like the web route does. Name kept for the existing callers.
 */
export function normalizeListingImportUrl(rawUrl: string): string {
  return normalizeListingUrl(rawUrl);
}

const DEFAULT_TIMEOUT_MS = 20_000;

/**
 * Test seam: tests can inject a mock scraper so they don't have to spin up
 * Playwright. In production the default is the real scraper from the
 * pipeline package.
 */
export interface ImportDeps {
  scrape?: (url: string) => Promise<IngestResult | ScrapedListing>;
  timeoutMs?: number;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('import_timeout')), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/**
 * Insert a `pending` listing_imports row and return its id. Used by the
 * async import path. Prefer `createImportWithScrapeOutbox` so the scrape job
 * is durable via the transactional outbox.
 */
export async function createPendingImport(input: {
  userId: string;
  url: string;
  scope?: WorkspaceScope;
  tx?: Tx;
}): Promise<{ id: string; orgId: string | null }> {
  const client = input.tx ?? db;
  const scope =
    input.scope ?? (await resolveWorkspaceScope(input.userId, client));
  const [pending] = await client
    .insert(listingImports)
    .values({
      userId: input.userId,
      orgId: workspaceOrgId(scope),
      sourceUrl: input.url,
      payload: {},
      status: 'pending',
    })
    .returning();
  if (!pending) throw new Error('failed to insert listing_imports row');
  return { id: pending.id, orgId: pending.orgId };
}

export async function findRecentPendingImport(input: {
  userId: string;
  normalizedUrl: string;
  now?: Date;
  windowMs?: number;
  scope?: WorkspaceScope;
  tx?: Tx;
}): Promise<{ id: string; orgId: string | null } | null> {
  const now = input.now ?? new Date();
  const windowMs = input.windowMs ?? DUPLICATE_IMPORT_WINDOW_MS;
  const since = new Date(now.getTime() - windowMs);
  const client = input.tx ?? db;
  const scope =
    input.scope ?? (await resolveWorkspaceScope(input.userId, client));
  const [row] = await client
    .select({ id: listingImports.id, orgId: listingImports.orgId })
    .from(listingImports)
    .where(
      and(
        actorRecordPredicate(scope, listingImports),
        eq(listingImports.sourceUrl, input.normalizedUrl),
        eq(listingImports.status, 'pending'),
        gte(listingImports.createdAt, since),
      ),
    )
    .orderBy(desc(listingImports.createdAt))
    .limit(1);
  return row ?? null;
}

export interface CreateImportWithScrapeOutboxResult {
  id: string;
  orgId: string | null;
  /** True when an existing pending import for the same URL was reused. */
  reused: boolean;
  normalizedUrl: string;
}

/**
 * Create a pending listing import and a scrape-listing outbox event in one
 * transaction. Correctness does not depend on a subsequent Redis enqueue —
 * the worker outbox publisher recovers that crash window. Duplicate POSTs
 * with the same normalized URL inside the short window return the same
 * pending import (no second outbox insert needed).
 */
export async function createImportWithScrapeOutbox(input: {
  userId: string;
  url: string;
  now?: Date;
  /** Scope already selected and authorized by the web entry point. */
  scope?: WorkspaceScope;
  /** Workspace import cap, enforced in the creating transaction. */
  maxImports?: number | null;
  /** Test barrier after scope capture and before transactional revalidation. */
  beforeAuthorizationRecheck?: () => Promise<void>;
}): Promise<CreateImportWithScrapeOutboxResult> {
  const normalizedUrl = normalizeListingImportUrl(input.url);
  const now = input.now ?? new Date();
  const expectedScope =
    input.scope ?? (await resolveWorkspaceScope(input.userId));

  await input.beforeAuthorizationRecheck?.();

  return db.transaction(async (tx) => {
    // Lock the actor before checking activeOrgId. Workspace switches take this
    // same row lock, so the selected scope remains stable through commit.
    const [actor] = await tx
      .select({ activeOrgId: users.activeOrgId })
      .from(users)
      .where(eq(users.id, input.userId))
      .for('update')
      .limit(1);
    if (!actor) throw new ImportWorkspaceAuthorizationError();

    if (expectedScope.kind === 'personal') {
      if (expectedScope.userId !== input.userId || actor.activeOrgId !== null) {
        throw new ImportWorkspaceAuthorizationError();
      }
    } else {
      if (
        expectedScope.actorUserId !== input.userId ||
        actor.activeOrgId !== expectedScope.orgId
      ) {
        throw new ImportWorkspaceAuthorizationError();
      }
      // Role changes and member removal take this row lock. Revalidate the
      // authoritative role under lock; a stale non-viewer assertion cannot
      // create work after the member becomes read-only or inactive.
      const [membership] = await tx
        .select({ role: orgMembers.role, status: orgMembers.status })
        .from(orgMembers)
        .where(
          and(
            eq(orgMembers.orgId, expectedScope.orgId),
            eq(orgMembers.userId, input.userId),
          ),
        )
        .for('update')
        .limit(1);
      if (membership?.status !== 'active' || membership.role === 'viewer') {
        throw new ImportWorkspaceAuthorizationError();
      }
    }

    // Dedupe and creation live in the same locked transaction. There is no
    // pre-transaction authorization/read window to race with a role change.
    const raced = await findRecentPendingImport({
      userId: input.userId,
      normalizedUrl,
      now,
      scope: expectedScope,
      tx,
    });
    if (raced) {
      return {
        id: raced.id,
        orgId: raced.orgId,
        reused: true,
        normalizedUrl,
      };
    }

    await assertImportSlot(
      tx,
      importCapWorkspaceFromScope(expectedScope),
      input.maxImports ?? null,
      now,
    );
    const imp = await createPendingImport({
      tx,
      userId: input.userId,
      url: normalizedUrl,
      scope: expectedScope,
    });
    await insertOutbox(tx, {
      topic: 'scrape-listing',
      // BullMQ-safe: jobId === dedupeKey and custom ids cannot contain `:`.
      dedupeKey: `scrape-listing_${imp.id}`,
      payload: {
        importId: imp.id,
        userId: input.userId,
        orgId: imp.orgId,
        url: normalizedUrl,
      },
      availableAt: now,
    });
    return {
      id: imp.id,
      orgId: imp.orgId,
      reused: false,
      normalizedUrl,
    };
  });
}

export interface ImportFromUrlInput {
  userId: string;
  url: string;
}

export interface ImportFromUrlResult {
  id: string;
  status: 'succeeded' | 'failed';
  error?: string;
}

/**
 * Run a URL import end-to-end. Always persists a listing_imports row, even
 * on failure, so the UI can correlate the import attempt with its result.
 *
 * Callers MUST first run `detectSource(url)` and reject unsupported URLs;
 * this function assumes the URL is supported.
 *
 * @deprecated Prefer the async worker path (`createImportWithScrapeOutbox`).
 * Kept for unit tests of the historical sync scrape path.
 */
export async function importFromUrl(
  input: ImportFromUrlInput,
  deps: ImportDeps = {},
): Promise<ImportFromUrlResult> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const scrape = deps.scrape ?? runScrape;
  const scope = await resolveWorkspaceScope(input.userId);

  // Insert the pending row first so a hung scrape still leaves a trail.
  const [pending] = await db
    .insert(listingImports)
    .values({
      userId: input.userId,
      orgId: workspaceOrgId(scope),
      sourceUrl: input.url,
      payload: {},
      status: 'pending',
    })
    .returning();
  if (!pending) throw new Error('failed to insert listing_imports row');

  try {
    const raw = await withTimeout(scrape(input.url), timeoutMs);
    const detected = await detectSource(input.url);

    // Normalize result into the payload shape. The scraper returns a
    // ScrapedListing; legacy IngestResult (from test mocks) has
    // `listingMeta` + `photos`. Handle both shapes gracefully.
    let meta: Record<string, unknown>;
    let photos: string[];

    if ('listingMeta' in raw) {
      // Legacy IngestResult shape (from old ingest or test mocks)
      meta = { ...(raw as IngestResult).listingMeta };
      photos = (raw as IngestResult).photos;
    } else {
      // New ScrapedListing shape — use scrapedToImportMeta for consistent mapping
      const { listingMeta: scrapedMeta, photos: scrapedPhotos } =
        scrapedToImportMeta(raw as ScrapedListing, input.url);
      meta = scrapedMeta;
      // ScrapedListing.photos are source URLs (not R2 keys). The route
      // handler or worker will download + upload to R2 separately.
      photos = scrapedPhotos;
    }

    const payloadToSave: import('@reeltor/db').ListingImportPayload = {
      listingMeta: meta,
      photos,
      source: detected?.source,
      photoStatus: photos.length > 0 ? 'pending' : undefined,
    };

    const [updated] = await db
      .update(listingImports)
      .set({
        status: 'succeeded',
        payload: payloadToSave,
        error: null,
      })
      .where(eqId(pending.id))
      .returning();

    const resultId = updated?.id ?? pending.id;

    if (photos.length > 0) {
      try {
        await enqueueImportPhotos(resultId, pending.userId, pending.orgId);
      } catch (enqueueErr) {
        console.error('[import] failed to enqueue photo download', enqueueErr);
      }
    }

    return { id: resultId, status: 'succeeded' };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : String(err ?? 'unknown_error');
    await db
      .update(listingImports)
      .set({ status: 'failed', error: message })
      .where(eqId(pending.id));
    return { id: pending.id, status: 'failed', error: message };
  }
}

function eqId(id: string) {
  return eq(listingImports.id, id);
}

/**
 * Server-component helper. Loads a listing_imports row by id, returning
 * null if the row doesn't exist OR belongs to a different user. The
 * tenancy check matters: importId travels in the URL after redirect and
 * could be guessed/leaked.
 */
export async function loadImportForUser(
  importId: string,
  userId: string,
  expectedOrgId: string | null,
): Promise<ListingImport | null> {
  const [row] = await db
    .select()
    .from(listingImports)
    .where(
      and(
        eqId(importId),
        eq(listingImports.userId, userId),
        expectedOrgId === null
          ? isNull(listingImports.orgId)
          : eq(listingImports.orgId, expectedOrgId),
      ),
    );
  if (!row) return null;
  return row;
}

/** Read-only UI helper bound to the workspace active at read time. */
export async function loadImportForCurrentWorkspace(
  importId: string,
  userId: string,
): Promise<ListingImport | null> {
  const scope = await resolveWorkspaceScope(userId);
  return loadImportForUser(importId, userId, workspaceOrgId(scope));
}

/**
 * Persist an already-parsed listing as a SUCCEEDED import with zero photos.
 *
 * Deliberately not a listing: the agent lands on /app/listings/new?importId=…
 * and confirms every field. `sourceUrl` carries an opaque `<source>:<uuid>` so
 * the URL-dedupe path (which keys on sourceUrl) can never collide two imports.
 *
 * `market` comes from the agent's own profile, never from the parsed content.
 */
async function createParsedImport(input: {
  userId: string;
  listing: ScrapedListing;
  source: 'flyer' | 'paste_text';
  sourceKind: 'url' | 'image';
  needsReview?: string[];
  scope?: WorkspaceScope;
  maxImports?: number | null;
}): Promise<{ id: string; orgId: string | null }> {
  const scope = input.scope ?? (await resolveWorkspaceScope(input.userId));
  const { listingMeta } = scrapedToImportMeta(input.listing);
  const profile = await getAgentProfileByUserId(input.userId);
  if (profile?.market) listingMeta.market = profile.market;
  else delete listingMeta.market;
  if (input.needsReview) listingMeta.needsReview = input.needsReview;

  return db.transaction(async (tx) => {
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, input.userId))
      .for('update');
    await assertImportSlot(
      tx,
      importCapWorkspaceFromScope(scope),
      input.maxImports ?? null,
    );
    const [row] = await tx
      .insert(listingImports)
      .values({
        userId: input.userId,
        orgId: workspaceOrgId(scope),
        sourceUrl: `${input.source}:${crypto.randomUUID()}`,
        sourceKind: input.sourceKind,
        status: 'succeeded',
        payload: { listingMeta, photos: [], source: input.source },
      })
      .returning();
    if (!row) throw new Error('failed to insert listing_imports row');
    return { id: row.id, orgId: row.orgId };
  });
}

/** Vision-extracted flyer or screenshot. */
export function createImageImport(input: {
  userId: string;
  listing: ScrapedListing;
  needsReview: string[];
  scope?: WorkspaceScope;
  maxImports?: number | null;
}): Promise<{ id: string; orgId: string | null }> {
  return createParsedImport({ ...input, source: 'flyer', sourceKind: 'image' });
}

/** Pasted listing copy. Told apart by payload.source: it has no kind of its own. */
export function createTextImport(input: {
  userId: string;
  listing: ScrapedListing;
  scope?: WorkspaceScope;
  maxImports?: number | null;
}): Promise<{ id: string; orgId: string | null }> {
  return createParsedImport({ ...input, source: 'paste_text', sourceKind: 'url' });
}
