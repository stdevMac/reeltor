/**
 * Shared constant: per-user cookie key that records a deliberate "clear demo"
 * action. Exported from its own module (not from `_actions.ts` which is
 * `'use server'`) so it can be imported safely in both the server action and
 * the RSC page without triggering Next.js's "Server Action must be async" rule.
 */
export function demoClearedCookieKey(userId: string): string {
  return `demo-cleared:${userId}`;
}
