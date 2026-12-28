import { NotSentError } from './send-failure';
import {
  e164ToJid,
  type ConnectionHandler,
  type ConnectionUpdate,
  type DownloadedMedia,
  type InboundWireMessage,
  type IncomingMessage,
  type MessageHandler,
  type MessagingTransport,
  type MessagingTransportKind,
  type OutboundTextReceipt,
  type TransportHealth,
  type WaEvent,
  type WaEventHandler,
} from './types';

/** Structural subset of WaInboundSubscriber needed by webhook-backed transports. */
export interface InboundSubscriberLike {
  onInbound(
    userId: string,
    handler: (message: InboundWireMessage) => void | Promise<void>,
  ): Promise<void>;
  offInbound?(userId: string): Promise<void>;
}

export interface WebhookBusTransportOptions {
  userId: string;
  ownJid: string;
  subscriber: InboundSubscriberLike;
  /**
   * Optional canonical peer resolver (e.g. BSUID-to-phone lookup in DB) run
   * before handing an inbound message to engine handlers.
   */
  resolvePeerJid?: (
    userId: string,
    provisionalJid: string,
    wire: InboundWireMessage,
  ) => Promise<string>;
  /**
   * Optional async wrapper around inbound dispatch (e.g. workspace-scope memo).
   */
  wrapDispatch?: (fn: () => Promise<void>) => Promise<void>;
}

/**
 * Shared base class for webhook-driven transports (Meta Cloud API, Evolution
 * API, or webhook-mode Telegram). Subscribes to `wa:inbound:<userId>` on Redis,
 * buffers early messages until an engine attaches, supports durable backlog
 * replay via `deliverInbound()`, and cleanly unsubscribes on `disconnect()`.
 */
export abstract class WebhookBusTransport implements MessagingTransport {
  abstract readonly kind: MessagingTransportKind;

  protected readonly userId: string;
  protected readonly ownJid: string;
  protected readonly subscriber: InboundSubscriberLike;
  protected readonly resolvePeerJid?: WebhookBusTransportOptions['resolvePeerJid'];
  protected readonly wrapDispatch?: WebhookBusTransportOptions['wrapDispatch'];

  protected connected = false;
  protected messageHandlers: MessageHandler[] = [];
  protected connectionHandlers: ConnectionHandler[] = [];
  protected eventHandlers: WaEventHandler[] = [];
  protected pendingInbound: InboundWireMessage[] = [];

  constructor(opts: WebhookBusTransportOptions) {
    this.userId = opts.userId;
    this.ownJid = opts.ownJid;
    this.subscriber = opts.subscriber;
    this.resolvePeerJid = opts.resolvePeerJid;
    this.wrapDispatch = opts.wrapDispatch;
  }

  async connect(): Promise<void> {
    this.connected = true;
    await this.subscriber.onInbound(this.userId, async (wire) => {
      // Webhook-mode Telegram shares this channel and has its own handler.
      if (!this.connected || wire.channel === 'telegram') return;
      await this.dispatchInbound(wire);
    });
    await this.fireConnection({ state: 'open' });
    await this.fireEvent({ kind: 'connected', jid: this.ownJid });
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    this.messageHandlers = [];
    this.pendingInbound = [];
    if (this.subscriber.offInbound) {
      try {
        await this.subscriber.offInbound(this.userId);
      } catch (err) {
        console.error(`[${this.kind}] offInbound failed`, err);
      }
    }
    await this.fireConnection({ state: 'closed', reason: 'manual_disconnect' });
    await this.fireEvent({ kind: 'disconnected', reason: 'manual_disconnect' });
    this.connectionHandlers = [];
    this.eventHandlers = [];
  }

  async deliverInbound(wire: InboundWireMessage): Promise<boolean> {
    if (!this.connected) return false;
    if (this.messageHandlers.length === 0) return false;
    await this.dispatchInbound(wire);
    return true;
  }

  getOwnJid(): string | null {
    return this.connected ? this.ownJid : null;
  }

  onMessage(handler: MessageHandler): void {
    this.messageHandlers.push(handler);
    if (this.pendingInbound.length > 0) {
      const queued = this.pendingInbound;
      this.pendingInbound = [];
      void (async () => {
        for (const wire of queued) await this.dispatchInbound(wire);
      })().catch((err) => {
        console.error(`[${this.kind}] queued inbound dispatch failed`, err);
      });
    }
  }

  onConnectionUpdate(handler: ConnectionHandler): void {
    this.connectionHandlers.push(handler);
  }

  onEvent(handler: WaEventHandler): void {
    this.eventHandlers.push(handler);
  }

  protected assertConnected(op: string): void {
    if (!this.connected) {
      throw new NotSentError(`${this.kind}.${op} while disconnected`);
    }
  }

  protected async dispatchInbound(wire: InboundWireMessage): Promise<void> {
    const run = () => this.dispatchInboundBody(wire);
    if (this.wrapDispatch) {
      await this.wrapDispatch(run);
    } else {
      await run();
    }
  }

  private async dispatchInboundBody(wire: InboundWireMessage): Promise<void> {
    if (!this.connected) return;
    if (this.messageHandlers.length === 0) {
      this.pendingInbound.push(wire);
      return;
    }
    const provisionalJid = e164ToJid(wire.fromE164);
    if (!provisionalJid) return;
    const fromJid = this.resolvePeerJid
      ? await this.resolvePeerJid(this.userId, provisionalJid, wire)
      : provisionalJid;
    const event: IncomingMessage = {
      fromJid,
      fromName: wire.fromName,
      text: wire.text,
      timestamp: new Date(wire.timestampMs),
      isGroup: false,
      isBroadcast: false,
      isFromMe: false,
      providerMessageId: wire.providerMessageId,
      quotedMessageId: wire.quotedMessageId ?? null,
      nonTextKind: wire.nonTextKind ?? undefined,
      media: wire.media ?? undefined,
      providerTranscript: wire.providerTranscript ?? null,
      adReferral: wire.adReferral ?? null,
      businessScopedUserId: wire.businessScopedUserId ?? null,
      parentBusinessScopedUserId: wire.parentBusinessScopedUserId ?? null,
      username: wire.username ?? null,
      channel: wire.channel,
    };
    for (const h of this.messageHandlers) await h(event);
  }

  protected async fireConnection(update: ConnectionUpdate): Promise<void> {
    for (const h of this.connectionHandlers) await h(update);
  }

  protected async fireEvent(event: WaEvent): Promise<void> {
    for (const h of this.eventHandlers) await h(event);
  }

  abstract sendText(peerId: string, text: string): Promise<void>;
  abstract sendTextTracked(
    peerId: string,
    text: string,
  ): Promise<OutboundTextReceipt>;
  abstract healthCheck(): Promise<TransportHealth>;
  downloadMedia?(mediaId: string): Promise<DownloadedMedia>;
}
