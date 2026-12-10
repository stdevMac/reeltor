/**
 * OPENROUTER_API_KEY validation, shared by the boot guard (main.ts) and the
 * paid-transcription gate (composition.ts).
 *
 * WHY THIS EXISTS: both call sites used to decide "do we have a real key?" with
 * a length heuristic (`key.length > 10`) or bare truthiness. The string
 * `placeholder` is ELEVEN characters and is the established sentinel in this
 * repo (apps/web's env schema defaults OPENROUTER_API_KEY to exactly that), so
 * an unset secret in production read as a REAL key: the runner logged
 * "using OpenRouterClient", the healthcheck went green, and every buyer message
 * 401'd at OpenRouter while the fail-closed guard that exists to catch this
 * never ran.
 *
 * VALIDATION CHOICE: sentinel rejection + a real minimum length, deliberately
 * NOT an `sk-or-` prefix requirement. Operators can point OPENROUTER_API_KEY at
 * an OpenAI-compatible proxy or gateway whose tokens carry a different prefix,
 * and locking those deploys out of booting would be a worse failure than the
 * one being fixed. A live OpenRouter key is `sk-or-v1-` plus 64 hex characters
 * (~73 chars), and proxy tokens are realistically of the same order, so
 * MIN_KEY_LENGTH is set well below any real credential but well above the junk
 * values that actually show up in a half-configured .env.
 *
 * The sentinel list is intentionally short and specific. Every entry is a
 * word that a real credential would not contain; broad matches (for example
 * bare "test" as a substring) are avoided because a false rejection would
 * refuse to boot a correctly configured deploy.
 */

/**
 * Minimum plausible length for a real key or proxy token. Chosen to sit far
 * below a live OpenRouter key (~73 chars) while excluding the short junk that
 * the old `> 10` threshold waved through.
 */
export const MIN_OPENROUTER_KEY_LENGTH = 20;

/** Case-insensitive substrings that mark a value as a not-yet-configured stub. */
const SENTINEL_FRAGMENTS = [
  'placeholder',
  'changeme',
  'change-me',
  'change_me',
  'your-api-key',
  'your_api_key',
  'yourapikey',
  'your-key-here',
  'replace-me',
  'replaceme',
  'replace-with',
  'not-a-real-key',
  'fake-key',
  'dummy-key',
  'test-key',
  'xxxxxxxx',
] as const;

/** Whole values (after trimming, case-insensitive) that are never a credential. */
const SENTINEL_EXACT = [
  'test',
  'todo',
  'none',
  'null',
  'nil',
  'undefined',
  'unset',
  'disabled',
  'example',
  'secret',
  'key',
] as const;

export type OpenRouterKeyRejection = 'missing' | 'placeholder' | 'too-short';

export type OpenRouterKeyResult =
  | { ok: true; key: string }
  | { ok: false; reason: OpenRouterKeyRejection; detail: string };

/**
 * Classify a raw OPENROUTER_API_KEY value. Trims first, so a stray newline from
 * a here-doc / secrets manager never counts toward the length check and never
 * ends up in an Authorization header.
 *
 * `detail` is safe to log: it never echoes the value except for the sentinel
 * fragment that matched (which is by definition not a secret).
 */
export function validateOpenRouterKey(raw: string | undefined): OpenRouterKeyResult {
  const key = (raw ?? '').trim();
  if (key.length === 0) {
    return {
      ok: false,
      reason: 'missing',
      detail: raw === undefined ? 'not set' : 'set to an empty or whitespace-only value',
    };
  }
  const lowered = key.toLowerCase();
  const fragment = SENTINEL_FRAGMENTS.find((s) => lowered.includes(s));
  if (fragment) {
    return {
      ok: false,
      reason: 'placeholder',
      detail: `set to a placeholder value (matched "${fragment}")`,
    };
  }
  if ((SENTINEL_EXACT as readonly string[]).includes(lowered)) {
    return {
      ok: false,
      reason: 'placeholder',
      detail: `set to a placeholder value (matched "${lowered}")`,
    };
  }
  if (key.length < MIN_OPENROUTER_KEY_LENGTH) {
    return {
      ok: false,
      reason: 'too-short',
      detail: `only ${key.length} characters, minimum ${MIN_OPENROUTER_KEY_LENGTH}`,
    };
  }
  return { ok: true, key };
}

/**
 * Trimmed key when the value is usable, otherwise null. Use at call sites that
 * degrade gracefully (skipping a paid call) rather than refusing to boot.
 */
export function usableOpenRouterKey(raw: string | undefined): string | null {
  const result = validateOpenRouterKey(raw);
  return result.ok ? result.key : null;
}

/**
 * Operator-facing explanation for a rejected key, naming the ACTUAL problem
 * (placeholder vs missing vs too short) so a misconfigured deploy is diagnosed
 * from the crash log alone.
 */
export function describeOpenRouterKeyRejection(
  result: Extract<OpenRouterKeyResult, { ok: false }>,
): string {
  return (
    `OPENROUTER_API_KEY is ${result.detail}. Refusing to boot: without a working key ` +
    'every buyer message fails at the model provider and escalates to the agent. ' +
    'Set OPENROUTER_API_KEY to a real key (a live OpenRouter key starts with "sk-or-"; ' +
    'a compatible proxy token of any prefix is accepted as long as it is at least ' +
    `${MIN_OPENROUTER_KEY_LENGTH} characters and is not a placeholder).`
  );
}
