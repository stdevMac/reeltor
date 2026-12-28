import { timingSafeEqual } from 'node:crypto';
import {
  answerFailure,
  foreignAddress,
  NotSentError,
  requestFailure,
  retryRateLimited,
} from '../send-failure';
import {
  DeliveryUnknownError,
  isTelegramPeerJid,
  jidToTelegramChatId,
  telegramChatIdToJid,
  type ConnectionHandler,
  type DownloadedMedia,
  type InboundWireMessage,
  type IncomingMessage,
  type MessageHandler,
  type MessagingTransport,
  type OutboundTextReceipt,
  type TransportHealth,
  type WaEventHandler,
} from '../types';
import type { InboundSubscriberLike } from '../webhook-bus-transport';

const TELEGRAM_API_BASE = 'https://api.telegram.org';
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_TIMEOUT_S = 25;
const TELEGRAM_MAX_TEXT_LEN = 4096;
const POLL_BACKOFF_BASE_MS = 1_000;
const POLL_BACKOFF_MAX_MS = 30_000;

/**
 * Split a long outbound Telegram message into <= 4096-char chunks, preferring
 * paragraph (`\n\n`), line (`\n`), or whitespace boundaries.
 */
export function splitTelegramMessage(
  text: string,
  maxLen = TELEGRAM_MAX_TEXT_LEN,
): string[] {
  if (text.length <= maxLen) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    const window = remaining.slice(0, maxLen);
    let splitAt = window.lastIndexOf('\n\n');
    if (splitAt < Math.floor(maxLen * 0.4)) {
      splitAt = window.lastIndexOf('\n');
    }
    if (splitAt < Math.floor(maxLen * 0.4)) {
      splitAt = window.lastIndexOf(' ');
    }
    if (splitAt <= 0) {
      splitAt = maxLen;
    }
    chunks.push(remaining.slice(0, splitAt).trimEnd());
    remaining = remaining.slice(splitAt).trimStart();
  }
  if (remaining.length > 0) {
    chunks.push(remaining);
  }
  return chunks;
}

function isOpusVoiceLink(link: string): boolean {
  const pathOnly = link.split('?')[0]?.split('#')[0]?.toLowerCase() ?? '';
  return (
    pathOnly.endsWith('.ogg') ||
    pathOnly.endsWith('.oga') ||
    pathOnly.endsWith('.opus')
  );
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
}

export interface TelegramMessage {
  message_id: number;
  date: number;
  chat: {
    id: number;
    type: 'private' | 'group' | 'supergroup' | 'channel';
    first_name?: string;
    last_name?: string;
    username?: string;
    title?: string;
  };
  from?: {
    id: number;
    is_bot?: boolean;
    first_name?: string;
    last_name?: string;
    username?: string;
    language_code?: string;
  };
  text?: string;
  caption?: string;
  photo?: Array<{ file_id: string; file_size?: number; width: number; height: number }>;
  voice?: { file_id: string; mime_type?: string; file_size?: number; duration?: number };
  audio?: { file_id: string; mime_type?: string; file_size?: number };
  video?: { file_id: string; mime_type?: string; file_size?: number };
  document?: { file_id: string; mime_type?: string; file_size?: number; file_name?: string };
  sticker?: { file_id: string; emoji?: string };
  location?: { latitude: number; longitude: number };
  contact?: { phone_number: string; first_name?: string; last_name?: string };
  reply_to_message?: { message_id: number };
}

/**
 * Constant-time verification for Telegram's `X-Telegram-Bot-Api-Secret-Token`
 * webhook header.
 */
export function verifyTelegramWebhookSecret(
  providedHeader: string | null | undefined,
  expectedSecret: string | null | undefined,
): boolean {
  if (!expectedSecret || !providedHeader) return false;
  const a = Buffer.from(providedHeader, 'utf8');
  const b = Buffer.from(expectedSecret, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * The Start button sends "/start", with the listing's slug when they came from
 * its page. In words, and with the slug the way the WhatsApp button writes it.
 */
function startAsWords(text: string, language = ''): string {
  const start = /^\/start(?:@\w+)?(?:\s+([a-z0-9][a-z0-9-]{0,63}))?$/i.exec(text);
  if (!start) return text;
  const [hello, interested] = language.startsWith('es')
    ? ['Hola', 'Hola, me interesa esta propiedad.']
    : language.startsWith('pt')
      ? ['Olá', 'Olá, tenho interesse neste imóvel.']
      : ['Hi', "Hi, I'm interested in this property."];
  return start[1] ? `${interested} [#${start[1].toLowerCase()}]` : hello;
}

/**
 * Parse a Telegram Bot API Update object into an `InboundWireMessage`.
 * Ignores group/channel messages and bot messages; returns null for non-message updates.
 */
export function parseTelegramUpdate(payload: unknown): InboundWireMessage | null {
  if (!payload || typeof payload !== 'object') return null;
  const update = payload as TelegramUpdate;
  const msg = update.message;
  if (!msg || !msg.chat || msg.chat.type !== 'private') return null;
  if (msg.from?.is_bot) return null;

  const chatId = String(msg.chat.id);
  const fullName = [msg.from?.first_name ?? msg.chat.first_name, msg.from?.last_name ?? msg.chat.last_name]
    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    .join(' ')
    .trim();

  let nonTextKind: InboundWireMessage['nonTextKind'] = null;
  let media: InboundWireMessage['media'] = null;
  let text = startAsWords((msg.text ?? msg.caption ?? '').trim(), msg.from?.language_code);

  if (msg.photo && msg.photo.length > 0) {
    const largest = msg.photo[msg.photo.length - 1]!;
    nonTextKind = 'image';
    media = {
      kind: 'image',
      url: null,
      mimeType: 'image/jpeg',
      sizeBytes: largest.file_size ?? null,
      mediaId: largest.file_id,
    };
    if (!text) text = '[image]';
  } else if (msg.voice) {
    nonTextKind = 'audio';
    media = {
      kind: 'audio',
      url: null,
      mimeType: msg.voice.mime_type ?? 'audio/ogg',
      sizeBytes: msg.voice.file_size ?? null,
      mediaId: msg.voice.file_id,
    };
    if (!text) text = '[audio message]';
  } else if (msg.audio) {
    nonTextKind = 'audio';
    media = {
      kind: 'audio',
      url: null,
      mimeType: msg.audio.mime_type ?? 'audio/mpeg',
      sizeBytes: msg.audio.file_size ?? null,
      mediaId: msg.audio.file_id,
    };
    if (!text) text = '[audio message]';
  } else if (msg.video) {
    nonTextKind = 'video';
    media = {
      kind: 'video',
      url: null,
      mimeType: msg.video.mime_type ?? 'video/mp4',
      sizeBytes: msg.video.file_size ?? null,
      mediaId: msg.video.file_id,
    };
    if (!text) text = '[video]';
  } else if (msg.document) {
    nonTextKind = 'document';
    media = {
      kind: 'document',
      url: null,
      mimeType: msg.document.mime_type ?? null,
      sizeBytes: msg.document.file_size ?? null,
      mediaId: msg.document.file_id,
    };
    if (!text) text = msg.document.file_name ? `[document: ${msg.document.file_name}]` : '[document]';
  } else if (msg.location) {
    nonTextKind = 'location';
    if (!text) text = `[location: ${msg.location.latitude},${msg.location.longitude}]`;
  } else if (msg.sticker) {
    nonTextKind = 'sticker';
    if (!text) text = msg.sticker.emoji ? `[sticker ${msg.sticker.emoji}]` : '[sticker]';
  } else if (msg.contact) {
    nonTextKind = 'contact';
    if (!text) text = `[contact: ${msg.contact.phone_number}]`;
  }

  if (!text) return null;

  return {
    fromE164: telegramChatIdToJid(chatId),
    fromName: fullName || msg.from?.username || null,
    text,
    providerMessageId: `tg:${chatId}:${msg.message_id}`,
    quotedMessageId: msg.reply_to_message
      ? `tg:${chatId}:${msg.reply_to_message.message_id}`
      : null,
    nonTextKind,
    timestampMs: (msg.date ?? Math.floor(Date.now() / 1000)) * 1000,
    media,
    username: msg.from?.username ?? null,
    channel: 'telegram',
  };
}

export interface TelegramTransportOptions {
  botToken: string;
  /** Optional userId for webhook-bus mode (`wa:inbound:<userId>`). */
  userId?: string;
  /** 'polling' (default — works on localhost with zero HTTPS) or 'webhook'. */
  mode?: 'polling' | 'webhook';
  /** Required when mode === 'webhook' and receiving inbound over Redis bus. */
  subscriber?: InboundSubscriberLike;
  /** Long-polling timeout in seconds (default 25). */
  pollTimeoutSeconds?: number;
  /** Optional base URL override for tests. */
  apiBaseUrl?: string;
  /** Injectable fetch implementation for unit tests. */
  fetchImpl?: typeof fetch;
  /** Request timeout for outbound API calls (ms). */
  timeoutMs?: number;
  /** Optional default agent chat ID for escalations. */
  escalationChatId?: string | null;
  onError?: (err: unknown) => void;
}

/**
 * Free Telegram Bot HTTP API transport. Zero external libraries — uses native
 * `fetch()`. Supports long-polling (`getUpdates`) for instant zero-config local
 * or self-hosted operation AND optional webhook mode (`POST /api/telegram/webhook`).
 */
export class TelegramTransport implements MessagingTransport {
  readonly kind = 'telegram' as const;
  private readonly botToken: string;
  private readonly apiBase: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly mode: 'polling' | 'webhook';
  private readonly pollTimeoutSeconds: number;
  private readonly userId?: string;
  private readonly subscriber?: InboundSubscriberLike;
  private readonly escalationChatId?: string | null;
  private readonly onError?: (err: unknown) => void;

  private connected = false;
  private botUsername: string | null = null;
  private botId: number | null = null;
  private pollOffset = 0;
  private pollAbort: AbortController | null = null;
  private pollLoopPromise: Promise<void> | null = null;

  private messageHandlers: MessageHandler[] = [];
  private connectionHandlers: ConnectionHandler[] = [];
  private eventHandlers: WaEventHandler[] = [];
  private pendingInbound: InboundWireMessage[] = [];

  constructor(opts: TelegramTransportOptions) {
    if (!opts.botToken?.trim()) {
      throw new Error('TelegramTransport requires botToken');
    }
    this.botToken = opts.botToken.trim();
    this.apiBase = (opts.apiBaseUrl ?? TELEGRAM_API_BASE).replace(/\/+$/, '');
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.mode = opts.mode ?? 'polling';
    this.pollTimeoutSeconds = opts.pollTimeoutSeconds ?? DEFAULT_POLL_TIMEOUT_S;
    this.userId = opts.userId;
    this.subscriber = opts.subscriber;
    this.escalationChatId = opts.escalationChatId;
    this.onError = opts.onError;
  }

  private endpoint(method: string): string {
    return `${this.apiBase}/bot${this.botToken}/${method}`;
  }

  private async apiCall<T>(
    method: string,
    body?: Record<string, unknown>,
    opts?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<T> {
    // Always bound the call: a half-open socket would otherwise hang the poll
    // loop until the process restarts.
    const timeout = AbortSignal.timeout(opts?.timeoutMs ?? this.timeoutMs);
    const signal = opts?.signal
      ? AbortSignal.any([opts.signal, timeout])
      : timeout;
    let res: Response;
    try {
      res = await this.fetchImpl(this.endpoint(method), {
        method: body ? 'POST' : 'GET',
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal,
      });
    } catch (err) {
      throw requestFailure('telegram', `Telegram API ${method}`, err);
    }

    const json = (await res.json().catch(() => null)) as {
      ok?: boolean;
      result?: T;
      description?: string;
      error_code?: number;
      parameters?: { retry_after?: number };
    } | null;

    if (!res.ok || !json?.ok) {
      const retryAfterHeader = res.headers?.get?.('retry-after');
      const retryAfterFromHeader = retryAfterHeader ? Number(retryAfterHeader) : undefined;
      const retryAfterSeconds =
        typeof json?.parameters?.retry_after === 'number' &&
        Number.isFinite(json.parameters.retry_after)
          ? json.parameters.retry_after
          : retryAfterFromHeader && Number.isFinite(retryAfterFromHeader)
            ? retryAfterFromHeader
            : undefined;
      throw answerFailure(
        'telegram',
        `Telegram API ${method} failed (${res.status}): ${json?.description ?? 'unknown error'}`,
        {
          status: json?.error_code ?? res.status,
          retryAfterSeconds,
        },
      );
    }
    return json.result as T;
  }

  async connect(): Promise<void> {
    const me = await this.apiCall<{ id: number; username?: string }>('getMe');
    this.botId = me.id;
    this.botUsername = me.username ?? null;
    this.connected = true;

    if (this.mode === 'webhook' && this.subscriber && this.userId) {
      await this.subscriber.onInbound(this.userId, async (wire) => {
        if (!this.connected) return;
        await this.dispatchWire(wire);
      });
    } else if (this.mode === 'polling') {
      // Clear any stale webhook before entering getUpdates long-polling so
      // Telegram never rejects getUpdates with 409 Conflict.
      await this.deleteWebhook(false).catch(() => {});
      this.startPollingLoop();
    }

    await this.fireConnection({ state: 'open' });
    await this.fireEvent({
      kind: 'connected',
      jid: this.getOwnJid() ?? undefined,
    });
  }

  /**
   * Stop receiving but keep sending, so replies to messages already taken can
   * still go out. Resolves once the updates being handled are done.
   */
  async stopInbound(): Promise<void> {
    if (this.pollAbort) {
      this.pollAbort.abort();
      this.pollAbort = null;
    }
    if (this.pollLoopPromise) {
      await this.pollLoopPromise.catch(() => {});
      this.pollLoopPromise = null;
      // Telegram only forgets updates when asked for the next ones. Without this
      // the next start would run the agent's last commands a second time.
      if (this.pollOffset > 0) {
        await this.apiCall(
          'getUpdates',
          { offset: this.pollOffset, timeout: 0, limit: 1 },
          { timeoutMs: 5_000 },
        ).catch(() => {});
      }
    }
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    await this.stopInbound();
    if (this.mode === 'webhook' && this.subscriber?.offInbound && this.userId) {
      await this.subscriber.offInbound(this.userId).catch(() => {});
    }
    this.messageHandlers = [];
    this.pendingInbound = [];
    await this.fireConnection({ state: 'closed', reason: 'manual_disconnect' });
    await this.fireEvent({ kind: 'disconnected', reason: 'manual_disconnect' });
    this.connectionHandlers = [];
    this.eventHandlers = [];
  }

  /** Execute one `getUpdates` poll tick. Exported/public for deterministic unit testing. */
  async pollOnce(signal?: AbortSignal): Promise<number> {
    const updates = await this.apiCall<TelegramUpdate[]>(
      'getUpdates',
      {
        offset: this.pollOffset,
        timeout: this.pollTimeoutSeconds,
        allowed_updates: ['message'],
      },
      {
        signal,
        timeoutMs: (this.pollTimeoutSeconds + 10) * 1000,
      },
    );
    let processed = 0;
    for (const update of updates) {
      // The offset tells Telegram to forget everything before it, so it only
      // moves past updates that were handled; the rest are served again.
      if (signal?.aborted || !this.connected) break;
      const wire = parseTelegramUpdate(update);
      if (wire) {
        try {
          await this.dispatchWire(wire);
        } catch (err) {
          // One bad update must not block the ones behind it.
          this.onError?.(err);
        }
        processed += 1;
      }
      if (update.update_id >= this.pollOffset) {
        this.pollOffset = update.update_id + 1;
      }
    }
    return processed;
  }

  private startPollingLoop(): void {
    const controller = new AbortController();
    this.pollAbort = controller;
    this.pollLoopPromise = (async () => {
      let consecutiveErrors = 0;
      while (this.connected && !controller.signal.aborted) {
        // Asking for more confirms the last batch, which would only sit in
        // memory while nobody listens.
        if (this.messageHandlers.length === 0) {
          await abortableSleep(250, controller.signal);
          continue;
        }
        try {
          await this.pollOnce(controller.signal);
          consecutiveErrors = 0;
        } catch (err) {
          if (!this.connected || controller.signal.aborted) break;
          consecutiveErrors += 1;
          this.onError?.(err);
          const retryAfterSeconds =
            err && typeof err === 'object' && 'retryAfterSeconds' in err
              ? Number((err as { retryAfterSeconds?: unknown }).retryAfterSeconds)
              : NaN;
          const waitMs =
            Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
              ? Math.ceil(retryAfterSeconds * 1000)
              : Math.min(
                  POLL_BACKOFF_MAX_MS,
                  POLL_BACKOFF_BASE_MS * 2 ** Math.min(consecutiveErrors - 1, 5),
                );
          await abortableSleep(waitMs, controller.signal);
        }
      }
    })();
  }

  async setWebhook(url: string, secretToken?: string): Promise<void> {
    await this.apiCall('setWebhook', {
      url,
      ...(secretToken ? { secret_token: secretToken } : {}),
      allowed_updates: ['message'],
    });
  }

  async deleteWebhook(dropPendingUpdates = false): Promise<void> {
    await this.apiCall('deleteWebhook', {
      drop_pending_updates: dropPendingUpdates,
    });
  }

  private sendMessage(
    method: string,
    body: Record<string, unknown>,
  ): Promise<{ message_id: number }> {
    return retryRateLimited(() => this.apiCall(method, body));
  }

  private resolveChatId(peerId: string): string {
    const chatId = jidToTelegramChatId(peerId);
    if (!chatId) throw foreignAddress(this.kind);
    return chatId;
  }

  async sendText(peerId: string, text: string): Promise<void> {
    await this.sendTextTracked(peerId, text);
  }

  async sendTextTracked(
    peerId: string,
    text: string,
  ): Promise<OutboundTextReceipt> {
    if (!this.connected) throw new NotSentError('TelegramTransport.sendText while disconnected');
    const chatId = this.resolveChatId(peerId);
    const chunks = splitTelegramMessage(text, TELEGRAM_MAX_TEXT_LEN);
    let lastMessageId: number | null = null;
    for (const chunk of chunks) {
      try {
        const res = await this.sendMessage('sendMessage', {
          chat_id: chatId,
          text: chunk,
        });
        lastMessageId = res.message_id;
      } catch (err) {
        if (lastMessageId === null) throw err;
        // They have the beginning, so it must not go out again.
        throw new DeliveryUnknownError(
          'Telegram took only part of the message',
          'telegram_partial',
        );
      }
    }
    return {
      providerMessageId:
        lastMessageId != null ? `tg:${chatId}:${lastMessageId}` : null,
    };
  }

  async sendImage(peerId: string, link: string, caption?: string): Promise<void> {
    await this.sendImageTracked(peerId, link, caption);
  }

  async sendImageTracked(
    peerId: string,
    link: string,
    caption?: string,
  ): Promise<OutboundTextReceipt> {
    if (!this.connected) throw new NotSentError('TelegramTransport.sendImage while disconnected');
    const chatId = this.resolveChatId(peerId);
    const res = await this.sendMessage('sendPhoto', {
      chat_id: chatId,
      photo: link,
      ...(caption ? { caption } : {}),
    });
    return { providerMessageId: `tg:${chatId}:${res.message_id}` };
  }

  async sendAudio(peerId: string, link: string): Promise<void> {
    await this.sendAudioTracked(peerId, link);
  }

  async sendAudioTracked(
    peerId: string,
    link: string,
  ): Promise<OutboundTextReceipt> {
    if (!this.connected) throw new NotSentError('TelegramTransport.sendAudio while disconnected');
    const chatId = this.resolveChatId(peerId);
    const useVoice = isOpusVoiceLink(link);
    const res = await this.sendMessage(
      useVoice ? 'sendVoice' : 'sendAudio',
      useVoice
        ? { chat_id: chatId, voice: link }
        : { chat_id: chatId, audio: link },
    );
    return { providerMessageId: `tg:${chatId}:${res.message_id}` };
  }

  async sendVideo(peerId: string, link: string, caption?: string): Promise<void> {
    if (!this.connected) throw new NotSentError('TelegramTransport.sendVideo while disconnected');
    const chatId = this.resolveChatId(peerId);
    await this.sendMessage('sendVideo', {
      chat_id: chatId,
      video: link,
      ...(caption ? { caption } : {}),
    });
  }

  async sendTyping(peerId: string): Promise<void> {
    if (!this.connected) return;
    const chatId = this.resolveChatId(peerId);
    await this.apiCall('sendChatAction', {
      chat_id: chatId,
      action: 'typing',
    }).catch(() => {});
  }

  /** Send an agent escalation notification to the configured Telegram chat ID. */
  async sendEscalation(text: string, chatId?: string): Promise<OutboundTextReceipt> {
    const target = chatId ?? this.escalationChatId;
    if (!target) {
      throw new NotSentError('TelegramTransport.sendEscalation: no escalation chat ID configured');
    }
    return this.sendTextTracked(telegramChatIdToJid(target), text);
  }

  async downloadMedia(mediaId: string): Promise<DownloadedMedia> {
    const file = await this.apiCall<{ file_path?: string }>('getFile', {
      file_id: mediaId,
    });
    if (!file.file_path) {
      throw new Error(`Telegram getFile returned no file_path for ${mediaId}`);
    }
    const url = `${this.apiBase}/file/bot${this.botToken}/${file.file_path}`;
    const res = await this.fetchImpl(url, {
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`Telegram file download failed (${res.status})`);
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    return {
      buffer,
      mimeType: res.headers.get('content-type'),
    };
  }

  getOwnJid(): string | null {
    if (!this.connected) return null;
    if (this.botId != null) return `tg:bot:${this.botId}`;
    if (this.botUsername) return `tg:bot:${this.botUsername}`;
    return 'tg:bot';
  }

  onMessage(handler: MessageHandler): void {
    this.messageHandlers.push(handler);
    if (this.pendingInbound.length > 0) {
      const queued = this.pendingInbound;
      this.pendingInbound = [];
      void (async () => {
        for (const wire of queued) await this.dispatchWire(wire);
      })().catch((err) => this.onError?.(err));
    }
  }

  onConnectionUpdate(handler: ConnectionHandler): void {
    this.connectionHandlers.push(handler);
  }

  onEvent(handler: WaEventHandler): void {
    this.eventHandlers.push(handler);
  }

  async deliverInbound(wire: InboundWireMessage): Promise<boolean> {
    if (!this.connected || this.messageHandlers.length === 0) return false;
    // A WhatsApp message waits for its own transport; answering it here would
    // send to a phone number as if it were a Telegram chat.
    if (wire.channel !== 'telegram' && !isTelegramPeerJid(wire.fromE164)) {
      return false;
    }
    await this.dispatchWire(wire);
    return true;
  }

  async healthCheck(): Promise<TransportHealth> {
    try {
      const me = await this.apiCall<{ id: number; username?: string }>('getMe');
      return {
        ok: true,
        kind: 'telegram',
        detail: me.username ? `@${me.username}` : `bot:${me.id}`,
      };
    } catch (err) {
      return {
        ok: false,
        kind: 'telegram',
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async dispatchWire(wire: InboundWireMessage): Promise<void> {
    if (!this.connected) return;
    if (this.messageHandlers.length === 0) {
      this.pendingInbound.push(wire);
      return;
    }
    const event: IncomingMessage = {
      fromJid: wire.fromE164,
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
      username: wire.username ?? null,
      channel: 'telegram',
    };
    for (const h of this.messageHandlers) await h(event);
  }

  private async fireConnection(
    update: Parameters<ConnectionHandler>[0],
  ): Promise<void> {
    for (const h of this.connectionHandlers) await h(update);
  }

  private async fireEvent(event: Parameters<WaEventHandler>[0]): Promise<void> {
    for (const h of this.eventHandlers) await h(event);
  }
}
