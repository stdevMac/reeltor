import { NextResponse } from 'next/server';
import { notFound } from 'next/navigation';
import { env } from '@/env';
import { ensureUser } from '@/lib/ensure-user';

/** Parsed, lowercased operator allowlist from ADMIN_EMAILS (comma-separated). */
function adminEmailSet(): Set<string> {
  return new Set(
    (env.ADMIN_EMAILS ?? '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * True iff `email` is on the operator allowlist. Fails closed: an unset/empty
 * ADMIN_EMAILS allows no one, so a misconfigured deploy hides the admin surface
 * rather than exposing it.
 */
export function isAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const set = adminEmailSet();
  return set.size > 0 && set.has(email.toLowerCase());
}

/**
 * True iff the user holds the DB `admin` role OR their verified email is on
 * `ADMIN_EMAILS`. Requiring `emailVerified` for `ADMIN_EMAILS` prevents an
 * unverified self-registration from claiming an unclaimed allowlisted address.
 */
export function isAdmin(
  user:
    | {
        role?: string | null;
        email?: string | null;
        emailVerified?: Date | string | null;
      }
    | null
    | undefined,
): boolean {
  if (!user) return false;
  return (
    user.role === 'admin' ||
    (Boolean(user.emailVerified) && isAdminEmail(user.email))
  );
}

export interface AdminActor {
  id: string;
  email: string;
}

/** Page guard: returns the actor or triggers the Next.js notFound() (stealth
 *  404). Use in server components. */
export async function requireAdmin(): Promise<AdminActor> {
  const user = await ensureUser();
  if (!isAdmin(user)) notFound();
  return { id: user.id, email: user.email };
}

/** API guard: returns either the actor or a ready-to-return 404 Response, so a
 *  route can `if ('response' in g) return g.response;`. Non-admins (and
 *  unauthenticated callers) get an indistinguishable 404. */
export async function adminGuard(): Promise<
  { actor: AdminActor } | { response: NextResponse }
> {
  try {
    const user = await ensureUser();
    if (!isAdmin(user)) {
      return { response: new NextResponse(null, { status: 404 }) };
    }
    return { actor: { id: user.id, email: user.email } };
  } catch {
    return { response: new NextResponse(null, { status: 404 }) };
  }
}
