import { describe, it, expect } from 'vitest';
import {
  osmEmbedUrl,
  osmViewUrl,
  googleDirectionsUrl,
  osmDirectionsUrl,
} from '@/components/public/map-urls';

const LAT = -34.5879;
const LNG = -58.4192;

describe('osmEmbedUrl', () => {
  it('embeds the pin as a marker and frames a bbox around it', () => {
    const url = osmEmbedUrl(LAT, LNG);
    expect(url.startsWith('https://www.openstreetmap.org/export/embed.html')).toBe(true);
    expect(url).toContain('layer=mapnik');
    expect(url).toContain(encodeURIComponent('-34.587900'));
    // marker carries the exact pin
    expect(url).toContain(encodeURIComponent('-34.587900,-58.419200'));
  });

  it('keeps the frame roughly square away from the equator (lng span > lat span)', () => {
    // At 60°N, a degree of longitude is half a degree of latitude, so the
    // longitude half-span should be ~2× the latitude half-span.
    const url = osmEmbedUrl(60, 10, 0.005);
    const bbox = decodeURIComponent(url.match(/bbox=([^&]+)/)![1]!).split(',').map(Number);
    const lngSpan = (bbox[2]! - bbox[0]!) / 2;
    const latSpan = (bbox[3]! - bbox[1]!) / 2;
    expect(lngSpan).toBeGreaterThan(latSpan);
    expect(lngSpan).toBeCloseTo(0.005 / Math.cos((60 * Math.PI) / 180), 5);
  });

  it('does not blow up near the poles (cosine clamped)', () => {
    const url = osmEmbedUrl(89.9, 0, 0.005);
    const bbox = decodeURIComponent(url.match(/bbox=([^&]+)/)![1]!).split(',').map(Number);
    expect(bbox.every((n) => Number.isFinite(n))).toBe(true);
  });

  it('emits only digits/sign/dot/comma in the marker (6-decimal precision)', () => {
    const url = osmEmbedUrl(LAT, LNG);
    const marker = decodeURIComponent(url.match(/marker=([^&]+)/)![1]!);
    expect(marker).toMatch(/^-?\d+\.\d{6},-?\d+\.\d{6}$/);
  });
});

describe('osmViewUrl', () => {
  it('deep-links to the pin at zoom 17', () => {
    const url = osmViewUrl(LAT, LNG);
    expect(url).toContain('mlat=-34.587900');
    expect(url).toContain('mlon=-58.419200');
    expect(url).toContain('#map=17/-34.587900/-58.419200');
  });
});

describe('googleDirectionsUrl', () => {
  it('targets the pin via the keyless Maps URLs API', () => {
    const url = googleDirectionsUrl(LAT, LNG);
    expect(url.startsWith('https://www.google.com/maps/dir/?api=1')).toBe(true);
    expect(url).toContain(`destination=${encodeURIComponent('-34.587900,-58.419200')}`);
  });
});

describe('osmDirectionsUrl', () => {
  it('routes to the pin on osm.org', () => {
    const url = osmDirectionsUrl(LAT, LNG);
    expect(url.startsWith('https://www.openstreetmap.org/directions')).toBe(true);
    expect(url).toContain(`to=${encodeURIComponent('-34.587900,-58.419200')}`);
  });
});
