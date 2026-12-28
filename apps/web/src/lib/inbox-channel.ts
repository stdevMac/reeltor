import { isTelegramPeerJid, isWebPeerJid } from '@reeltor/messaging';

export type InboxChannel = 'web' | 'telegram' | 'whatsapp';

/**
 * The channel a reply goes out on. Threads opened from the contact form keep
 * the column's 'whatsapp' default, so the buyer's address decides too.
 */
export function replyChannel(conversation: {
  channel: string;
  buyerJid: string;
}): InboxChannel {
  const { channel, buyerJid } = conversation;
  if (channel === 'web' || isWebPeerJid(buyerJid)) return 'web';
  if (channel === 'telegram' || isTelegramPeerJid(buyerJid)) return 'telegram';
  return 'whatsapp';
}
