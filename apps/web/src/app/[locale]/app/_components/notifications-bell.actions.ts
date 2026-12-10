'use server';

import { revalidatePath } from 'next/cache';
import { markNotificationsRead } from '@reeltor/db';
import { ensureUser } from '@/lib/ensure-user';

export type MarkNotificationsReadResult =
  | { ok: true }
  | { ok: false; error: string };

/**
 * Mark ALL of the current user's unread notifications read. Always scoped by the
 * session user's id (markNotificationsRead enforces the userId filter), so this
 * can never touch another user's rows. Revalidates the app layout so the bell's
 * unread badge and list re-render with the new state.
 *
 * Returns a structured result so the client can optimistically clear the badge
 * and restore it on failure (NOTIF-03) without duplicating a second mutation
 * source of truth.
 */
export async function markNotificationsReadAction(): Promise<MarkNotificationsReadResult> {
  try {
    const user = await ensureUser();
    await markNotificationsRead(user.id);
    revalidatePath('/[locale]/app', 'layout');
    return { ok: true };
  } catch {
    return { ok: false, error: 'mark_failed' };
  }
}
