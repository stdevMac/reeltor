'use server';
import { revalidatePath } from 'next/cache';
import { and, eq } from 'drizzle-orm';
import { db, listings, resolveWorkspaceScope, actorRecordPredicate } from '@reeltor/db';
import { ensureUser, UnauthenticatedError } from '@/lib/ensure-user';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { isLocale } from '@reeltor/i18n';

export type ToggleOwnerReportResult =
  | { ok: true; enabled: boolean }
  | { ok: false; error: 'unauthorized' | 'viewer_read_only' | 'save_failed' };

/**
 * Per-listing opt-in for the weekly owner report. Scoped through
 * actorRecordPredicate so a teammate can never flip a listing they do not own,
 * and read-only viewers are refused.
 */
export async function toggleOwnerReportAction(
  locale: string,
  listingId: string,
  enabled: boolean,
): Promise<ToggleOwnerReportResult> {
  if (!isLocale(locale)) return { ok: false, error: 'save_failed' };
  try {
    const user = await ensureUser();
    await assertNotViewer();
    const scope = await resolveWorkspaceScope(user.id);
    const rows = await db
      .update(listings)
      .set({ ownerReportEnabled: enabled })
      .where(and(actorRecordPredicate(scope, listings), eq(listings.id, listingId)))
      .returning({ id: listings.id });
    if (rows.length === 0) return { ok: false, error: 'save_failed' };
    revalidatePath(`/${locale}/app/reports`);
    return { ok: true, enabled };
  } catch (err) {
    if (err instanceof UnauthenticatedError) return { ok: false, error: 'unauthorized' };
    if (err instanceof ViewerReadOnlyError) return { ok: false, error: 'viewer_read_only' };
    console.error('[reports] owner-report toggle failed', { listingId, err });
    return { ok: false, error: 'save_failed' };
  }
}
