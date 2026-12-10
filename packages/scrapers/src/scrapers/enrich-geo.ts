/**
 * Resolve a map pin for an imported listing: pass through a pin the scraper
 * already extracted (e.g. from a schema.org geo block), otherwise geocode the
 * address. Pure and geocoder-injected so it's fully unit-testable and so the
 * pipeline package stays decoupled from `@reeltor/geo` (the worker wires the
 * real geocoder in).
 */

export type ImportGeocodeFn = (
  query: string,
  market: string | null,
) => Promise<{ lat: number; lng: number } | null>;

export interface ImportGeoMeta {
  lat?: number;
  lng?: number;
  address?: string;
  addressPublicPart?: string;
  neighborhood?: string;
  city?: string;
  market?: string;
}

function validPair(lat: unknown, lng: unknown): lat is number {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/** Join the location-ish fields into one geocoder query, de-duplicated. */
function buildQuery(meta: ImportGeoMeta): string {
  const parts = [meta.address, meta.neighborhood, meta.city, meta.addressPublicPart];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of parts) {
    const v = raw?.trim();
    if (!v) continue;
    const key = v.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out.join(', ');
}

export async function resolveImportGeo(
  meta: ImportGeoMeta,
  geocodeFn: ImportGeocodeFn,
): Promise<{ lat: number; lng: number } | null> {
  // 1. Pass through a pin the scraper already produced, if it's a valid pair.
  if (validPair(meta.lat, meta.lng)) {
    return { lat: meta.lat as number, lng: meta.lng as number };
  }

  // 2. Otherwise geocode the address. No address → no pin (don't call out).
  const query = buildQuery(meta);
  if (!query) return null;

  try {
    const result = await geocodeFn(query, meta.market ?? null);
    if (result && validPair(result.lat, result.lng)) {
      return { lat: result.lat, lng: result.lng };
    }
  } catch {
    // Geocoding must never break an import; degrade to "no pin".
  }
  return null;
}
