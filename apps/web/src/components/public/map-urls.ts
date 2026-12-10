/**
 * Pure URL builders for the public listing map. Kept separate from the
 * component so they can be unit-tested and reused (the component stays a thin,
 * zero-JS render — no map library ships to the public page).
 *
 * Coordinates are emitted at fixed 6-decimal precision so URLs are
 * deterministic and only digits/sign/dot ever reach a query string.
 */

const f = (n: number): string => n.toFixed(6);

/**
 * OpenStreetMap slippy-map embed (iframe) framed on the pin. The bbox spans a
 * ~1.1km square: latitude uses a fixed degree window; longitude is scaled by
 * 1/cos(lat) so the frame stays roughly square away from the equator. The
 * cosine is clamped to avoid a blow-up near the poles.
 */
export function osmEmbedUrl(lat: number, lng: number, latSpan = 0.005): string {
  const cosLat = Math.max(0.05, Math.cos((lat * Math.PI) / 180));
  const lngSpan = latSpan / cosLat;
  const bbox = `${f(lng - lngSpan)},${f(lat - latSpan)},${f(lng + lngSpan)},${f(lat + latSpan)}`;
  const marker = `${f(lat)},${f(lng)}`;
  return (
    'https://www.openstreetmap.org/export/embed.html' +
    `?bbox=${encodeURIComponent(bbox)}&layer=mapnik&marker=${encodeURIComponent(marker)}`
  );
}

/** Deep link to the pin on osm.org (street-level detail). */
export function osmViewUrl(lat: number, lng: number): string {
  return `https://www.openstreetmap.org/?mlat=${f(lat)}&mlon=${f(lng)}#map=17/${f(lat)}/${f(lng)}`;
}

/**
 * Google Maps directions to the pin (no origin — Google fills in the user's
 * location). Uses the documented Maps URLs API, so it works without a key.
 */
export function googleDirectionsUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
    `${f(lat)},${f(lng)}`,
  )}`;
}

/** OpenStreetMap directions to the pin (origin left blank). */
export function osmDirectionsUrl(lat: number, lng: number): string {
  return `https://www.openstreetmap.org/directions?to=${encodeURIComponent(
    `${f(lat)},${f(lng)}`,
  )}`;
}
