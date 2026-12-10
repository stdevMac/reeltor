import { marketCountryCode, type GeoMarket } from './markets';

export type { GeoMarket } from './markets';

export interface GeoResult {
  /** Latitude, validated to [-90, 90]. */
  lat: number;
  /** Longitude, validated to [-180, 180]. */
  lng: number;
  /** Human-readable label from the provider (e.g. full formatted address). */
  displayName: string;
  /** Provider confidence, normalized to [0, 1]. */
  confidence: number;
}

export interface GeocodeOptions {
  /** Bias results to this market's country. */
  market?: GeoMarket | null;
  /** Abort the request from the caller (composes with the internal timeout). */
  signal?: AbortSignal;
  /** Per-request timeout; defaults to 8s. */
  timeoutMs?: number;
  /**
   * Minimum spacing between outbound requests, enforced process-wide. Defaults
   * to 1000ms to honor Nominatim's ≤1 req/s policy. Tests pass 0.
   */
  minIntervalMs?: number;
  /** Injected fetch (tests). Defaults to global `fetch`. */
  fetchImpl?: typeof fetch;
}

interface GeocoderConfig {
  searchUrl: string;
  reverseUrl: string;
  email: string | null;
  apiKey: string | null;
  userAgent: string;
}

const DEFAULT_SEARCH_URL = 'https://nominatim.openstreetmap.org/search';
const DEFAULT_USER_AGENT = 'Realtor/1.0 (self-hosted listings maps)';

const GEOCODER_SETTING_KEYS = [
  'GEOCODER_BASE_URL',
  'GEOCODER_REVERSE_URL',
  'GEOCODER_EMAIL',
  'GEOCODER_API_KEY',
  'GEOCODER_USER_AGENT',
] as const;

/**
 * Resolve provider config from live `instance_settings` → `process.env` → defaults.
 * Safely falls back to `process.env` in DB-free unit tests. Defaults target
 * key-free Nominatim so the feature works with zero configuration.
 */
async function resolveConfig(): Promise<GeocoderConfig> {
  let live: Partial<Record<(typeof GEOCODER_SETTING_KEYS)[number], string | undefined>> = {};
  try {
    const mod = await import('@reeltor/db');
    if (typeof mod.getSettings === 'function') {
      live = await mod.getSettings(GEOCODER_SETTING_KEYS);
    }
  } catch {
    // DB-free unit tests fall back to process.env.
  }
  const searchUrl =
    live.GEOCODER_BASE_URL?.trim() ||
    process.env.GEOCODER_BASE_URL?.trim() ||
    DEFAULT_SEARCH_URL;
  const reverseUrl =
    live.GEOCODER_REVERSE_URL?.trim() ||
    process.env.GEOCODER_REVERSE_URL?.trim() ||
    searchUrl.replace(/\/search\b/, '/reverse');
  return {
    searchUrl,
    reverseUrl,
    email: live.GEOCODER_EMAIL?.trim() || process.env.GEOCODER_EMAIL?.trim() || null,
    apiKey: live.GEOCODER_API_KEY?.trim() || process.env.GEOCODER_API_KEY?.trim() || null,
    userAgent:
      live.GEOCODER_USER_AGENT?.trim() ||
      process.env.GEOCODER_USER_AGENT?.trim() ||
      DEFAULT_USER_AGENT,
  };
}

// ── Process-wide throttle ────────────────────────────────────────────────
// A single promise chain serializes outbound geocode/reverse calls and spaces
// them by `minIntervalMs`. Nominatim's usage policy caps clients at ~1 req/s;
// violating it gets the shared instance blocked, which would silently kill the
// feature. Cheap insurance given our low call volume.
let throttleChain: Promise<void> = Promise.resolve();
let lastRequestAt = 0;

function throttle(minIntervalMs: number): Promise<void> {
  if (minIntervalMs <= 0) return Promise.resolve();
  const run = throttleChain.then(async () => {
    const wait = lastRequestAt + minIntervalMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastRequestAt = Date.now();
  });
  // Keep the chain alive even if a turn rejects (it never should).
  throttleChain = run.catch(() => undefined);
  return run;
}

function inLatRange(n: number): boolean {
  return Number.isFinite(n) && n >= -90 && n <= 90;
}
function inLngRange(n: number): boolean {
  return Number.isFinite(n) && n >= -180 && n <= 180;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

/** Compose the caller's signal with an internal timeout signal. */
function withTimeout(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cancel: () => void } {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  return {
    signal: ctrl.signal,
    cancel: () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    },
  };
}

interface NominatimSearchRow {
  lat?: unknown;
  lon?: unknown;
  display_name?: unknown;
  importance?: unknown;
}

/**
 * Forward-geocode a free-text query to a single best coordinate. Returns null
 * for a blank query, an empty/failed result, out-of-range coordinates, or ANY
 * error — geocoding must never throw into a listing save or import job.
 */
export async function geocode(
  query: string,
  opts: GeocodeOptions = {},
): Promise<GeoResult | null> {
  const q = query?.trim();
  if (!q) return null;

  const cfg = await resolveConfig();
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 8000;
  const minIntervalMs = opts.minIntervalMs ?? 1000;

  const url = new URL(cfg.searchUrl);
  url.searchParams.set('q', q);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('limit', '1');
  url.searchParams.set('addressdetails', '0');
  const cc = marketCountryCode(opts.market);
  if (cc) url.searchParams.set('countrycodes', cc);
  if (cfg.email) url.searchParams.set('email', cfg.email);
  if (cfg.apiKey) url.searchParams.set('key', cfg.apiKey);

  await throttle(minIntervalMs);
  const { signal, cancel } = withTimeout(opts.signal, timeoutMs);
  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': cfg.userAgent, Accept: 'application/json' },
      signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as unknown;
    if (!Array.isArray(data) || data.length === 0) return null;
    const row = data[0] as NominatimSearchRow;
    const lat = Number.parseFloat(String(row.lat));
    const lng = Number.parseFloat(String(row.lon));
    if (!inLatRange(lat) || !inLngRange(lng)) return null;
    const importance = Number.parseFloat(String(row.importance));
    return {
      lat,
      lng,
      displayName:
        typeof row.display_name === 'string' && row.display_name.length > 0
          ? row.display_name
          : q,
      // Nominatim `importance` is already ~[0,1]; default mid when absent.
      confidence: Number.isFinite(importance) ? clamp01(importance) : 0.5,
    };
  } catch {
    return null;
  } finally {
    cancel();
  }
}

interface NominatimReverseResult {
  display_name?: unknown;
}

/**
 * Reverse-geocode a coordinate to a display name. Returns null for
 * out-of-range input (without a network call) or any provider error.
 */
export async function reverseGeocode(
  lat: number,
  lng: number,
  opts: GeocodeOptions = {},
): Promise<{ displayName: string } | null> {
  if (!inLatRange(lat) || !inLngRange(lng)) return null;

  const cfg = await resolveConfig();
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 8000;
  const minIntervalMs = opts.minIntervalMs ?? 1000;

  const url = new URL(cfg.reverseUrl);
  url.searchParams.set('lat', String(lat));
  url.searchParams.set('lon', String(lng));
  url.searchParams.set('format', 'jsonv2');
  if (cfg.email) url.searchParams.set('email', cfg.email);
  if (cfg.apiKey) url.searchParams.set('key', cfg.apiKey);

  await throttle(minIntervalMs);
  const { signal, cancel } = withTimeout(opts.signal, timeoutMs);
  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': cfg.userAgent, Accept: 'application/json' },
      signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as NominatimReverseResult;
    const name = typeof data.display_name === 'string' ? data.display_name : '';
    if (!name) return null;
    return { displayName: name };
  } catch {
    return null;
  } finally {
    cancel();
  }
}
