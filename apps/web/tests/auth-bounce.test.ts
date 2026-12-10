import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import { buildAuthBounce } from '@/lib/auth-bounce';

describe('buildAuthBounce — /api/* protected routes', () => {
  it('returns a 401 JSON response (not a localized HTML redirect) for /api/*', async () => {
    const req = new NextRequest('https://x.test/api/me');
    const res = buildAuthBounce(req);
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toContain('application/json');
    await expect(res.json()).resolves.toEqual({ error: 'unauthorized' });
    // never a redirect for API callers
    expect(res.headers.get('location')).toBeNull();
  });

  it('returns 401 JSON for a locale-prefixed /api/* path too', () => {
    const req = new NextRequest('https://x.test/es-AR/api/me');
    const res = buildAuthBounce(req);
    expect(res.status).toBe(401);
    expect(res.headers.get('location')).toBeNull();
  });
});

describe('buildAuthBounce — page routes (unchanged behavior)', () => {
  it('redirects a bare /app path to the default-locale sign-in', () => {
    const req = new NextRequest('https://x.test/app/listings');
    const res = buildAuthBounce(req);
    expect(res.status).toBeGreaterThanOrEqual(300);
    expect(res.status).toBeLessThan(400);
    expect(res.headers.get('location')).toContain('/es-AR/sign-in');
  });

  it('preserves an already-localized page locale in the sign-in redirect', () => {
    const req = new NextRequest('https://x.test/en/app/listings');
    const res = buildAuthBounce(req);
    expect(res.headers.get('location')).toContain('/en/sign-in');
  });

  it('carries the original path + query as a validated callbackUrl', () => {
    const req = new NextRequest('https://x.test/en/app/listings?tab=video');
    const res = buildAuthBounce(req);
    const location = res.headers.get('location') ?? '';
    const url = new URL(location);
    expect(url.pathname).toBe('/en/sign-in');
    expect(url.searchParams.get('callbackUrl')).toBe('/en/app/listings?tab=video');
  });

  it('omits callbackUrl for the bare root path', () => {
    const req = new NextRequest('https://x.test/');
    const res = buildAuthBounce(req);
    const location = res.headers.get('location') ?? '';
    expect(location).not.toContain('callbackUrl');
  });
});
