/**
 * Stable, user-facing taxonomy for a failed listing import.
 *
 * The worker persists the raw provider message on listing_imports.error (never
 * shown to the browser: it can contain provider diagnostics and partial URLs).
 * This classifier reduces that message to a small closed set that the web layer
 * CAN show, keyed to localized copy under `listings.import.error.reason.*`.
 *
 * Pure and dependency-free so both the worker and any future admin tooling can
 * classify the same string identically.
 */
export const SCRAPE_FAILURE_CODES = [
  'blocked_by_portal',
  'no_listing_data',
  'listing_gone',
  'timeout',
  'unsupported_source',
  'unknown',
] as const;

export type ScrapeFailureCode = (typeof SCRAPE_FAILURE_CODES)[number];

const PATTERNS: Array<{ code: ScrapeFailureCode; re: RegExp }> = [
  // Ordered most-specific first. Timeout is checked before the generic
  // all-providers-failed rule so a slow portal is not mislabelled as a block.
  { code: 'unsupported_source', re: /unsupported source url/i },
  { code: 'timeout', re: /import_timeout|timed out after|ETIMEDOUT|navigation timeout/i },
  { code: 'listing_gone', re: /\b(404|410)\b|not found for the listing|listing (?:was )?removed/i },
  {
    code: 'blocked_by_portal',
    re: /anti-bot|challenge|captcha|datadome|cloudflare|\b(401|403|429)\b|all providers failed|blockedbyclient|ERR_ABORTED/i,
  },
  { code: 'no_listing_data', re: /no listing data|empty response|returned no html/i },
];

export function classifyScrapeFailure(
  message: string | null | undefined,
): ScrapeFailureCode {
  const text = (message ?? '').trim();
  if (!text) return 'unknown';
  for (const { code, re } of PATTERNS) {
    if (re.test(text)) return code;
  }
  return 'unknown';
}
