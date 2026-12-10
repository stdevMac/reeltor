import { ArrowUpRight } from '@phosphor-icons/react/dist/ssr';
import {
  osmEmbedUrl,
  googleDirectionsUrl,
  osmDirectionsUrl,
} from './map-urls';
import { PublicMap } from './public-map';

interface MapBlockProps {
  lat: number;
  lng: number;
  title: string;
  /** "Get directions" label; when set, renders the directions links. */
  directionsLabel?: string;
}

/**
 * Public-listing map pin. Renders an interactive Leaflet map on the styled
 * CARTO Voyager basemap (see <PublicMap>) — the map itself links out to osm.org
 * — plus one-tap directions (Google / OSM). Leaflet is dynamically imported, so it
 * only loads on listing pages that actually have a pin. A <noscript> OSM-embed
 * iframe is the static fallback for JS-disabled visitors.
 *
 * URL construction lives in ./map-urls (unit-tested); this stays a thin render.
 */
export function MapBlock({
  lat,
  lng,
  title,
  directionsLabel,
}: MapBlockProps) {
  const embedUrl = osmEmbedUrl(lat, lng);

  return (
    <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-surface">
      <PublicMap lat={lat} lng={lng} title={title} />
      <noscript>
        <iframe
          title={title}
          src={embedUrl}
          loading="lazy"
          referrerPolicy="no-referrer"
          sandbox="allow-scripts allow-same-origin"
          className="block h-[280px] w-full md:h-[340px]"
        />
      </noscript>
      {directionsLabel && (
        <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] px-4 py-3 text-xs">
          <span className="text-neutral-400">{directionsLabel}</span>
          <a
            href={googleDirectionsUrl(lat, lng)}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
            className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-white/[0.08] bg-surface-elevated px-3 text-neutral-200 transition-colors duration-150 ease-out hover:border-sand-300/40 hover:bg-surface-hover hover:text-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/60"
          >
            <span>Google Maps</span>
            <ArrowUpRight size={13} aria-hidden="true" />
          </a>
          <a
            href={osmDirectionsUrl(lat, lng)}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
            className="inline-flex min-h-10 items-center gap-1 rounded-lg border border-white/[0.08] bg-surface-elevated px-3 text-neutral-200 transition-colors duration-150 ease-out hover:border-sand-300/40 hover:bg-surface-hover hover:text-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/60"
          >
            <span>OSM</span>
            <ArrowUpRight size={13} aria-hidden="true" />
          </a>
        </div>
      )}
    </div>
  );
}
