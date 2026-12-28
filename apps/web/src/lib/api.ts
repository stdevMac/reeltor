// Wrap API route handlers in `withAuth` (or call handleApiError(err) from your
// own try/catch) so UnauthenticatedError becomes a proper 401 response.
// ensureUser() THROWS for a still-valid JWT whose user row is gone (deleted or
// purged account), so an unwrapped handler answers a hard 500 for what is
// really "your session is no longer valid".

import { NextResponse } from 'next/server';
import { ensureUser, UnauthenticatedError } from './ensure-user';
import { ForbiddenError, ViewerReadOnlyError } from './org-context';
import {
  OrgError,
  InvitationError,
  isOrgNameErrorCode,
} from '@reeltor/db';
import type { User } from '@reeltor/db';
import { isInvalidUuidError } from './uuid';

export function handleApiError(err: unknown): NextResponse {
  if (err instanceof UnauthenticatedError) {
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  }
  if (err instanceof ViewerReadOnlyError) {
    // View-only team members cannot spend the pool or create content. Distinct
    // typed code so each surface can show "your role is view-only" copy.
    return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
  }
  if (err instanceof ForbiddenError) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  // OrgError/InvitationError carry a typed code the UI i18ns. Name validation
  // is a client-fixable input error (400); other org codes are state-machine
  // conflicts (409: already owns a team, invitation expired, …).
  if (err instanceof OrgError) {
    const status = isOrgNameErrorCode(err.code) ? 400 : 409;
    return NextResponse.json({ error: err.code }, { status });
  }
  if (err instanceof InvitationError) {
    // Typed code in the body (UI i18ns it); the raw message stays log-only.
    return NextResponse.json({ error: err.code }, { status: 409 });
  }
  if (isInvalidUuidError(err)) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  // Never leak raw exception messages to clients (stack frames, SQL, secrets).
  // Log the full error server-side; respond with a stable typed code.
  console.error('[api]', err);
  return NextResponse.json({ error: 'internal_error' }, { status: 500 });
}

/**
 * Higher-order wrapper that resolves the authenticated user and converts
 * UnauthenticatedError into a 401 response. Routes that use this never
 * accidentally leak a 500 for missing auth.
 *
 * The wrapper is transparent to Next.js: the second argument (the dynamic
 * route context, `{ params }`) is forwarded to the handler unchanged, and the
 * request type is inferred from the handler so `NextRequest` handlers keep
 * their richer type.
 *
 * Usage:
 * ```ts
 * export const GET = withAuth(async (user, req, ctx: RouteContext) => {
 *   const { id } = await ctx.params;
 *   return NextResponse.json({ user, id });
 * });
 * ```
 *
 * Only the authentication step is wrapped. Anything the HANDLER throws
 * propagates untouched (except a malformed id, which is a 404) so Next's `onRequestError` instrumentation still
 * reports it to Sentry; swallowing handler exceptions into a generic 500 body
 * here would silently blind operator telemetry. Handlers that want the rest of
 * handleApiError's typed mapping keep calling it from their own catch.
 */
export function withAuth<Req extends Request = Request, Ctx = unknown>(
  handler: (user: User, req: Req, ctx: Ctx) => Promise<NextResponse>,
): (req: Req, ctx?: Ctx) => Promise<NextResponse> {
  // `ctx` is optional on the exported signature only so static routes (and
  // their tests) can call the handler with just a Request. Next.js always
  // supplies it for a dynamic segment, which is the only case a handler reads.
  return async (req: Req, ctx?: Ctx) => {
    let user: User;
    try {
      user = await ensureUser();
    } catch (err) {
      if (err instanceof UnauthenticatedError) return handleApiError(err);
      throw err;
    }
    try {
      return await handler(user, req, ctx as Ctx);
    } catch (err) {
      if (isInvalidUuidError(err)) return handleApiError(err);
      throw err;
    }
  };
}
