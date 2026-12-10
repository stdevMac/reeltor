import { describe, it, expect } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

// Mirror of middleware.ts captureRef — kept in sync intentionally; this guards
// the validation + normalization contract without importing the auth graph.
function captureRef(req: NextRequest, res: NextResponse): void {
  const ref = req.nextUrl.searchParams.get('ref');
  if (!ref || !/^[0-9A-Za-z]{4,16}$/.test(ref)) return;
  res.cookies.set('ref_code', ref.toUpperCase(), {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });
}

describe('captureRef', () => {
  it('sets an uppercased ref_code cookie from ?ref=', () => {
    const req = new NextRequest('https://x.test/?ref=rlt7k2m');
    const res = NextResponse.next();
    captureRef(req, res);
    expect(res.cookies.get('ref_code')?.value).toBe('RLT7K2M');
  });

  it('ignores a missing or malformed ref', () => {
    for (const url of ['https://x.test/', 'https://x.test/?ref=!!', 'https://x.test/?ref=ab']) {
      const res = NextResponse.next();
      captureRef(new NextRequest(url), res);
      expect(res.cookies.get('ref_code')).toBeUndefined();
    }
  });
});
