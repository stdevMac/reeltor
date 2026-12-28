import { SendRejectedError, type MessagingTransport } from '@reeltor/messaging';

/** Everything that writes to a person, whose address is the first argument. */
export const SEND_METHODS = [
  'sendText',
  'sendTextTracked',
  'sendTemplate',
  'sendInteractive',
  'sendCarousel',
  'sendImage',
  'sendImageTracked',
  'sendAudio',
  'sendAudioTracked',
  'sendVideo',
  'sendTyping',
  'sendTypingStop',
  'sendRead',
] as const satisfies ReadonlyArray<keyof MessagingTransport>;

export type SendMethod = (typeof SEND_METHODS)[number];
type Send<K extends SendMethod> = NonNullable<MessagingTransport[K]>;
export type SendArgs<K extends SendMethod> = Parameters<Send<K>>;
export type SendResult<K extends SendMethod> = Awaited<ReturnType<Send<K>>>;

/** The same message, without the provider's id for it. */
const UNTRACKED: Partial<Record<SendMethod, SendMethod>> = {
  sendTextTracked: 'sendText',
  sendImageTracked: 'sendImage',
  sendAudioTracked: 'sendAudio',
};

/** The buyer loses nothing when a channel has no such signal. */
const COSMETIC: ReadonlySet<SendMethod> = new Set([
  'sendTyping',
  'sendTypingStop',
  'sendRead',
] as const);

/** Nothing was sent: this channel has no such message. */
export class UnsupportedSendError extends SendRejectedError {
  constructor(kind: string, method: SendMethod) {
    super(`${kind} transport does not support ${method}`);
    this.name = 'UnsupportedSendError';
  }
}

/** Send with this transport, or throw. Never report as sent what it cannot send. */
export async function sendThrough<K extends SendMethod>(
  transport: MessagingTransport,
  method: K,
  ...args: SendArgs<K>
): Promise<SendResult<K>> {
  const send = transport[method] as
    | ((...args: SendArgs<K>) => Promise<SendResult<K>>)
    | undefined;
  if (send) return send.apply(transport, args);
  const plain = UNTRACKED[method];
  if (plain) {
    await sendThrough(transport, plain, ...(args as never));
    return { providerMessageId: null } as SendResult<K>;
  }
  if (COSMETIC.has(method)) return undefined as SendResult<K>;
  throw new UnsupportedSendError(transport.kind, method);
}
