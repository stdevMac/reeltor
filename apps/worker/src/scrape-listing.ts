import { notifyImportFailed } from '@reeltor/storage-notify/notify';
import { and, eq } from 'drizzle-orm';
import {
  db,
  listingImports,
  organizations,
  users,
  type ListingImportPayload,
} from '@reeltor/db';
import {
  ScraperRegistry,
  scrapedToImportMeta,
  resolveImportGeo,
  classifyScrapeFailure,
  type ImportGeocodeFn,
  type ScrapedListing,
} from '@reeltor/scrapers';
import {
  durableJobScopeMatches,
  durableJobScopePredicateWithOwnerTransition,
  reconcileDurableJobScope,
} from './durable-job-scope.js';

export interface ScrapeListingJob {
  importId: string;
  userId: string;
  orgId: string | null;
  url: string;
}

export interface ScrapeListingDeps {
  /** Test seam for pausing/completing the scrape without browser I/O. */
  scrape?: (url: string) => Promise<ScrapedListing>;
  /**
   * Enqueue the photo-download job once the scrape succeeds with photos. Wired
   * to the real BullMQ queue in index.ts; injectable so the job is testable
   * without Redis.
   */
  enqueuePhotos: (
    importId: string,
    userId: string,
    orgId: string | null,
  ) => Promise<void>;
  /**
   * Resolve a map pin for the imported listing (geocode the address when the
   * scrape didn't carry one). Wired to @reeltor/geo in index.ts; injectable so
   * the job is testable without network. Optional — when absent the import
   * simply arrives without a pin (the prior behaviour).
   */
  geocode?: ImportGeocodeFn;
}

/**
 * Scrape a listing URL in the worker (which ships the Playwright/chromium
 * image — the web container has no browser, so running the scrape there always
 * crashed). Updates the pre-inserted listing_imports row to `succeeded` (with
 * the parsed payload) or `failed` (with the error), then enqueues photo
 * download. Remote photo bytes are pulled by `import-photos` via the bounded
 * streamer in `@reeltor/pipeline/download-image` (15s / 20 MiB / 3 redirects /
 * magic bytes) — this stage never buffers untrusted image bodies.
 * Idempotent-ish: re-running re-scrapes and overwrites the payload.
 */
export async function processScrapeListing(
  job: ScrapeListingJob,
  deps: ScrapeListingDeps,
): Promise<void> {
  const { importId, url } = job;

  const [row] = await db
    .select()
    .from(listingImports)
    .where(eq(listingImports.id, importId));
  if (!row) {
    console.log(`[scrape-listing] import ${importId} not found, skipping`);
    return;
  }
  let teamOwnerUserId: string | null = null;
  if (!durableJobScopeMatches(row, job) && row.orgId !== null) {
    const [organization] = await db
      .select({ ownerUserId: organizations.ownerUserId })
      .from(organizations)
      .where(eq(organizations.id, row.orgId))
      .limit(1);
    teamOwnerUserId = organization?.ownerUserId ?? null;
  }
  const effectiveScope = reconcileDurableJobScope(row, job, teamOwnerUserId);
  if (!effectiveScope || row.sourceUrl !== url) {
    console.warn(
      `[scrape-listing] immutable scope mismatch for ${importId}, skipping`,
    );
    return;
  }
  const currentUserId = row.userId;
  const importFence = and(
    eq(listingImports.id, importId),
    durableJobScopePredicateWithOwnerTransition(listingImports, job),
    eq(listingImports.sourceUrl, url),
  );
  const pendingImportFence = and(
    importFence,
    eq(listingImports.status, 'pending'),
  );

  const scraper = ScraperRegistry.resolveWithFallback(url);
  if (!scraper) {
    await db
      .update(listingImports)
      .set({ status: 'failed', error: `unsupported source URL: ${url}` })
      .where(pendingImportFence);
    return;
  }

  try {
    const scraped = deps.scrape
      ? await deps.scrape(url)
      : await scraper.scrape(url);
    const { listingMeta, photos } = scrapedToImportMeta(scraped, url);

    // Resolve a map pin: pass through one the scraper extracted, else geocode
    // the address. Never blocks the import — a slow/failed geocode just leaves
    // the listing without a pin (the agent can drop one in the form).
    if (deps.geocode) {
      const pin = await resolveImportGeo(
        listingMeta as Parameters<typeof resolveImportGeo>[0],
        deps.geocode,
      );
      if (pin) {
        listingMeta.lat = pin.lat;
        listingMeta.lng = pin.lng;
        console.log(`[scrape-listing] ${importId} pin ${pin.lat},${pin.lng}`);
      }
    }

    const payload: ListingImportPayload = {
      listingMeta,
      photos,
      source: scraper.source,
      photoStatus: photos.length > 0 ? 'pending' : undefined,
    };
    const [completed] = await db
      .update(listingImports)
      .set({ status: 'succeeded', payload, error: null })
      .where(pendingImportFence)
      .returning({ id: listingImports.id });
    if (!completed) return;

    if (photos.length > 0) {
      try {
        await deps.enqueuePhotos(importId, currentUserId, effectiveScope.orgId);
      } catch (enqueueErr) {
        console.error(
          '[scrape-listing] failed to enqueue photo download',
          enqueueErr,
        );
        // The scrape succeeded but photo download could never be queued. Flip
        // photoStatus pending → failed so the UI shows a terminal state with a
        // retry hint instead of polling 'pending' forever. We deliberately do
        // NOT rethrow: that would re-run the whole (expensive, flaky) Playwright
        // scrape; the import row and parsed payload are already persisted, so
        // marking the photo phase failed is the cheaper, correct recovery.
        try {
          await db
            .update(listingImports)
            .set({ payload: { ...payload, photoStatus: 'failed' } })
            .where(and(importFence, eq(listingImports.status, 'succeeded')));
        } catch (markErr) {
          console.error(
            '[scrape-listing] failed to mark photoStatus=failed after enqueue failure',
            markErr,
          );
        }
      }
    }
    console.log(
      `[scrape-listing] ${importId} ok — ${photos.length} photos, source=${scraper.source}`,
    );
  } catch (err) {
    const message =
      err instanceof Error ? err.message : String(err ?? 'unknown_error');
    const failureCode = classifyScrapeFailure(message);
    const [failed] = await db
      .update(listingImports)
      .set({
        status: 'failed',
        error: message,
        payload: { ...(row.payload ?? {}), failureCode },
      })
      .where(pendingImportFence)
      .returning({ id: listingImports.id });
    console.warn(`[scrape-listing] ${importId} failed — ${message}`);
    if (!failed) throw err;
    // PIPE-11: email the agent on terminal scrape failure (best-effort).
    try {
      const [owner] = await db
        .select({ email: users.email, locale: users.locale })
        .from(users)
        .where(eq(users.id, currentUserId))
        .limit(1);
      if (owner?.email) {
        await notifyImportFailed({
          to: owner.email,
          locale: owner.locale,
          sourceUrl: url,
          reason: message,
        });
      }
    } catch (mailErr) {
      console.error('[scrape-listing] notifyImportFailed failed', mailErr);
    }
    // Re-throw so BullMQ records the failure and retries per the job's policy.
    throw err;
  }
}
