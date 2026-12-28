/**
 * Shared __NEXT_DATA__ reader for Next.js-rendered portals.
 *
 * Two pieces, deliberately separate:
 *   extractNextData  parses the script tag, never throws.
 *   findNodeByShape  locates the listing object by the keys it carries rather
 *                    than by a fixed path, so a portal moving the object one
 *                    level deeper does not silently return an empty listing.
 *
 * Framework-free and DOM-free: parsing happens on the HTML string exactly like
 * every other scraper in this directory, so the tests need no browser.
 */
import { elements } from './html';

export type JsonObject = Record<string, unknown>;

function nextDataText(html: string): string | undefined {
  for (const { tag, text } of elements(html, 'script')) {
    if (tag.includes('id="__NEXT_DATA__"') && tag.includes('type="application/json"')) return text;
  }
  return undefined;
}

export function extractNextData(html: string): JsonObject | null {
  const raw = nextDataText(html);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw.trim());
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as JsonObject)
      : null;
  } catch {
    return null;
  }
}

/** Bound the walk so a pathological payload cannot pin a worker CPU. */
const MAX_VISITED_NODES = 20_000;

/**
 * Breadth-first search for the first object satisfying `matches`. Breadth-first
 * on purpose: the listing object sits near the top of the tree, while similar
 * shapes (recommended listings, carousels) sit deeper.
 */
export function findNodeByShape(
  root: unknown,
  matches: (node: JsonObject) => boolean,
): JsonObject | null {
  const queue: unknown[] = [root];
  const seen = new Set<unknown>();
  let visited = 0;
  // `shift` would move the whole queue each time.
  for (let next = 0; next < queue.length && visited < MAX_VISITED_NODES; next++) {
    const node = queue[next];
    if (node === null || typeof node !== 'object') continue;
    if (seen.has(node)) continue;
    seen.add(node);
    visited += 1;
    if (Array.isArray(node)) {
      for (const item of node) queue.push(item);
      continue;
    }
    const obj = node as JsonObject;
    try {
      if (matches(obj)) return obj;
    } catch {
      // A predicate that trips on an unexpected value must not abort the walk.
    }
    for (const value of Object.values(obj)) queue.push(value);
  }
  return null;
}

/** Read a nested string/number field defensively. */
export function str(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.replace(/\s+/g, ' ').trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

/** First positive finite number in an array-or-scalar field. */
export function firstPositive(value: unknown): number | undefined {
  const list = Array.isArray(value) ? value : [value];
  for (const v of list) {
    const n = typeof v === 'string' ? Number(v.replace(/[^\d.]/g, '')) : v;
    if (typeof n === 'number' && Number.isFinite(n) && n > 0) return n;
  }
  return undefined;
}
