import { NextResponse, type NextRequest } from 'next/server';

/**
 * Forward the request pathname to Server Components via a REQUEST header.
 *
 * A response header (`res.headers.set('x-pathname', ...)`) is invisible to
 * `headers()` in an RSC — only request headers forwarded via
 * `NextResponse.next({ request: { headers } })` (or carried by next-intl, which
 * clones `req.headers`) are readable there. Mutating `req.headers` in place
 * covers the next-intl branch; returning the forwarding response covers the
 * bare (`/app`, `/api`) branch.
 */
export function withPathnameHeader(req: NextRequest, pathname: string): NextResponse {
  req.headers.set('x-pathname', pathname);
  return NextResponse.next({ request: { headers: req.headers } });
}
