import { createHash } from 'node:crypto';

/**
 * Stable idempotency key for a single touch-up OPERATION.
 *
 * The credit ledger dedups spends by refId (partial unique index on ref_id).
 * Keying on photo.id alone is WRONG: one photo can be enhanced with several
 * distinct presets/prompts, and each is a real Gemini imagegen (COGS) call that
 * overwrites the single touchedUpR2Key slot — each must cost a touch-up credit.
 * Keying on (photo, preset, customPrompt) instead dedups only a true RETRY of
 * the same request (double-click / lost-response replay) while still charging
 * genuinely different enhancements of the same photo.
 *
 * Note: a re-run with identical (photo, preset, prompt) is treated as the same
 * operation (charged once). That is the safe default given the result overwrites
 * the same slot; charging identical re-rolls would require a client-supplied
 * per-attempt idempotency token.
 */
export function touchupRefId(
  photoId: string,
  preset: string,
  customPrompt?: string | null,
): string {
  const promptKey = customPrompt
    ? createHash('sha1').update(customPrompt).digest('hex').slice(0, 16)
    : 'preset';
  return `touchup:${photoId}:${preset}:${promptKey}`;
}
