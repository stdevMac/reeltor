'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { eq } from 'drizzle-orm';
import { db, whatsappSessions } from '@reeltor/db';
import { getAgentProfileByUserId, updatePersonalWhatsappNumber } from '@reeltor/listings';
import { ensureUser } from '@/lib/ensure-user';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { marketFromLocale } from '@/lib/market-inference';
import { normalizePhoneE164 } from '@/lib/normalize-phone';
import { phonesMatch } from '../settings/schema';

/**
 * Persist ONLY the agent's personal WhatsApp number, straight from the inline
 * field on the WhatsApp tab — so they never have to detour to Settings just to
 * unblock the connect flow. Accepts formatted/local numbers, normalizes them
 * to E.164 using the workspace market, writes the single column via the focused
 * updater (no other profile field is touched), and bounces back here with a
 * ?numberSaved / ?numberError flag the page surfaces inline.
 *
 * H7: refuses a personal number equal to the connected business
 * `displayPhoneNumber` / `workJid`. Identical numbers force sameNumberMode in
 * wa-runner (email-only escalations) with no self-chat possible — never allow
 * that degradation silently.
 */
export async function savePersonalWhatsappNumberAction(
  locale: string,
  formData: FormData,
): Promise<void> {
  const user = await ensureUser();
  // Read-only (role 'viewer') team members cannot change WhatsApp settings.
  // No-op for solo users and manager/agent members. Runs before any write.
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      redirect(`/${locale}/app/whatsapp?numberError=viewer_read_only`);
    }
    throw err;
  }
  const raw = String(formData.get('personalWhatsappE164') ?? '').trim();
  const profile = await getAgentProfileByUserId(user.id);
  const market = profile?.market ?? marketFromLocale(locale);
  const normalized = normalizePhoneE164(raw, market);

  if (!normalized) {
    redirect(`/${locale}/app/whatsapp?numberError=invalid_phone`);
    return;
  }

  // H7 distinctness: compare against the live business number if connected.
  const [session] = await db
    .select({
      displayPhoneNumber: whatsappSessions.displayPhoneNumber,
      workJid: whatsappSessions.workJid,
    })
    .from(whatsappSessions)
    .where(eq(whatsappSessions.userId, user.id));
  const business =
    session?.displayPhoneNumber?.trim() || session?.workJid?.trim() || null;
  if (business && phonesMatch(normalized, business)) {
    redirect(`/${locale}/app/whatsapp?numberError=same_number`);
    return;
  }

  const touched = await updatePersonalWhatsappNumber(user.id, normalized);
  if (touched === 0) {
    // No profile row to write onto — shouldn't happen behind the app gate, but
    // fail honestly instead of claiming a save that never landed.
    redirect(`/${locale}/app/whatsapp?numberError=generic`);
    return;
  }

  revalidatePath(`/${locale}/app/whatsapp`);
  redirect(`/${locale}/app/whatsapp?numberSaved=1`);
}
