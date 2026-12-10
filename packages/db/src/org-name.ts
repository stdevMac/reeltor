/**
 * Company / brand display-name bounds and Unicode helpers.
 *
 * Canonical write + render contract (shared by db validators, web API/actions,
 * client hints, and pipeline render projection):
 *   1. NFC-normalize, then trim ends
 *   2. Reject Unicode control (Cc), unpaired surrogates, and spoofing format /
 *      default-ignorable characters (Cf). ZWJ is limited to emoji sequences,
 *      variation selectors require an immediate visible base, and
 *      Arabic-script ZWNJ follows a conservative ContextJ rule.
 *   3. Measure length in Unicode code points (not UTF-16 units)
 *   4. Company names: 2–80 code points required
 *   5. Brand names: empty/whitespace/null → null (clear); else same 2–80 bound
 *
 * Pure module (no DB client) so web client components and the pipeline can
 * import via `@reeltor/db/org-name` without pulling Postgres.
 */

/** Minimum code points for a non-empty company/brand name after normalize+trim. */
export const ORG_NAME_MIN = 2;
/** Maximum code points for company/brand names (write + render clip bound). */
export const ORG_NAME_MAX = 80;
/**
 * Soft UTF-16 maxLength ceiling for HTML inputs: 80 supplementary-plane code
 * points need 160 UTF-16 units. Submit validation still enforces ORG_NAME_MAX
 * code points; this only blocks paste bombs without rejecting valid emoji.
 */
export const ORG_NAME_UTF16_CEILING = ORG_NAME_MAX * 2;

/** ZWJ — allowed only between Extended_Pictographic emoji bases. */
export const ORG_NAME_ZWJ = '\u200D';
/** ZWNJ — allowed only between Arabic-script letters (ContextJ backstop). */
export const ORG_NAME_ZWNJ = '\u200C';

const MARK_RE = /^\p{M}$/u;
const WHITESPACE_RE = /^\p{White_Space}$/u;
const FORMAT_RE = /^\p{Cf}$/u;
const EXTENDED_PICTOGRAPHIC_RE = /^\p{Extended_Pictographic}$/u;
const EMOJI_MODIFIER_RE = /^\p{Emoji_Modifier}$/u;
const ARABIC_LETTER_RE = /^(?=\p{Script_Extensions=Arabic}$)\p{L}$/u;
const ARABIC_MARK_RE = /^(?=\p{Script_Extensions=Arabic}$)\p{M}$/u;

/** Stable error codes shared by API responses, server actions, and i18n keys. */
export type OrgNameErrorCode =
  | 'name_too_short'
  | 'name_too_long'
  | 'name_invalid';

export class OrgNameValidationError extends Error {
  readonly code: OrgNameErrorCode;

  constructor(code: OrgNameErrorCode) {
    super(code);
    this.name = 'OrgNameValidationError';
    this.code = code;
  }
}

export function isOrgNameErrorCode(code: string): code is OrgNameErrorCode {
  return (
    code === 'name_too_short' ||
    code === 'name_too_long' ||
    code === 'name_invalid'
  );
}

/** Count Unicode code points (not UTF-16 code units). */
export function unicodeCodePointLength(value: string): number {
  return [...value].length;
}

/**
 * Slice a string to at most `max` Unicode code points.
 * Never splits a surrogate pair / supplementary-plane character.
 */
export function unicodeCodePointSlice(value: string, max: number): string {
  if (max <= 0) return '';
  // Fast path: when UTF-16 length fits, code-point length cannot exceed max.
  if (value.length <= max) return value;
  const points = [...value];
  if (points.length <= max) return value;
  return points.slice(0, max).join('');
}

/** NFC normalize + trim ends. Length is measured after this step. */
export function normalizeOrgDisplayName(raw: string): string {
  return raw.normalize('NFC').trim();
}

function isVariationSelector(cp: number): boolean {
  return (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef);
}

function isAlwaysDisallowedOrgNameCodePoint(ch: string, cp: number): boolean {
  // Lone UTF-16 surrogates are never valid scalar values in names.
  if (cp >= 0xd800 && cp <= 0xdfff) return true;
  // Cc: C0 controls + DEL + C1
  if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) return true;
  if (ch === ORG_NAME_ZWJ || ch === ORG_NAME_ZWNJ) return false;
  return FORMAT_RE.test(ch);
}

function isVisibleBaseCharacter(ch: string): boolean {
  const cp = ch.codePointAt(0)!;
  return (
    !isVariationSelector(cp) &&
    !MARK_RE.test(ch) &&
    !WHITESPACE_RE.test(ch) &&
    !FORMAT_RE.test(ch) &&
    !EMOJI_MODIFIER_RE.test(ch) &&
    !isAlwaysDisallowedOrgNameCodePoint(ch, cp)
  );
}

function previousEmojiBase(points: string[], index: number): string | null {
  for (let i = index - 1; i >= 0; i -= 1) {
    const cp = points[i]!.codePointAt(0)!;
    if (isVariationSelector(cp) || EMOJI_MODIFIER_RE.test(points[i]!)) continue;
    return points[i]!;
  }
  return null;
}

function validEmojiZwj(points: string[], index: number): boolean {
  const previous = previousEmojiBase(points, index);
  const next = points[index + 1];
  return Boolean(
    previous &&
    next &&
    EXTENDED_PICTOGRAPHIC_RE.test(previous) &&
    EXTENDED_PICTOGRAPHIC_RE.test(next),
  );
}

function nearestArabicLetter(
  points: string[],
  index: number,
  direction: -1 | 1,
): string | null {
  for (let i = index + direction; i >= 0 && i < points.length; i += direction) {
    const ch = points[i]!;
    if (ARABIC_MARK_RE.test(ch)) continue;
    return ARABIC_LETTER_RE.test(ch) ? ch : null;
  }
  return null;
}

function validArabicZwnj(points: string[], index: number): boolean {
  return Boolean(
    nearestArabicLetter(points, index, -1) &&
    nearestArabicLetter(points, index, 1),
  );
}

function validVariationSelector(points: string[], index: number): boolean {
  if (index === 0) return false;
  return isVisibleBaseCharacter(points[index - 1]!);
}

/**
 * True when `value` contains Unicode control characters (Cc), unpaired UTF-16
 * surrogates, spoofing format/default-ignorable characters, context-invalid
 * joiners/selectors, or no visible base character.
 */
export function hasDisallowedOrgNameChars(value: string): boolean {
  const points = [...value];
  let hasVisibleBase = false;
  for (let i = 0; i < points.length; i += 1) {
    const ch = points[i]!;
    const cp = ch.codePointAt(0)!;
    if (isVariationSelector(cp)) {
      if (!validVariationSelector(points, i)) return true;
      continue;
    }
    if (ch === ORG_NAME_ZWJ) {
      if (!validEmojiZwj(points, i)) return true;
      continue;
    }
    if (ch === ORG_NAME_ZWNJ) {
      if (!validArabicZwnj(points, i)) return true;
      continue;
    }
    if (isAlwaysDisallowedOrgNameCodePoint(ch, cp)) return true;
    if (isVisibleBaseCharacter(ch)) hasVisibleBase = true;
  }
  return !hasVisibleBase;
}

/**
 * Strip invalid controls / formats / contextual joiners and selectors for
 * legacy render projection. Valid Persian ZWNJ and emoji sequences survive.
 */
export function stripDisallowedOrgNameChars(value: string): string {
  const points = [...value];
  let out = '';
  for (let i = 0; i < points.length; i += 1) {
    const ch = points[i]!;
    const cp = ch.codePointAt(0)!;
    if (isVariationSelector(cp)) {
      if (validVariationSelector(points, i)) out += ch;
      continue;
    }
    if (ch === ORG_NAME_ZWJ) {
      if (validEmojiZwj(points, i)) out += ch;
      continue;
    }
    if (ch === ORG_NAME_ZWNJ) {
      if (validArabicZwnj(points, i)) out += ch;
      continue;
    }
    if (isAlwaysDisallowedOrgNameCodePoint(ch, cp)) continue;
    out += ch;
  }
  return [...out].some(isVisibleBaseCharacter) ? out : '';
}

/**
 * Clip a normalized display name without leaving a contextual code point at a
 * now-invalid boundary. A prefix ending in ZWJ / ZWNJ is shortened until the
 * remaining value satisfies the same Unicode contract; contextual variation
 * selectors remain when their base is still present.
 */
function contextSafeCodePointSlice(value: string, max: number): string {
  const points = [...value];
  let end = Math.min(points.length, Math.max(0, max));
  while (end > 0) {
    const candidate = normalizeOrgDisplayName(points.slice(0, end).join(''));
    if (candidate.length > 0 && !hasDisallowedOrgNameChars(candidate)) {
      return candidate;
    }
    end -= 1;
  }
  return '';
}

/**
 * Pure company-name write validator. Throws OrgNameValidationError with a
 * stable code. Returns the NFC-normalized, trimmed value.
 */
export function parseCompanyName(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new OrgNameValidationError('name_too_short');
  }
  const name = normalizeOrgDisplayName(raw);
  const len = unicodeCodePointLength(name);
  if (len < ORG_NAME_MIN) {
    throw new OrgNameValidationError('name_too_short');
  }
  if (len > ORG_NAME_MAX) {
    throw new OrgNameValidationError('name_too_long');
  }
  if (hasDisallowedOrgNameChars(name)) {
    throw new OrgNameValidationError('name_invalid');
  }
  return name;
}

/**
 * Pure brand-name write validator.
 * - null / undefined / empty / whitespace-only → null (clear)
 * - non-empty → same bounds + char rules as company names
 */
export function parseBrandName(
  raw: string | null | undefined,
): string | null {
  if (raw == null) return null;
  if (typeof raw !== 'string') {
    throw new OrgNameValidationError('name_invalid');
  }
  const brand = normalizeOrgDisplayName(raw);
  if (brand.length === 0) return null;
  const len = unicodeCodePointLength(brand);
  if (len < ORG_NAME_MIN) {
    throw new OrgNameValidationError('name_too_short');
  }
  if (len > ORG_NAME_MAX) {
    throw new OrgNameValidationError('name_too_long');
  }
  if (hasDisallowedOrgNameChars(brand)) {
    throw new OrgNameValidationError('name_invalid');
  }
  return brand;
}

/**
 * Defense-in-depth for renderers and resolveBrandName: strip disallowed legacy
 * characters first, then NFC+trim again (so removals that leave edge spaces are
 * cleaned), then clip oversize brands so overlay/closing-card never receive
 * unbounded text or lone surrogates from UTF-16 clipping.
 */
export function safeBrandName(
  raw: string | null | undefined,
): string | null {
  if (raw == null) return null;
  // Strip first, then re-normalize/trim — never return interior-stripped
  // leftovers with leading/trailing space or un-normalized forms.
  let brand = stripDisallowedOrgNameChars(raw);
  brand = normalizeOrgDisplayName(brand);
  if (brand.length === 0) return null;
  const safe = contextSafeCodePointSlice(brand, ORG_NAME_MAX);
  return safe.length > 0 ? safe : null;
}
