/**
 * A1 — auto-import the listing URL pasted during the onboarding interview,
 * exactly once, when the user first gains subscription access.
 *
 * Trigger: the Stripe `checkout.session.completed` webhook (server-to-server,
 * retried by Stripe, fires even when the user never returns to /app/welcome).
 * Idempotency: a single-statement claim UPDATE on
 * agent_profile.onboarding_listing_imported_at; only the request that flips
 * NULL -> now() proceeds, so replays and concurrent deliveries cannot
 * double-enqueue. Never throws: the webhook handler must not 500 over this.
 *
 * On transient failures after a successful claim (e.g. createImportWithScrapeOutbox
 * throws), the claim is released best-effort so Stripe retries can re-claim.
 * Unsupported sources keep the claim consumed (retrying forever is waste).
 * Process death between claim and import still loses the import; the welcome
 * page degrades to the normal "add your listing" step.
 */
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { db, agentProfile } from '@reeltor/db';
import {
  detectSource,
  createImportWithScrapeOutbox,
} from '@/lib/listing-import';

export interface OnboardingImportResult {
  enqueued: boolean;
  reason?: 'no_claim' | 'unsupported_source' | 'error';
  importId?: string;
}

export async function claimAndEnqueueOnboardingImport(
  userId: string,
): Promise<OnboardingImportResult> {
  // Captured so a failed attempt can release only *this* claim timestamp,
  // not a later successful claim from a concurrent retry.
  const claimedAt = new Date();
  try {
    const claimed = await db
      .update(agentProfile)
      .set({ onboardingListingImportedAt: claimedAt })
      .where(
        and(
          eq(agentProfile.userId, userId),
          isNotNull(agentProfile.onboardingListingUrl),
          isNull(agentProfile.onboardingListingImportedAt),
        ),
      )
      .returning({ url: agentProfile.onboardingListingUrl });
    const url = claimed[0]?.url ?? null;
    if (!url) return { enqueued: false, reason: 'no_claim' };

    const detected = await detectSource(url);
    if (!detected) {
      // Claim stays consumed on purpose: an unsupported URL will never
      // become importable, so retrying on every webhook replay is waste.
      console.warn('[onboarding-import] unsupported source, skipping', {
        userId,
      });
      return { enqueued: false, reason: 'unsupported_source' };
    }

    const created = await createImportWithScrapeOutbox({ userId, url });
    if (!created.reused) {
      try {
        // Lazy import: the queue module opens a Redis connection at load time,
        // which the webhook route (and its tests) must not pay for eagerly.
        const { enqueueScrapeListing } =
          await import('@/lib/scrape-listing-queue');
        await enqueueScrapeListing(
          created.id,
          userId,
          created.orgId,
          created.normalizedUrl,
          {
          jobId: `scrape-listing_${created.id}`,
          },
        );
      } catch (err) {
        console.error(
          '[onboarding-import] immediate enqueue failed; outbox will recover',
          err,
        );
      }
    }
    return { enqueued: true, importId: created.id };
  } catch (err) {
    console.error('[onboarding-import] failed', err);
    // Best-effort release: only clear if our claimedAt is still on the row.
    try {
      await db
        .update(agentProfile)
        .set({ onboardingListingImportedAt: null })
        .where(
          and(
            eq(agentProfile.userId, userId),
            eq(agentProfile.onboardingListingImportedAt, claimedAt),
          ),
        );
    } catch (releaseErr) {
      console.error('[onboarding-import] claim release failed', releaseErr);
    }
    return { enqueued: false, reason: 'error' };
  }
}
