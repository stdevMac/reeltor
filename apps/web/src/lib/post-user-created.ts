import { eq } from 'drizzle-orm';
import { db, users } from '@reeltor/db';
import { isLocale } from '@reeltor/i18n';
import { notifyWelcome } from '@reeltor/storage-notify/notify';
import { autoAcceptPendingInvitation } from '@/lib/team-join';

export interface PostUserCreatedInput {
  id?: string | null;
  email?: string | null;
  locale?: string | null;
  /**
   * Non-null only when email ownership has been verified (e.g. verified OAuth
   * or magic-link). Unverified Credentials registrations MUST leave this null
   * so an attacker cannot pre-register an email to hijack pending team invites.
   */
  emailVerified?: Date | string | null;
}

/**
 * Shared post-registration hook called from BOTH NextAuth `events.createUser`
 * AND `POST /api/auth/register` (plus `POST /api/setup`).
 *
 * Best-effort throughout: never blocks sign-in or registration if a secondary
 * step (locale persistence, welcome email, or pending team invite auto-accept)
 * fails.
 */
export async function runPostUserCreated(user: PostUserCreatedInput): Promise<void> {
  if (!user.email) return;

  let locale: string | undefined =
    user.locale && isLocale(user.locale) ? user.locale : undefined;

  if (!locale) {
    try {
      const { cookies } = await import('next/headers');
      const store = await cookies();
      const cookieLocale = store.get('NEXT_LOCALE')?.value;
      if (isLocale(cookieLocale)) locale = cookieLocale;
    } catch {
      // cookies() throws outside a request scope; leave locale undefined.
    }
  }

  if (locale && user.id) {
    try {
      await db.update(users).set({ locale }).where(eq(users.id, user.id));
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[auth] persisting sign-up locale failed', err);
    }
  }

  try {
    await notifyWelcome({ to: user.email, locale });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[auth] welcome email failed', err);
  }

  // SECURITY: only auto-accept pending team invitations once the user's email
  // has been verified — never for unverified Credentials signups.
  if (user.id && user.emailVerified != null) {
    try {
      await autoAcceptPendingInvitation({
        email: user.email,
        userId: user.id,
      });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[auth] auto-accept invitation failed', err);
    }
  }
}
