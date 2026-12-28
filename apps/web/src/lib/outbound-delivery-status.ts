import { messageDelivered } from '@reeltor/db/message-kind';

/**
 * Classify outbound message delivery for inbox chips.
 * Reads `messages.ai_meta` stamped by wa-runner / manual delivery settlement.
 */
export type OutboundDeliveryStatus =
  | 'ok'
  | 'pending'
  | 'failed'
  | 'outside_window';

export function outboundDeliveryStatus(
  aiMeta: Record<string, unknown> | null | undefined,
): OutboundDeliveryStatus {
  if (!aiMeta || typeof aiMeta !== 'object') return 'ok';
  const delivery = aiMeta.delivery;
  const state = aiMeta.deliveryState;
  const errorCode = aiMeta.errorCode;

  if (!messageDelivered({ direction: 'out', aiMeta })) {
    return errorCode === 'outside_window' ? 'outside_window' : 'failed';
  }
  if (
    delivery === 'pending' ||
    delivery === 'unknown' ||
    state === 'reserved' ||
    state === 'in_flight' ||
    state === 'delivery_unknown'
  ) {
    return 'pending';
  }
  return 'ok';
}
