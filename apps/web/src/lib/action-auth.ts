import { redirect } from 'next/navigation';
import type { User } from '@reeltor/db';
import { ensureUser, UnauthenticatedError } from './ensure-user';

/**
 * `ensureUser()` as a typed result instead of a throw.
 *
 * Sessions are JWT with a multi-day maxAge and the edge gate validates only the
 * signature, so a live cookie can still resolve to a user row that no longer
 * exists (account deleted, workspace purged). `ensureUser()` answers that with
 * a thrown `UnauthenticatedError`, which inside a server action escapes the
 * action's typed `ActionResult` and surfaces as an unhandled error digest
 * rather than a result the form can localize.
 *
 * Every action already declares its own error union, so this helper stays
 * deliberately narrow: it reports the single `'unauthorized'` code and lets the
 * caller map it into whatever union it publishes. Anything that is NOT an
 * authentication failure is re-thrown untouched so Next's `onRequestError`
 * instrumentation still reports it to Sentry.
 *
 * ```ts
 * const actor = await resolveActorOrFail();
 * if (!actor.ok) return { ok: false, error: 'unauthorized' };
 * const user = actor.user;
 * ```
 *
 * Role/authority guards (`assertNotViewer`, `requireManager`) stay at the call
 * site: they are the documented Viewer-denial seams the mutation-authorization
 * manifest greps for, and each surface maps their codes differently.
 */
export type ResolvedActor =
  | { ok: true; user: User }
  | { ok: false; error: 'unauthorized' };

export async function resolveActorOrFail(): Promise<ResolvedActor> {
  try {
    return { ok: true, user: await ensureUser() };
  } catch (err) {
    if (err instanceof UnauthenticatedError) {
      return { ok: false, error: 'unauthorized' };
    }
    throw err;
  }
}

/**
 * The same resolution for server actions that return `Promise<void>` and report
 * every other failure by redirecting (the listing mutations). They have no
 * result union to carry an `'unauthorized'` code in, so the typed helper above
 * does not fit: their only channel is navigation.
 *
 * Bounce to `/{locale}/sign-in`, which is exactly where middleware sends an
 * unauthenticated PAGE request for the same stale cookie. Without this the
 * action throws instead, and the customer gets an unhandled error digest on a
 * screen that gives them nothing to act on, when the real answer is simply to
 * sign in again.
 *
 * `redirect()` signals by throwing NEXT_REDIRECT, so this never returns on the
 * failure path. Non-auth errors are re-thrown untouched, as above.
 */
export async function ensureUserOrRedirect(locale: string): Promise<User> {
  try {
    return await ensureUser();
  } catch (err) {
    if (err instanceof UnauthenticatedError) {
      redirect(`/${locale}/sign-in`);
    }
    throw err;
  }
}
