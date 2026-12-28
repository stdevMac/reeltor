import { loadWhatsappPairing } from '@reeltor/db';

/** The number buyers write to, for same-number guards. */
export async function getPairedWorkPhone(userId: string): Promise<string | null> {
  return (await loadWhatsappPairing(userId)).ownJid;
}
