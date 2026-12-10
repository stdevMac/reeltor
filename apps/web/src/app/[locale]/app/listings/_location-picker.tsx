'use client';

import { useEffect, useRef, useState } from 'react';
import type { MarketCode } from '@reeltor/listings/markets';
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
import { APP_EYEBROW } from '@/components/app-chrome';

export interface LocationPickerLabels {
  /** Section heading, e.g. "Ubicación en el mapa". */
  coords: string;
  lat: string;
  lng: string;
  /** "Locate from the address" button. */
  locate: string;
  locating: string;
  /** Helper under the map: drag the pin / tap to place. */
  mapHint: string;
  clearPin: string;
  /** Toggle that reveals the raw numeric inputs. */
  advanced: string;
  /** Shown when geocoding finds nothing. */
  notFound: string;
  /** Shown when the geocode request itself fails. */
  geoError: string;
  /** Tiny status when no pin is set yet. */
  noPin: string;
}

interface LocationPickerProps {
  initialLat?: number | null;
  initialLng?: number | null;
  market: MarketCode;
  labels: LocationPickerLabels;
}

// Sensible map centers when a listing has no pin yet — the market's main city.
const MARKET_CENTER: Record<MarketCode, [number, number]> = {
  AR: [-34.6037, -58.3816], // Buenos Aires
  BR: [-23.5505, -46.6333], // São Paulo
  UAE: [25.2048, 55.2708], // Dubai
  US: [40.7128, -74.006], // New York
  MX: [19.4326, -99.1332], // Mexico City
  ES: [40.4168, -3.7038], // Madrid
  UK: [51.5074, -0.1278], // London
};

type LeafletBundle = {
  map: import('leaflet').Map;
  marker: import('leaflet').Marker;
};

function inLat(n: number): boolean {
  return Number.isFinite(n) && n >= -90 && n <= 90;
}
function inLng(n: number): boolean {
  return Number.isFinite(n) && n >= -180 && n <= 180;
}

export function LocationPicker({
  initialLat,
  initialLng,
  market,
  labels,
}: LocationPickerProps) {
  const hasInitial = initialLat != null && initialLng != null;
  const [lat, setLat] = useState<number | null>(hasInitial ? initialLat! : null);
  const [lng, setLng] = useState<number | null>(hasInitial ? initialLng! : null);
  const [status, setStatus] = useState<'idle' | 'locating' | 'notFound' | 'error'>(
    'idle',
  );
  const [showAdvanced, setShowAdvanced] = useState(false);

  const mapElRef = useRef<HTMLDivElement>(null);
  const leafletRef = useRef<LeafletBundle | null>(null);

  // Initialize the Leaflet map exactly once, client-side (Leaflet touches
  // `window`, so it must be dynamically imported inside an effect).
  useEffect(() => {
    let cancelled = false;
    let ro: ResizeObserver | null = null;
    void (async () => {
      const L = (await import('leaflet')).default;
      if (cancelled || !mapElRef.current || leafletRef.current) return;

      const center: [number, number] =
        lat != null && lng != null
          ? [lat, lng]
          : (MARKET_CENTER[market] ?? MARKET_CENTER.US);
      const zoom = lat != null && lng != null ? 15 : 11;

      const map = L.map(mapElRef.current, {
        center,
        zoom,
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
      const marker = L.marker(center, { draggable: true, icon }).addTo(map);
      if (lat == null || lng == null) marker.setOpacity(0);

      // User gestures move the pin but do NOT recenter (avoids jank mid-drag).
      marker.on('dragend', () => {
        const p = marker.getLatLng();
        marker.setOpacity(1);
        setLat(p.lat);
        setLng(p.lng);
        setStatus('idle');
      });
      map.on('click', (e: import('leaflet').LeafletMouseEvent) => {
        marker.setLatLng(e.latlng);
        marker.setOpacity(1);
        setLat(e.latlng.lat);
        setLng(e.latlng.lng);
        setStatus('idle');
      });

      leafletRef.current = { map, marker };
      // Leaflet sometimes mis-sizes when its container animates in (collapsible
      // sections); nudge it to recompute once mounted.
      setTimeout(() => map.invalidateSize(), 0);

      // A8: when the picker lives inside a tab that toggles `hidden`, the map can
      // initialize against a zero-size container and render grey until a manual
      // interaction. Recompute the size whenever the container's box changes
      // (display:none -> visible fires this).
      ro = typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => map.invalidateSize())
        : null;
      if (ro && mapElRef.current) ro.observe(mapElRef.current);
    })();

    return () => {
      cancelled = true;
      ro?.disconnect();
      if (leafletRef.current) {
        leafletRef.current.map.remove();
        leafletRef.current = null;
      }
    };
    // Intentionally run once; programmatic updates are handled imperatively.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Move the pin programmatically (geocode / manual entry) and recenter. */
  function placePin(nextLat: number, nextLng: number) {
    setLat(nextLat);
    setLng(nextLng);
    const lf = leafletRef.current;
    if (lf) {
      lf.marker.setLatLng([nextLat, nextLng]);
      lf.marker.setOpacity(1);
      lf.map.setView([nextLat, nextLng], Math.max(lf.map.getZoom(), 15));
    }
  }

  function clearPin() {
    setLat(null);
    setLng(null);
    setStatus('idle');
    const lf = leafletRef.current;
    if (lf) lf.marker.setOpacity(0);
  }

  async function locateFromAddress() {
    // Read the current address straight from the form inputs (uncontrolled),
    // so the picker stays decoupled from the form's state.
    const addr =
      (document.getElementById('addressFull') as HTMLTextAreaElement | HTMLInputElement | null)
        ?.value ?? '';
    const hood =
      (document.getElementById('neighborhood') as HTMLInputElement | null)?.value ?? '';
    const query = [addr, hood].map((s) => s.trim()).filter(Boolean).join(', ');
    if (!query) {
      setStatus('notFound');
      return;
    }
    setStatus('locating');
    // Never let the button spin forever — bound the request so a slow/hung
    // backend surfaces a retryable error instead of an indefinite "Locating…".
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const res = await fetch('/api/geo/geocode', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query, market }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        setStatus('error');
        return;
      }
      const data = (await res.json()) as
        | { lat: number; lng: number; displayName?: string }
        | { result: null };
      if ('lat' in data && inLat(data.lat) && inLng(data.lng)) {
        placePin(data.lat, data.lng);
        setStatus('idle');
      } else {
        setStatus('notFound');
      }
    } catch {
      setStatus('error');
    } finally {
      clearTimeout(timer);
    }
  }

  function onAdvancedChange(which: 'lat' | 'lng', raw: string) {
    const v = raw.trim();
    const n = v.length ? Number(v) : NaN;
    const valid = which === 'lat' ? inLat(n) : inLng(n);
    const nextLat = which === 'lat' ? (valid ? n : null) : lat;
    const nextLng = which === 'lng' ? (valid ? n : null) : lng;
    if (nextLat != null && nextLng != null) {
      placePin(nextLat, nextLng);
    } else {
      // Only one coordinate present (or cleared) — keep state in sync but don't
      // move/show the pin until both are valid.
      setLat(nextLat);
      setLng(nextLng);
      const lf = leafletRef.current;
      if (lf && (nextLat == null || nextLng == null)) lf.marker.setOpacity(0);
    }
  }

  const statusMessage =
    status === 'notFound'
      ? labels.notFound
      : status === 'error'
        ? labels.geoError
        : null;

  return (
    <div>
      <div className={`mb-2 ${APP_EYEBROW} text-neutral-500`}>
        {labels.coords}
      </div>

      {/* Hidden inputs are the source of truth the server action reads. */}
      <input type="hidden" name="lat" value={lat ?? ''} readOnly />
      <input type="hidden" name="lng" value={lng ?? ''} readOnly />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={locateFromAddress}
          disabled={status === 'locating'}
          className="rounded-md border border-white/10 bg-white/[0.03] px-3 py-1.5 text-[12.5px] text-neutral-200 outline-none transition hover:border-sand-300/60 hover:bg-white/[0.06] focus-visible:ring-2 focus-visible:ring-sand-300/60 disabled:opacity-60"
        >
          {status === 'locating' ? labels.locating : labels.locate}
        </button>
        {lat != null && lng != null ? (
          <button
            type="button"
            onClick={clearPin}
            className="rounded-md border border-white/10 px-3 py-1.5 text-[12.5px] text-neutral-400 outline-none transition hover:border-white/30 hover:text-neutral-200 focus-visible:ring-2 focus-visible:ring-sand-300/60"
          >
            {labels.clearPin}
          </button>
        ) : (
          <span className={`${APP_EYEBROW} text-neutral-500`}>
            {labels.noPin}
          </span>
        )}
      </div>

      <div
        ref={mapElRef}
        className="h-[300px] w-full overflow-hidden rounded-xl border border-white/10 bg-white/[0.02]"
        // Leaflet panes set their own z-index; keep them under app chrome.
        style={{ zIndex: 0 }}
      />

      <p className="mt-2 text-[12px] text-neutral-500">{labels.mapHint}</p>
      {statusMessage && (
        <p role="status" className="mt-1 text-[12px] text-amber-300/90">
          {statusMessage}
        </p>
      )}

      <button
        type="button"
        onClick={() => setShowAdvanced((s) => !s)}
        aria-expanded={showAdvanced}
        className="mt-3 font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-500 underline-offset-4 outline-none transition hover:text-neutral-300 focus-visible:underline"
      >
        {labels.advanced}
      </button>
      {showAdvanced && (
        <div className="mt-3 grid grid-cols-1 gap-5 md:grid-cols-2">
          <label htmlFor="lat-manual" className="grid grid-cols-1 gap-1.5">
            <span className={`${APP_EYEBROW} text-neutral-400`}>
              {labels.lat}
            </span>
            <input
              id="lat-manual"
              type="number"
              step="any"
              min="-90"
              max="90"
              inputMode="decimal"
              placeholder="-34.5879"
              value={lat ?? ''}
              onChange={(e) => onAdvancedChange('lat', e.target.value)}
              className="w-full rounded-md border border-white/10 bg-white/[0.02] px-3 py-2 text-[14.5px] text-neutral-100 placeholder:text-neutral-500 outline-none transition focus:border-sand-300/60 focus:bg-white/[0.04]"
            />
          </label>
          <label htmlFor="lng-manual" className="grid grid-cols-1 gap-1.5">
            <span className={`${APP_EYEBROW} text-neutral-400`}>
              {labels.lng}
            </span>
            <input
              id="lng-manual"
              type="number"
              step="any"
              min="-180"
              max="180"
              inputMode="decimal"
              placeholder="-58.4192"
              value={lng ?? ''}
              onChange={(e) => onAdvancedChange('lng', e.target.value)}
              className="w-full rounded-md border border-white/10 bg-white/[0.02] px-3 py-2 text-[14.5px] text-neutral-100 placeholder:text-neutral-500 outline-none transition focus:border-sand-300/60 focus:bg-white/[0.04]"
            />
          </label>
        </div>
      )}
    </div>
  );
}
