/**
 * Bulk import step 1: fetch an agency profile page, expand it into listing
 * URLs, hand them to the cap-aware fan-out.
 *
 * Runs in the worker because that is where Chromium and the unlocker providers
 * live. Nothing here knows a portal name: the crawler comes from
 * ScraperRegistry.resolveProfile and the fetch posture from postureFor, so a
 * new market is a pipeline change with zero worker edits.
 */
import {
  db,
  fanOutImportBatch,
  listingImportBatches,
  markImportBatchFailed,
} from '@reeltor/db';
import { and, eq } from 'drizzle-orm';
import {
  ScraperRegistry,
  classifyScrapeFailure,
  fetchUnlockedHtml,
  postureFor,
} from '@reeltor/scrapers';

export interface ExpandImportBatchJob {
  batchId: string;
  userId: string;
  orgId: string | null;
}

export interface ExpandImportBatchDeps {
  /** Test seam: profile HTML without touching an unlocker or a browser. */
  fetchHtml?: (
    url: string,
    opts: { country: string; languages: string[] },
  ) => Promise<string>;
  /** Best-effort latency shortcut; the outbox publisher is the real delivery. */
  enqueueScrape?: (
    data: { importId: string; userId: string; orgId: string | null; url: string },
    jobId: string,
  ) => Promise<void>;
}

/**
 * Batch-level failure code. Superset of the per-URL scrape taxonomy from
 * Task 2: a batch can fail for a reason no single listing can (we do not read
 * that portal's profile pages yet).
 */
const UNSUPPORTED_PROFILE = 'unsupported_profile_source';

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err ?? 'unknown_error');
}

export async function processExpandImportBatch(
  job: ExpandImportBatchJob,
  deps: ExpandImportBatchDeps = {},
): Promise<void> {
  const fetchHtml =
    deps.fetchHtml ??
    ((url, opts) =>
      fetchUnlockedHtml(url, {
        country: opts.country,
        languages: opts.languages,
      }));

  const [batch] = await db
    .select()
    .from(listingImportBatches)
    .where(
      and(
        eq(listingImportBatches.id, job.batchId),
        eq(listingImportBatches.userId, job.userId),
      ),
    )
    .limit(1);
  // Deleted batch, or a retry after the work already terminalized.
  if (!batch) return;
  if (batch.status === 'queued' || batch.status === 'failed') return;

  await db
    .update(listingImportBatches)
    .set({ status: 'expanding', updatedAt: new Date() })
    .where(eq(listingImportBatches.id, batch.id));

  const crawler = ScraperRegistry.resolveProfile(batch.profileUrl);
  if (!crawler) {
    // Not an error state: a clean "we do not read that portal yet", identical
    // for every market. The agent can still paste single listing URLs.
    await markImportBatchFailed(batch.id, UNSUPPORTED_PROFILE);
    return;
  }

  const posture = postureFor(crawler.source);
  let html: string;
  try {
    html = await fetchHtml(batch.profileUrl, {
      country: posture.country,
      languages: posture.languages,
    });
  } catch (err) {
    await markImportBatchFailed(batch.id, classifyScrapeFailure(errorMessage(err)));
    return;
  }

  const urls = ScraperRegistry.profileListingUrls(
    crawler,
    html,
    batch.profileUrl,
  );
  if (urls.length === 0) {
    await markImportBatchFailed(
      batch.id,
      classifyScrapeFailure('no listing data found on the profile page'),
    );
    return;
  }

  const result = await fanOutImportBatch({ batchId: batch.id, urls });

  if (!deps.enqueueScrape) return;
  for (const item of result.queued) {
    try {
      await deps.enqueueScrape(
        {
          importId: item.importId,
          userId: batch.userId,
          orgId: batch.orgId,
          url: item.url,
        },
        item.dedupeKey,
      );
    } catch (err) {
      // The scrape-listing outbox row is already committed; the publisher
      // reclaims it. A failed shortcut is latency, never lost work.
      console.error('[expand-import-batch] immediate enqueue failed', err);
    }
  }
}
