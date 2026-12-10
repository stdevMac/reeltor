import { eq } from 'drizzle-orm';
import { db, whatsappSessions } from '@reeltor/db';

/** Live paired work number (display or JID) for same-number guards. */
export async function getPairedWorkPhone(userId: string): Promise<string | null> {
  const [session] = await db
    .select({
      displayPhoneNumber: whatsappSessions.displayPhoneNumber,
      workJid: whatsappSessions.workJid,
    })
    .from(whatsappSessions)
    .where(eq(whatsappSessions.userId, userId))
    .limit(1);
  return session?.displayPhoneNumber?.trim() || session?.workJid?.trim() || null;
}
