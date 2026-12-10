/**
 * Render-bound brand projection for overlays / closing cards.
 * Delegates to the pure `@reeltor/db/org-name` helpers so NFC / control strip /
 * code-point clip rules match resolveBrandName and write-path validators
 * without pulling the DB client (keeps unit tests free of DATABASE_URL).
 */
import {
  ORG_NAME_MAX,
  ORG_NAME_MIN,
  safeBrandName,
} from '@reeltor/db/org-name';

export { ORG_NAME_MAX, ORG_NAME_MIN, safeBrandName };

/**
 * Pure sanitizer/clip projection for video render paths.
 * Returns undefined when empty after normalize+strip; otherwise a string of
 * ≤80 code points with no lone surrogates or control characters.
 */
export function clipBrandNameForRender(
  name: string | null | undefined,
): string | undefined {
  return safeBrandName(name) ?? undefined;
}
