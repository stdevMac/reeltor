/**
 * COST DERIVATION FOR ONE VIDEO CREDIT. Read this before changing any number.
 *
 * One agent-facing "video" is NOT one provider call. processVideo animates one
 * Veo clip per selected source photo, capped at CLIPS_PER_VIDEO, and each clip
 * is one non-idempotent OpenRouter video submission that BILLS the moment it is
 * accepted (see veo.ts generateClip: the submit has no retry and no idempotency
 * key). A clip that fails the quality gate is re-rolled, which is another billed
 * submission, bounded by MAX_REROLLS_PER_VIDEO for the whole video.
 *
 *   typical   = CLIPS_PER_VIDEO                        = 5 submissions
 *   worst case= CLIPS_PER_VIDEO + MAX_REROLLS_PER_VIDEO = 7 submissions
 *
 * docs/PRICING.md section 5.4 records $3.60 of Veo cost per finished video at
 * the OpenRouter rate. That is the TYPICAL figure, so the per-submission price
 * is 3.60 / 5 = $0.72. Worst case is 7 x 0.72 = $5.04.
 *
 * Anything that reads a per-video cost (packages/db/src/admin-metrics.ts
 * UNIT_COGS_USD.video, the margin dashboard, the pricing doc) must agree with
 * videoVeoCogsUsd(). Changing CLIPS_PER_VIDEO changes the price of the product;
 * packages/pipeline/tests/video-cost.test.ts and
 * packages/db/tests/admin-metrics-video-cogs.test.ts both fail if you move one
 * without moving the other.
 */

/** Clips animated per finished video (one per selected photo, capped). */
export const CLIPS_PER_VIDEO = 5;

/** Quality-gate re-rolls allowed across the WHOLE video, not per clip. */
export const MAX_REROLLS_PER_VIDEO = 2;

/** USD billed by OpenRouter per accepted Veo submission. */
export const VEO_SUBMISSION_COST_USD = 0.72;

export interface VideoCostOptions {
  /** Include the full re-roll budget (the ceiling, not the expectation). */
  worstCase?: boolean;
}

/** Billed Veo submissions for one finished video. */
export function veoSubmissionsPerVideo(options: VideoCostOptions = {}): number {
  return options.worstCase
    ? CLIPS_PER_VIDEO + MAX_REROLLS_PER_VIDEO
    : CLIPS_PER_VIDEO;
}

/** Veo COGS in USD for one finished video, rounded to whole cents. */
export function videoVeoCogsUsd(options: VideoCostOptions = {}): number {
  const raw = veoSubmissionsPerVideo(options) * VEO_SUBMISSION_COST_USD;
  return Math.round(raw * 100) / 100;
}
