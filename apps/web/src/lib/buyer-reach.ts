import type { InstanceConfig } from './instance-config';

/**
 * Whether the app itself can tell this buyer about a decision: on the channel
 * they write from, if it is on. The web chat shows it by itself.
 */
export function buyerIsTold(
  buyerJid: string | null,
  messaging: InstanceConfig['capabilities']['messaging'] | undefined,
): boolean {
  if (!buyerJid || !messaging) return false;
  if (buyerJid.startsWith('web:')) return true;
  if (buyerJid.startsWith('tg:')) return messaging.telegram;
  return messaging.whatsapp !== 'disabled';
}
