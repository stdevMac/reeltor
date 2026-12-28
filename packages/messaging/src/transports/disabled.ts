import { SendRejectedError } from '../send-failure';
import type {
  ConnectionHandler,
  MessageHandler,
  MessagingTransport,
  TransportHealth,
  WaEventHandler,
} from '../types';

/**
 * Default no-op transport when WA_TRANSPORT=disabled (and no external messaging
 * channel is configured). Zero network calls, zero Redis subscriptions, and
 * healthy status so /api/ready stays 200 OK out of the box.
 */
export class DisabledTransport implements MessagingTransport {
  readonly kind = 'disabled' as const;

  async connect(): Promise<void> {
    // no-op
  }

  async disconnect(): Promise<void> {
    // no-op
  }

  async sendText(): Promise<void> {
    throw new SendRejectedError('Messaging transport is disabled', {
      code: 'channel_off',
    });
  }

  getOwnJid(): string | null {
    return null;
  }

  onMessage(_handler: MessageHandler): void {
    // no-op
  }

  onConnectionUpdate(_handler: ConnectionHandler): void {
    // no-op
  }

  onEvent(_handler: WaEventHandler): void {
    // no-op
  }

  async healthCheck(): Promise<TransportHealth> {
    return { ok: true, kind: 'disabled', detail: 'disabled' };
  }
}
