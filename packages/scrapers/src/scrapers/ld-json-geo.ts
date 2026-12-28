import { jsonLdBlocks } from './html';

/**
 * Extract a map pin from a page's schema.org `ld+json` blocks, when present.
 *
 * Many listing portals embed a `geo: { latitude, longitude }` (a
 * `GeoCoordinates` object) on the realty/Place node. When they do it's the
 * most accurate coordinate we can get — better than geocoding the address —
 * and it's free. When they don't, the worker falls back to geocoding.
 *
 * Returns the first in-range pin found across all ld+json blocks, skipping the
 * agency's own (its office is not the property), or undefined. Never throws (malformed JSON blocks are skipped).
 */
export function extractLdJsonGeo(
  html: string,
): { lat: number; lng: number } | undefined {
  for (const block of jsonLdBlocks(html)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(block.trim());
    } catch {
      continue;
    }
    const found = findGeo(parsed);
    if (found) return found;
  }
  return undefined;
}

/** The agency or person selling the property, not the property itself. */
export function isAgencyNode(obj: Record<string, unknown>): boolean {
  const types = Array.isArray(obj['@type']) ? obj['@type'] : [obj['@type']];
  return types.some(
    (t) => typeof t === 'string' && /(?:agent|organization|business|corporation|person)$/i.test(t),
  );
}

/** Recursively search a parsed ld+json value for a usable `geo` coordinate. */
export function findGeo(value: unknown, depth = 0): { lat: number; lng: number } | undefined {
  if (depth > 6 || value === null || typeof value !== 'object') return undefined;

  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findGeo(item, depth + 1);
      if (hit) return hit;
    }
    return undefined;
  }

  const obj = value as Record<string, unknown>;
  if (isAgencyNode(obj)) return undefined;

  // A direct GeoCoordinates-shaped object.
  const direct = readCoords(obj);
  if (direct) return direct;

  // A `geo` property holding (or nesting) coordinates.
  if (obj.geo !== undefined) {
    const fromGeo = findGeo(obj.geo, depth + 1);
    if (fromGeo) return fromGeo;
  }

  // Otherwise descend into nested objects/arrays (e.g. @graph, address).
  for (const [key, v] of Object.entries(obj)) {
    if (key === 'geo') continue; // already handled
    if (v && typeof v === 'object') {
      const hit = findGeo(v, depth + 1);
      if (hit) return hit;
    }
  }
  return undefined;
}

function readCoords(obj: Record<string, unknown>): { lat: number; lng: number } | undefined {
  const lat = toNum(obj.latitude);
  const lng = toNum(obj.longitude);
  if (lat === undefined || lng === undefined) return undefined;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return undefined;
  // (0,0) is the Gulf-of-Guinea null island — almost always a placeholder, not
  // a real listing. Reject it so we geocode the address instead.
  if (lat === 0 && lng === 0) return undefined;
  return { lat, lng };
}

function toNum(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = Number.parseFloat(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}
