/**
 * The bounded set of failure buckets. Stored verbatim in videos.error_display
 * and used as the localization key for both the in-app error message and the
 * agent-facing video-failed email. NEVER leaks raw stderr / temp paths.
 */
export type VideoErrorBucket =
  | 'capacity'
  | 'upload'
  | 'assemble'
  | 'timeout'
  | 'unknown';

const PATTERNS: Array<{ test: RegExp; key: VideoErrorBucket }> = [
  { test: /\b429\b|quota|rate.?limit/i, key: 'capacity' },
  { test: /\b(?:R2|S3|PUT)\b|upload|storage/i, key: 'upload' },
  { test: /ffmpeg|assemble|encode|mux/i, key: 'assemble' },
  { test: /timeout|timed out|ETIMEDOUT|ECONNRESET/i, key: 'timeout' },
];

export function sanitizeVideoError(raw: string): VideoErrorBucket {
  for (const { test, key } of PATTERNS) {
    if (test.test(raw)) return key;
  }
  return 'unknown';
}
