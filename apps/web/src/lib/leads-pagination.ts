/**
 * Keyset pagination is one-way by construction, so "Back" needs the ancestor
 * cursors carried in the URL. They live in a `stack` query param joined by '~'
 * (not a base64url character, so it can never appear inside a cursor).
 *
 * The stack is capped: a user who clicks Load more forever must not build an
 * unbounded URL. Past the cap the oldest entries are dropped, which degrades
 * Back to "as far as we still remember", never to a broken page.
 */
export const CURSOR_STACK_MAX = 20;
const STACK_SEPARATOR = '~';
const BASE64URL = /^[A-Za-z0-9_-]+$/;

export function parseCursorStack(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return raw
    .split(STACK_SEPARATOR)
    .filter((entry) => entry.length > 0 && BASE64URL.test(entry))
    .slice(-CURSOR_STACK_MAX);
}

export function serializeCursorStack(stack: string[]): string {
  return stack.join(STACK_SEPARATOR);
}

export function pushCursor(stack: string[], cursor: string): string[] {
  return [...stack, cursor].slice(-CURSOR_STACK_MAX);
}

export function popCursor(stack: string[]): { cursor: string | null; stack: string[] } {
  if (stack.length === 0) return { cursor: null, stack: [] };
  return { cursor: stack[stack.length - 1]!, stack: stack.slice(0, -1) };
}
