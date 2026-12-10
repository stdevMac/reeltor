/**
 * Shared basemap-tile configuration for every map in the app (the public
 * listing map and the listing-form location picker), so they look identical
 * and a style change is a one-place edit.
 *
 * Default: CARTO **Voyager** raster basemap — a bright, modern, Google-Maps-like
 * style — served key-free off `*.basemaps.cartocdn.com` (attribution required:
 * © OpenStreetMap contributors © CARTO). Allow-listed in the CSP `img-src`.
 *
 * Overridable via `NEXT_PUBLIC_MAP_TILE_*` env vars so a premium provider
 * (MapTiler, Stadia, Mapbox raster) can be slotted in without code changes. If
 * you point the URL at a new host, add that host to `img-src` in
 * `src/lib/csp.ts`.
 *
 * BUILD TIME, genuinely. This module has no `'use client'` of its own, but the
 * only consumers are client components (`components/public/public-map.tsx` and
 * `app/[locale]/app/listings/_location-picker.tsx`), so it lands in the browser
 * bundle and Next inlines the three reads below as string constants. The
 * container's runtime .env cannot change them, so they are passed into the
 * image as build args (`ARG`/`ENV` in apps/web/Dockerfile, wired from
 * `web.build.args` in docker-compose.prod.yml) and an override needs a rebuild.
 * Empty is falsy, so an unset arg still falls through to the CARTO default.
 * Enforced by apps/web/tests/client-env-build-args.test.ts.
 */

export const MAP_TILE_URL =
  process.env.NEXT_PUBLIC_MAP_TILE_URL ||
  'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png';

export const MAP_TILE_ATTRIBUTION =
  process.env.NEXT_PUBLIC_MAP_TILE_ATTRIBUTION ||
  '&copy; OpenStreetMap &copy; CARTO';

export const MAP_TILE_SUBDOMAINS =
  process.env.NEXT_PUBLIC_MAP_TILE_SUBDOMAINS || 'abcd';

export const MAP_TILE_MAX_ZOOM = 20;

/**
 * Brand map marker as inline SVG (a sand teardrop with a dark core). Used as a
 * Leaflet `divIcon` so we never depend on Leaflet's bundler-broken default
 * marker images. Reads well on both light (Voyager/Positron) and dark basemaps.
 */
export const MAP_PIN_HTML = `
<svg width="30" height="42" viewBox="0 0 30 42" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <path d="M15 41C15 41 28 25.5 28 14.5C28 6.49187 21.732 0 15 0C8.26801 0 2 6.49187 2 14.5C2 25.5 15 41 15 41Z" fill="#E7D8B8" stroke="#0B0B0C" stroke-width="1.5"/>
  <circle cx="15" cy="14.5" r="5" fill="#0B0B0C"/>
</svg>`;

export const MAP_PIN_SIZE: [number, number] = [30, 42];
export const MAP_PIN_ANCHOR: [number, number] = [15, 41];
