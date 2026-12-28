import { NotSentError } from '../send-failure';
import type {
  CarouselCard,
  ConnectionHandler,
  ConnectionUpdate,
  IncomingMessage,
  MessageHandler,
  MessagingTransport,
  OutboundTextReceipt,
  TransportHealth,
  WaEvent,
  WaEventHandler,
} from '../types';

export interface SentMessage {
  jid: string;
  text: string;
  kind?: 'text' | 'image' | 'audio' | 'video' | 'template' | 'carousel';
  link?: string;
}

export class FakeTransport implements MessagingTransport {
  readonly kind = 'fake' as const;
  private connected = false;
  private readonly ownJid: string;
  private readonly messageHandlers: MessageHandler[] = [];
  private readonly connectionHandlers: ConnectionHandler[] = [];
  private readonly eventHandlers: WaEventHandler[] = [];
  readonly sent: SentMessage[] = [];
  private seq = 0;

  constructor(opts: { ownJid?: string } = {}) {
    this.ownJid = opts.ownJid ?? '5491100000000@s.whatsapp.net';
  }

  async connect(): Promise<void> {
    this.connected = true;
    await this.emitConnection({ state: 'open' });
    await this.emitEvent({ kind: 'connected', jid: this.ownJid });
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    await this.emitConnection({ state: 'closed', reason: 'manual_disconnect' });
    await this.emitEvent({ kind: 'disconnected', reason: 'manual_disconnect' });
  }

  async sendText(peerId: string, text: string): Promise<void> {
    await this.sendTextTracked(peerId, text);
  }

  async sendTextTracked(
    peerId: string,
    text: string,
  ): Promise<OutboundTextReceipt> {
    if (!this.connected) throw new NotSentError('FakeTransport.sendText while disconnected');
    this.sent.push({ jid: peerId, text, kind: 'text' });
    return { providerMessageId: `fake-msg-${++this.seq}` };
  }

  async sendImage(peerId: string, link: string, caption?: string): Promise<void> {
    await this.sendImageTracked(peerId, link, caption);
  }

  async sendImageTracked(
    peerId: string,
    link: string,
    caption?: string,
  ): Promise<OutboundTextReceipt> {
    if (!this.connected) throw new NotSentError('FakeTransport.sendImage while disconnected');
    this.sent.push({ jid: peerId, text: caption ?? '', kind: 'image', link });
    return { providerMessageId: `fake-img-${++this.seq}` };
  }

  async sendAudio(peerId: string, link: string): Promise<void> {
    await this.sendAudioTracked(peerId, link);
  }

  async sendAudioTracked(
    peerId: string,
    link: string,
  ): Promise<OutboundTextReceipt> {
    if (!this.connected) throw new NotSentError('FakeTransport.sendAudio while disconnected');
    this.sent.push({ jid: peerId, text: '', kind: 'audio', link });
    return { providerMessageId: `fake-aud-${++this.seq}` };
  }

  async sendVideo(peerId: string, link: string, caption?: string): Promise<void> {
    if (!this.connected) throw new NotSentError('FakeTransport.sendVideo while disconnected');
    this.sent.push({ jid: peerId, text: caption ?? '', kind: 'video', link });
  }

  async sendCarousel(
    peerId: string,
    bodyText: string,
    _cards: CarouselCard[],
  ): Promise<void> {
    if (!this.connected) throw new NotSentError('FakeTransport.sendCarousel while disconnected');
    this.sent.push({ jid: peerId, text: bodyText, kind: 'carousel' });
  }

  getOwnJid(): string | null {
    return this.connected ? this.ownJid : null;
  }

  onMessage(handler: MessageHandler): void {
    this.messageHandlers.push(handler);
  }

  onConnectionUpdate(handler: ConnectionHandler): void {
    this.connectionHandlers.push(handler);
  }

  onEvent(handler: WaEventHandler): void {
    this.eventHandlers.push(handler);
  }

  async emitIncoming(msg: IncomingMessage): Promise<void> {
    for (const h of this.messageHandlers) await h(msg);
  }

  async emitConnection(update: ConnectionUpdate): Promise<void> {
    for (const h of this.connectionHandlers) await h(update);
  }

  async emitEvent(event: WaEvent): Promise<void> {
    for (const h of this.eventHandlers) await h(event);
  }

  async healthCheck(): Promise<TransportHealth> {
    return { ok: this.connected, kind: 'fake' };
  }
}
