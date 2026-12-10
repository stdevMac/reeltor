import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import { withPathnameHeader } from '@/lib/pathname-header';

describe('withPathnameHeader', () => {
  it('mutates req.headers so next-intl forwards x-pathname to the RSC', () => {
    const req = new NextRequest('https://x.test/es-AR/app/listings');
    withPathnameHeader(req, '/es-AR/app/listings');
    // next-intl@4 clones req.headers into the forwarded request, so the RSC
    // headers() will see whatever we set on the request here.
    expect(req.headers.get('x-pathname')).toBe('/es-AR/app/listings');
  });

  it('returns a NextResponse that forwards x-pathname as a request header (bare branch)', () => {
    const req = new NextRequest('https://x.test/en/app/billing');
    const res = withPathnameHeader(req, '/en/app/billing');
    // NextResponse.next({ request: { headers } }) encodes forwarded request
    // headers as x-middleware-request-* + an override manifest.
    expect(res.headers.get('x-middleware-request-x-pathname')).toBe('/en/app/billing');
    const override = res.headers.get('x-middleware-override-headers') ?? '';
    expect(override.split(',').map((s) => s.trim())).toContain('x-pathname');
  });
});
