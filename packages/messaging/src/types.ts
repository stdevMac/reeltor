/**
 * Unified Messaging types, JID helpers, error classes, and MessagingTransport
 * contract shared across web webhooks, worker messaging engine, and tests.
 */

export type MessagingChannel = 'web' | 'telegram' | 'whatsapp';

export type MessagingTransportKind =
  | 'disabled'
  | 'telegram'
  | 'meta-cloud'
  | 'evolution'
  | 'fake';

export type WaCommand = { kind: 'connect' } | { kind: 'disconnect' };

/**
 * Events published on `wa:events:<userId>` from the worker messaging module
 * (or webhooks like Evolution QR updates) to `/app/whatsapp` SSE subscribers.
 */
export type WaEvent =
  | { kind: 'qr'; qr: string }
  | { kind: 'connected'; phoneNumber?: string; jid?: string }
  | { kind: 'disconnected'; reason?: string }
  | { kind: 'error'; message: string; code?: string }
  | {
      kind: 'state';
      state: 'connecting' | 'open' | 'closed';
      reason?: string;
    };

export type OutboundCommand = {
  kind: 'first_touch' | 'agent_reply';
  /** Buyer's peer JID, e.g. "5491155555555@s.whatsapp.net" or "tg:123456". */
  buyerJid: string;
  /** The exact message text the agent confirmed. */
  text: string;
  /** Pre-created conversations row id. */
  conversationId: string;
  /** Optional listing context for the outbound message. */
  listingId: string | null;
  /** Pre-inserted messages row id for agent_reply tracking. */
  messageId?: string;
  /** Optional media attachment. */
  media?: { kind: 'image' | 'audio'; url: string };
};

export interface InboundMedia {
  kind: string;
  url: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  /** Provider media ID for 2-step authenticated downloads (e.g. Meta Cloud / Telegram). */
  mediaId?: string | null;
}

export interface InboundWireMessage {
  /** Peer identifier: E.164 phone ("+54911..."), "bsuid:<id>", or "tg:<chatId>". */
  fromE164: string;
  fromName: string | null;
  text: string;
  providerMessageId: string | null;
  quotedMessageId?: string | null;
  nonTextKind:
    | 'audio'
    | 'image'
    | 'video'
    | 'document'
    | 'location'
    | 'sticker'
    | 'contact'
    | 'unknown'
    | null;
  providerTranscript?: string | null;
  timestampMs: number;
  media: InboundMedia | null;
  adReferral?: {
    ctwaClid: string;
    sourceId?: string;
    sourceType?: string;
    sourceUrl?: string;
    headline?: string;
    body?: string;
    mediaUrl?: string;
    capturedAt: string;
  } | null;
  businessScopedUserId?: string | null;
  parentBusinessScopedUserId?: string | null;
  username?: string | null;
  /** Originating channel when routed via non-WhatsApp transport (e.g. 'telegram'). */
  channel?: MessagingChannel;
}

export const CAROUSEL_CARD_BODY_MAX_CHARS = 160;
export const CAROUSEL_MIN_CARDS = 2;
export const CAROUSEL_MAX_CARDS = 10;

export interface CarouselCard {
  headerKind?: 'image' | 'video';
  headerUrl?: string;
  imageUrl?: string;
  bodyText: string;
  ctaLabel?: string;
  ctaUrl?: string;
  buttonText?: string;
  buttonUrl?: string;
}

export interface IncomingMessage {
  fromJid: string;
  fromName: string | null;
  text: string;
  timestamp: Date;
  isGroup: boolean;
  isBroadcast: boolean;
  isFromMe: boolean;
  providerMessageId?: string | null;
  quotedMessageId?: string | null;
  nonTextKind?:
    | 'audio'
    | 'image'
    | 'video'
    | 'document'
    | 'location'
    | 'sticker'
    | 'contact'
    | 'unknown';
  media?: InboundMedia;
  providerTranscript?: string | null;
  adReferral?: InboundWireMessage['adReferral'];
  businessScopedUserId?: string | null;
  parentBusinessScopedUserId?: string | null;
  username?: string | null;
  channel?: MessagingChannel;
}

export type ConnectionState = 'connecting' | 'open' | 'closed';

export interface ConnectionUpdate {
  state: ConnectionState;
  reason?: string;
  qr?: string;
}

export type MessageHandler = (event: IncomingMessage) => void | Promise<void>;
export type ConnectionHandler = (
  update: ConnectionUpdate,
) => void | Promise<void>;
export type WaEventHandler = (event: WaEvent) => void | Promise<void>;

export interface OutboundTextReceipt {
  providerMessageId: string | null;
}

export interface TransportHealth {
  ok: boolean;
  kind: MessagingTransportKind;
  detail?: string;
}

export interface DownloadedMedia {
  buffer: Buffer;
  mimeType: string | null;
}

/**
 * Thrown when Meta Cloud API rejects a free-form message because the 24-hour
 * customer service window has expired (error code 131047).
 */
export class OutsideWindowError extends Error {
  readonly code = 'outside_window';
  readonly providerCode = 131047;

  constructor(message = 'WhatsApp 24-hour customer service window closed (131047)') {
    super(message);
    this.name = 'OutsideWindowError';
  }
}

export type DeliveryUnknownOutcome<T = OutboundTextReceipt> =
  | { status: 'accepted'; receipt: T }
  | { status: 'failed'; error: unknown }
  | { status: 'delivery_unknown' };

/**
 * Thrown when an outbound provider request timed out or failed ambiguously
 * after leaving the host, so delivery cannot be proven failed (no auto-retry
 * that would double-send).
 */
export class DeliveryUnknownError<T = OutboundTextReceipt> extends Error {
  readonly code: string;
  readonly reason: string;
  readonly outcome: Promise<DeliveryUnknownOutcome<T>>;

  constructor(
    message = 'Messaging provider delivery outcome unknown',
    reason = 'delivery_unknown',
    outcome?: Promise<DeliveryUnknownOutcome<T>>,
  ) {
    super(message);
    this.name = 'DeliveryUnknownError';
    this.code = reason;
    this.reason = reason;
    this.outcome = outcome ?? Promise.resolve({ status: 'delivery_unknown' });
  }
}

/**
 * Unified transport contract implemented by DisabledTransport,
 * TelegramTransport, MetaCloudTransport, EvolutionTransport, and FakeTransport.
 * Backward-compatible superset of the legacy WhatsappTransport interface.
 */
export interface MessagingTransport {
  readonly kind: MessagingTransportKind;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  /**
   * For a channel that needs a phone: ask whether one is linked and report it
   * as a connection update, with the code to scan when there is none.
   */
  link?(): Promise<void>;
  sendText(peerId: string, text: string): Promise<void>;
  sendTextTracked?(peerId: string, text: string): Promise<OutboundTextReceipt>;
  sendTemplate?(
    peerId: string,
    input: { name: string; language: string; bodyParameters: string[] },
  ): Promise<OutboundTextReceipt | void>;
  sendInteractive?(peerId: string, payload: unknown): Promise<void>;
  sendCarousel?(
    peerId: string,
    bodyText: string,
    cards: CarouselCard[],
  ): Promise<void>;
  sendImage?(peerId: string, link: string, caption?: string): Promise<void>;
  sendImageTracked?(
    peerId: string,
    link: string,
    caption?: string,
  ): Promise<OutboundTextReceipt>;
  sendAudio?(peerId: string, link: string): Promise<void>;
  sendAudioTracked?(peerId: string, link: string): Promise<OutboundTextReceipt>;
  sendVideo?(peerId: string, link: string, caption?: string): Promise<void>;
  sendTyping?(peerId: string): Promise<void>;
  sendTypingStop?(peerId: string): Promise<void>;
  sendRead?(peerId: string, messageId: string): Promise<void>;
  downloadMedia?(mediaId: string): Promise<DownloadedMedia>;
  getOwnJid(): string | null;
  onMessage(handler: MessageHandler): void;
  onConnectionUpdate(handler: ConnectionHandler): void;
  onEvent?(handler: WaEventHandler): void;
  deliverInbound?(wire: InboundWireMessage): Promise<boolean>;
  healthCheck(): Promise<TransportHealth>;
}

// ── Peer JID helpers ──────────────────────────────────────────────────────

export function telegramChatIdToJid(chatId: string | number): string {
  return `tg:${String(chatId).trim()}`;
}

export function isTelegramPeerJid(jid: string): boolean {
  return /^tg:-?\d+$/i.test(jid);
}

export function jidToTelegramChatId(jid: string): string | null {
  if (!isTelegramPeerJid(jid)) return null;
  return jid.slice(3);
}

export function isWebPeerJid(jid: string): boolean {
  return jid.startsWith('web:') && jid.length > 4;
}

export function webSessionIdFromJid(jid: string): string | null {
  if (!isWebPeerJid(jid)) return null;
  return jid.slice(4);
}

export function webChatChannel(sessionId: string): string {
  return `chat:web:${sessionId}`;
}

export function e164ToJid(e164: string | null | undefined): string | null {
  if (!e164) return null;
  if (isTelegramPeerJid(e164)) return e164;
  if (e164.startsWith('bsuid:')) {
    const id = e164.slice('bsuid:'.length).trim();
    if (!id || id.includes('@') || /\s/.test(id)) return null;
    return `${id}@bsuid.meta`;
  }
  const digits = e164.replace(/\D/g, '');
  if (!digits) return null;
  return `${digits}@s.whatsapp.net`;
}

/** True when `jid` is a 1:1 WhatsApp user address, not a web or telegram peer. */
export function isWhatsappPeerJid(jid: string): boolean {
  const at = jid.lastIndexOf('@');
  if (at < 1) return false;
  const host = jid.slice(at + 1).toLowerCase();
  return (
    host === 's.whatsapp.net' ||
    host === 'c.us' ||
    host === 'bsuid.meta' ||
    host === 'bsuid.kapso'
  );
}

export function jidToE164(jid: string): string | null {
  if (!isWhatsappPeerJid(jid)) return null;
  const at = jid.lastIndexOf('@');
  const user = jid.slice(0, at);
  const host = jid.slice(at + 1).toLowerCase();
  if (host === 'bsuid.meta' || host === 'bsuid.kapso') {
    if (!user || /\s/.test(user)) return null;
    return `bsuid:${user}`;
  }
  const digits = user.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) return null;
  return `+${digits}`;
}

export function isGroupJid(jid: string): boolean {
  return jid.endsWith('@g.us');
}

export function isBroadcastJid(jid: string): boolean {
  return jid.endsWith('@broadcast');
}
