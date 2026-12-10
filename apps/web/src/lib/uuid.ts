const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Guard for `[id]` route params before they reach a `uuid` column. Postgres
 * rejects non-UUID text with a query error, which surfaces as a 500 error
 * boundary instead of the 404 a typo (or a stale link) deserves.
 */
export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}
