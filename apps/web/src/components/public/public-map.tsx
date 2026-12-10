'use client';

import { useEffect, useRef } from 'react';
import 'leaflet/dist/leaflet.css';
import {
  MAP_TILE_URL,
  MAP_TILE_ATTRIBUTION,
  MAP_TILE_SUBDOMAINS,
  MAP_TILE_MAX_ZOOM,
  MAP_PIN_HTML,
  MAP_PIN_SIZE,
  MAP_PIN_ANCHOR,
} from '@/lib/map-tiles';

interface PublicMapProps {
  lat: number;
  lng: number;
  title: string;
}

/**
 * Interactive public-listing map. Leaflet is dynamically imported inside the
 * mount effect, so it never enters SSR or other route bundles — it loads only
 * on a listing page that actually has a pin. Uses the shared CARTO Voyager
 * basemap (see lib/map-tiles). A `<noscript>` OSM-iframe fallback lives in the
 * parent MapBlock, so no-JS visitors still get a static map.
 */
export function PublicMap({ lat, lng, title }: PublicMapProps) {
  const elRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<import('leaflet').Map | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const L = (await import('leaflet')).default;
      if (cancelled || !elRef.current || mapRef.current) return;

      const map = L.map(elRef.current, {
        center: [lat, lng],
        zoom: 15,
        scrollWheelZoom: false,
        attributionControl: true,
      });
      L.tileLayer(MAP_TILE_URL, {
        maxZoom: MAP_TILE_MAX_ZOOM,
        subdomains: MAP_TILE_SUBDOMAINS,
        attribution: MAP_TILE_ATTRIBUTION,
        detectRetina: true,
      }).addTo(map);

      const icon = L.divIcon({
        className: 'reeltor-pin',
        html: MAP_PIN_HTML,
        iconSize: MAP_PIN_SIZE,
        iconAnchor: MAP_PIN_ANCHOR,
      });
      L.marker([lat, lng], { icon, keyboard: false }).addTo(map);

      mapRef.current = map;
      // Recompute size once mounted (the container can animate in).
      setTimeout(() => map.invalidateSize(), 0);
    })();

    return () => {
      cancelled = true;
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
      }
    };
  }, [lat, lng]);

  return (
    <div
      ref={elRef}
      role="img"
      aria-label={title}
      className="h-[280px] w-full md:h-[340px]"
      // Leaflet panes assign their own z-index; keep them below app chrome.
      style={{ zIndex: 0 }}
    />
  );
}
