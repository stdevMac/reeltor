import { describe, it, expect, vi } from 'vitest';
import { geocode, reverseGeocode } from '../src/geo/index';

/**
 * Build a fake `fetch` that records the call and returns a canned,
 * Response-shaped object. Lets us assert the request URL/headers and the
 * parsing/resilience behaviour without any network.
 */
function fakeFetch(
  body: unknown,
  init?: { ok?: boolean; status?: number; throws?: unknown; json?: () => never },
) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const impl = vi.fn(async (url: string | URL, opts?: { headers?: Record<string, string> }) => {
    calls.push({ url: String(url), headers: opts?.headers ?? {} });
    if (init?.throws) throw init.throws;
    return {
      ok: init?.ok ?? true,
      status: init?.status ?? 200,
      json: init?.json ?? (async () => body),
      text: async () => JSON.stringify(body),
    } as unknown as Response;
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

const NOMINATIM_HIT = [
  {
    lat: '-34.587900',
    lon: '-58.419200',
    display_name: 'Av. Santa Fe 1234, Recoleta, CABA, Argentina',
    importance: 0.62,
  },
];

const BASE_OPTS = { minIntervalMs: 0 } as const;

describe('geocode', () => {
  it('parses the first Nominatim result into a GeoResult', async () => {
    const { impl } = fakeFetch(NOMINATIM_HIT);
    const r = await geocode('Av. Santa Fe 1234, CABA', { ...BASE_OPTS, fetchImpl: impl });
    expect(r).not.toBeNull();
    expect(r!.lat).toBeCloseTo(-34.5879, 4);
    expect(r!.lng).toBeCloseTo(-58.4192, 4);
    expect(r!.displayName).toMatch(/Recoleta/);
    expect(r!.confidence).toBeCloseTo(0.62, 5);
  });

  it('biases by market via countrycodes and asks for one structured result', async () => {
    const { impl, calls } = fakeFetch(NOMINATIM_HIT);
    await geocode('Palermo', { ...BASE_OPTS, market: 'AR', fetchImpl: impl });
    const url = calls[0]!.url;
    expect(url).toContain('countrycodes=ar');
    expect(url).toContain('format=jsonv2');
    expect(url).toContain('limit=1');
    expect(url).toMatch(/q=Palermo/i);
  });

  it('maps every market to its ISO country code', async () => {
    const cases: Array<['AR' | 'BR' | 'UAE' | 'US' | 'MX' | 'ES' | 'UK', string]> = [
      ['AR', 'ar'],
      ['BR', 'br'],
      ['UAE', 'ae'],
      ['US', 'us'],
      ['MX', 'mx'],
      ['ES', 'es'],
      ['UK', 'gb'],
    ];
    for (const [market, cc] of cases) {
      const { impl, calls } = fakeFetch(NOMINATIM_HIT);
      await geocode('x', { ...BASE_OPTS, market, fetchImpl: impl });
      expect(calls[0]!.url).toContain(`countrycodes=${cc}`);
    }
  });

  it('sends a descriptive User-Agent (Nominatim ToS)', async () => {
    const { impl, calls } = fakeFetch(NOMINATIM_HIT);
    await geocode('x', { ...BASE_OPTS, fetchImpl: impl });
    const ua = calls[0]!.headers['User-Agent'] ?? calls[0]!.headers['user-agent'];
    expect(ua).toBeTruthy();
    expect(ua).toMatch(/realtor/i);
    expect(ua).toMatch(/self-hosted/i);
  });

  it('returns null for a blank query without calling fetch', async () => {
    const { impl, calls } = fakeFetch(NOMINATIM_HIT);
    expect(await geocode('   ', { ...BASE_OPTS, fetchImpl: impl })).toBeNull();
    expect(calls.length).toBe(0);
  });

  it('returns null on a non-200 response', async () => {
    const { impl } = fakeFetch([], { ok: false, status: 429 });
    expect(await geocode('x', { ...BASE_OPTS, fetchImpl: impl })).toBeNull();
  });

  it('returns null when the result set is empty', async () => {
    const { impl } = fakeFetch([]);
    expect(await geocode('nowhere at all', { ...BASE_OPTS, fetchImpl: impl })).toBeNull();
  });

  it('returns null for out-of-range coordinates', async () => {
    const { impl } = fakeFetch([{ lat: '999', lon: '0', display_name: 'bad' }]);
    expect(await geocode('x', { ...BASE_OPTS, fetchImpl: impl })).toBeNull();
  });

  it('never throws — a fetch error degrades to null', async () => {
    const { impl } = fakeFetch(null, { throws: new Error('network down') });
    await expect(geocode('x', { ...BASE_OPTS, fetchImpl: impl })).resolves.toBeNull();
  });

  it('never throws — malformed JSON degrades to null', async () => {
    const { impl } = fakeFetch(null, {
      json: () => {
        throw new Error('not json');
      },
    });
    await expect(geocode('x', { ...BASE_OPTS, fetchImpl: impl })).resolves.toBeNull();
  });

  it('honors a custom base URL from env', async () => {
    const prev = process.env.GEOCODER_BASE_URL;
    process.env.GEOCODER_BASE_URL = 'https://geo.example.test/search';
    try {
      const { impl, calls } = fakeFetch(NOMINATIM_HIT);
      await geocode('x', { ...BASE_OPTS, fetchImpl: impl });
      expect(calls[0]!.url.startsWith('https://geo.example.test/search')).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.GEOCODER_BASE_URL;
      else process.env.GEOCODER_BASE_URL = prev;
    }
  });

  it('appends an API key when GEOCODER_API_KEY is set', async () => {
    const prev = process.env.GEOCODER_API_KEY;
    process.env.GEOCODER_API_KEY = 'secret-key';
    try {
      const { impl, calls } = fakeFetch(NOMINATIM_HIT);
      await geocode('x', { ...BASE_OPTS, fetchImpl: impl });
      expect(calls[0]!.url).toContain('key=secret-key');
    } finally {
      if (prev === undefined) delete process.env.GEOCODER_API_KEY;
      else process.env.GEOCODER_API_KEY = prev;
    }
  });

  it('clamps confidence into [0,1] and defaults when importance is absent', async () => {
    const { impl } = fakeFetch([
      { lat: '0', lon: '0', display_name: 'origin' },
    ]);
    const r = await geocode('x', { ...BASE_OPTS, fetchImpl: impl });
    expect(r!.confidence).toBeGreaterThanOrEqual(0);
    expect(r!.confidence).toBeLessThanOrEqual(1);
  });
});

describe('reverseGeocode', () => {
  it('returns a display name for valid coordinates', async () => {
    const { impl, calls } = fakeFetch({
      display_name: '1600 Amphitheatre Pkwy, Mountain View, CA, USA',
    });
    const r = await reverseGeocode(37.422, -122.084, { ...BASE_OPTS, fetchImpl: impl });
    expect(r).not.toBeNull();
    expect(r!.displayName).toMatch(/Mountain View/);
    expect(calls[0]!.url).toContain('lat=37.422');
    expect(calls[0]!.url).toContain('lon=-122.084');
  });

  it('returns null for out-of-range input without calling fetch', async () => {
    const { impl, calls } = fakeFetch({ display_name: 'x' });
    expect(await reverseGeocode(91, 0, { ...BASE_OPTS, fetchImpl: impl })).toBeNull();
    expect(calls.length).toBe(0);
  });

  it('never throws on a provider error', async () => {
    const { impl } = fakeFetch(null, { throws: new Error('boom') });
    await expect(reverseGeocode(0, 0, { ...BASE_OPTS, fetchImpl: impl })).resolves.toBeNull();
  });
});
