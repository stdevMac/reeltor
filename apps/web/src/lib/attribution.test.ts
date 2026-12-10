import { describe, expect, it } from 'vitest';
import {
  ATTRIBUTION_COOKIE,
  ATTRIBUTION_MAX_AGE_S,
  parseAttribution,
  serializeAttribution,
  deserializeAttribution,
} from '@/lib/attribution';

function url(qs: string): URL {
  return new URL(`https://example.com/es-AR${qs}`);
}

describe('parseAttribution', () => {
  it('captures the five standard UTM params', () => {
    const a = parseAttribution(
      url('/?utm_source=instagram&utm_medium=social&utm_campaign=lanzamiento&utm_content=reel3&utm_term=inmobiliaria'),
      null,
    );
    expect(a).toMatchObject({
      source: 'instagram',
      medium: 'social',
      campaign: 'lanzamiento',
      content: 'reel3',
      term: 'inmobiliaria',
    });
  });

  it('maps the demo CTA via= param to source/medium', () => {
    const a = parseAttribution(url('/sign-up?intent=golive&via=demo-web'), null);
    expect(a).toMatchObject({ source: 'demo-web', medium: 'product' });
  });

  it('maps ?ref= to the referral channel and keeps the code', () => {
    const a = parseAttribution(url('/?ref=RLT7K2M'), null);
    expect(a).toMatchObject({ source: 'RLT7K2M', medium: 'referral' });
  });

  it('records the landing path and external referrer host', () => {
    const a = parseAttribution(url('/pricing?utm_source=google'), 'https://www.google.com/search?q=x');
    expect(a?.landingPath).toBe('/es-AR/pricing');
    expect(a?.referrerHost).toBe('www.google.com');
  });

  it('ignores our own host as a referrer', () => {
    const a = parseAttribution(url('/pricing?utm_source=google'), 'https://example.com/es-AR');
    expect(a?.referrerHost).toBeUndefined();
  });

  it('returns null when there is no attribution signal at all', () => {
    expect(parseAttribution(url('/pricing'), null)).toBeNull();
  });

  it('returns a bare-referrer attribution when only an external referrer exists', () => {
    const a = parseAttribution(url('/'), 'https://news.ycombinator.com/');
    expect(a).toMatchObject({ medium: 'referral', referrerHost: 'news.ycombinator.com' });
  });

  it('caps every field so a crafted link cannot bloat the cookie', () => {
    const long = 'x'.repeat(500);
    const a = parseAttribution(url(`/?utm_source=${long}`), null);
    expect(a?.source?.length).toBeLessThanOrEqual(64);
  });

  it('strips control characters and semicolons from values', () => {
    const a = parseAttribution(url('/?utm_source=a%3Bb%0Ac'), null);
    expect(a?.source).toBe('abc');
  });
});

describe('serialize/deserialize round trip', () => {
  it('round-trips and stays under the cookie budget', () => {
    const a = parseAttribution(
      url('/?utm_source=instagram&utm_medium=social&utm_campaign=lanzamiento'),
      'https://l.instagram.com/',
    );
    const raw = serializeAttribution(a!);
    expect(raw.length).toBeLessThan(600);
    expect(deserializeAttribution(raw)).toEqual(a);
  });

  it('deserializes garbage to null instead of throwing', () => {
    expect(deserializeAttribution('not-base64-json')).toBeNull();
    expect(deserializeAttribution('')).toBeNull();
  });
});

describe('constants', () => {
  it('keeps a 90 day window and a stable cookie name', () => {
    expect(ATTRIBUTION_COOKIE).toBe('rt_attr');
    expect(ATTRIBUTION_MAX_AGE_S).toBe(60 * 60 * 24 * 90);
  });
});
