import { timingSafeEqual } from 'node:crypto';
import {
  answerFailure,
  foreignAddress,
  NotSentError,
  requestFailure,
  retryRateLimited,
  whatsappNumber,
} from '../send-failure';
import {
  type DownloadedMedia,
  type InboundWireMessage,
  type OutboundTextReceipt,
  type TransportHealth,
  type WaEvent,
} from '../types';
import {
  WebhookBusTransport,
  type WebhookBusTransportOptions,
} from '../webhook-bus-transport';

const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * Constant-time verification of Evolution API's `apikey` webhook header.
 */
export function verifyEvolutionApiKey(
  providedKey: string | null | undefined,
  expectedKey: string | null | undefined,
): boolean {
  if (!expectedKey || !providedKey) return false;
  const a = Buffer.from(providedKey, 'utf8');
  const b = Buffer.from(expectedKey, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export type ParsedEvolutionWebhook =
  | { kind: 'qr'; instance: string; event: Extract<WaEvent, { kind: 'qr' }> }
  | {
      kind: 'connection';
      instance: string;
      event: Extract<WaEvent, { kind: 'connected' | 'disconnected' }>;
      phoneNumber?: string;
    }
  | { kind: 'inbound'; instance: string; message: InboundWireMessage }
  | { kind: 'ignored'; instance: string | null; rawEvent: string | null };

/**
 * Parse Evolution API v2 webhook payloads (`qrcode.updated`, `connection.update`,
 * `messages.upsert`).
 */
export function parseEvolutionWebhook(payload: unknown): ParsedEvolutionWebhook {
  if (!payload || typeof payload !== 'object') {
    return { kind: 'ignored', instance: null, rawEvent: null };
  }
  const root = payload as {
    event?: string;
    instance?: string;
    data?: Record<string, unknown>;
  };
  const instance = typeof root.instance === 'string' ? root.instance : '';
  const eventName = (root.event ?? '').toLowerCase();
  const data = root.data ?? {};

  if (eventName === 'qrcode.updated' || eventName === 'qrcode_updated') {
    const qrObj = (data.qrcode ?? data) as {
      base64?: string;
      code?: string;
    };
    const qr = qrObj.base64 ?? qrObj.code;
    if (typeof qr === 'string' && qr.length > 0 && instance) {
      return {
        kind: 'qr',
        instance,
        event: { kind: 'qr', qr },
      };
    }
  }

  if (eventName === 'connection.update' || eventName === 'connection_update') {
    const state = String(data.state ?? '').toLowerCase();
    if (state === 'open' && instance) {
      const ownerJid = typeof data.wuid === 'string' ? data.wuid : undefined;
      return {
        kind: 'connection',
        instance,
        event: { kind: 'connected', jid: ownerJid },
        phoneNumber: ownerJid ? ownerJid.split('@')[0] : undefined,
      };
    }
    if (state === 'close' && instance) {
      const reason =
        typeof data.statusReason === 'string' || typeof data.statusReason === 'number'
          ? String(data.statusReason)
          : 'disconnected';
      return {
        kind: 'connection',
        instance,
        event: { kind: 'disconnected', reason },
      };
    }
  }

  if (eventName === 'messages.upsert' || eventName === 'messages_upsert') {
    const key = (data.key ?? {}) as {
      remoteJid?: string;
      remoteJidAlt?: string;
      senderPn?: string;
      fromMe?: boolean;
      id?: string;
    };
    if (!instance || key.fromMe === true || !key.remoteJid) {
      return { kind: 'ignored', instance: instance || null, rawEvent: root.event ?? null };
    }
    if (
      key.remoteJid.endsWith('@g.us') ||
      key.remoteJid.endsWith('@broadcast') ||
      key.remoteJid === 'status@broadcast'
    ) {
      return { kind: 'ignored', instance, rawEvent: root.event ?? null };
    }

    // WhatsApp privacy ids (`…@lid`) are not phone numbers. Evolution carries
    // the real one alongside; without it there is nobody we could reply to.
    const peerJid = key.remoteJid.endsWith('@lid')
      ? (key.remoteJidAlt ?? key.senderPn ?? '')
      : key.remoteJid;
    if (peerJid.endsWith('@lid')) {
      return { kind: 'ignored', instance, rawEvent: root.event ?? null };
    }
    const digits = peerJid.split('@')[0]?.replace(/\D/g, '') ?? '';
    if (!digits) {
      return { kind: 'ignored', instance, rawEvent: root.event ?? null };
    }
    const rawMessage = (data.message ?? {}) as Record<string, unknown>;
    // Disappearing messages and captioned documents arrive one level deeper.
    const wrapper = (rawMessage.ephemeralMessage ??
      rawMessage.documentWithCaptionMessage) as
      | { message?: Record<string, unknown> }
      | undefined;
    const msgObj = wrapper?.message ?? rawMessage;
    const extText = msgObj.extendedTextMessage as { text?: string } | undefined;
    const imgMsg = msgObj.imageMessage as { caption?: string; mimetype?: string } | undefined;
    const audMsg = msgObj.audioMessage as { mimetype?: string } | undefined;
    const vidMsg = msgObj.videoMessage as { caption?: string; mimetype?: string } | undefined;
    const docMsg = msgObj.documentMessage as { caption?: string; mimetype?: string; fileName?: string } | undefined;

    // The agent can answer an alert with a voice note or a photo, not only text.
    const quotedMessageId =
      [data, extText, imgMsg, audMsg, vidMsg, docMsg]
        .map(
          (part) =>
            (part as { contextInfo?: { stanzaId?: string } | null } | undefined)
              ?.contextInfo?.stanzaId,
        )
        .find(Boolean) ?? null;

    // Message `url`s point at end-to-end encrypted blobs and are written by the
    // sender's client, so never fetch them: downloadMedia() asks Evolution.
    let text = '';
    let nonTextKind: InboundWireMessage['nonTextKind'] = null;
    let media: InboundWireMessage['media'] = null;

    if (typeof msgObj.conversation === 'string') {
      text = msgObj.conversation.trim();
    } else if (typeof extText?.text === 'string') {
      text = extText.text.trim();
    } else if (imgMsg) {
      nonTextKind = 'image';
      text = (imgMsg.caption ?? '').trim() || '[image]';
      media = {
        kind: 'image',
        url: null,
        mediaId: key.id ?? null,
        mimeType: imgMsg.mimetype ?? 'image/jpeg',
        sizeBytes: null,
      };
    } else if (audMsg) {
      nonTextKind = 'audio';
      text = '[audio message]';
      media = {
        kind: 'audio',
        url: null,
        mediaId: key.id ?? null,
        mimeType: audMsg.mimetype ?? 'audio/ogg',
        sizeBytes: null,
      };
    } else if (vidMsg) {
      nonTextKind = 'video';
      text = (vidMsg.caption ?? '').trim() || '[video]';
      media = {
        kind: 'video',
        url: null,
        mediaId: key.id ?? null,
        mimeType: vidMsg.mimetype ?? 'video/mp4',
        sizeBytes: null,
      };
    } else if (docMsg) {
      nonTextKind = 'document';
      text =
        (docMsg.caption ?? '').trim() ||
        (docMsg.fileName ? `[document: ${docMsg.fileName}]` : '[document]');
      media = {
        kind: 'document',
        url: null,
        mediaId: key.id ?? null,
        mimeType: docMsg.mimetype ?? null,
        sizeBytes: null,
      };
    }

    if (!text) {
      return { kind: 'ignored', instance, rawEvent: root.event ?? null };
    }

    const tsSec = Number(data.messageTimestamp);
    const timestampMs =
      Number.isFinite(tsSec) && tsSec > 0 ? tsSec * 1000 : Date.now();

    return {
      kind: 'inbound',
      instance,
      message: {
        fromE164: `+${digits}`,
        fromName: typeof data.pushName === 'string' ? data.pushName : null,
        text,
        providerMessageId: key.id ?? null,
        quotedMessageId,
        nonTextKind,
        timestampMs,
        media,
        channel: 'whatsapp',
      },
    };
  }

  return { kind: 'ignored', instance: instance || null, rawEvent: root.event ?? null };
}

interface EvolutionInstance {
  base64?: string;
  code?: string;
  qrcode?: { base64?: string; code?: string };
  instance?: { state?: string; status?: string };
}

/** `/instance/create` nests the code under `qrcode`; `/instance/connect` does not. */
function qrOf(i: EvolutionInstance): string | undefined {
  return i.base64 || i.code || i.qrcode?.base64 || i.qrcode?.code || undefined;
}

export interface EvolutionTransportOptions extends WebhookBusTransportOptions {
  apiUrl: string;
  apiKey: string;
  instanceName: string;
  webhookUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Optional QR-code WhatsApp transport backed by an Apache-2.0 Evolution API
 * sidecar (`WA_TRANSPORT=evolution`, Docker `--profile whatsapp-qr`).
 * Emits `WaEvent { kind: 'qr', qr }` so `/app/whatsapp` renders QR codes seamlessly.
 */
export class EvolutionTransport extends WebhookBusTransport {
  readonly kind = 'evolution' as const;
  private readonly apiUrl: string;
  private readonly apiKey: string;
  private readonly instanceName: string;
  private readonly webhookUrl?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opts: EvolutionTransportOptions) {
    super(opts);
    if (!opts.apiUrl?.trim()) throw new Error('EvolutionTransport requires apiUrl');
    if (!opts.apiKey?.trim()) throw new Error('EvolutionTransport requires apiKey');
    if (!opts.instanceName?.trim()) {
      throw new Error('EvolutionTransport requires instanceName');
    }
    this.apiUrl = opts.apiUrl.trim().replace(/\/+$/, '');
    this.apiKey = opts.apiKey.trim();
    this.instanceName = opts.instanceName.trim();
    this.webhookUrl = opts.webhookUrl;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.apiUrl}${path}`, {
        method,
        headers: {
          apikey: this.apiKey,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw requestFailure('evolution', `Evolution API ${path}`, err);
    }

    const json = (await res.json().catch(() => null)) as T | null;
    if (!res.ok) {
      const said = json as {
        message?: unknown;
        response?: { message?: unknown };
      } | null;
      const detail = String(
        said?.response?.message ?? said?.message ?? `HTTP ${res.status}`,
      );
      const message = `Evolution API ${path} failed (${res.status}): ${detail}`;
      // What Evolution answers, as a 500, while no phone is linked.
      if (/connection closed/i.test(JSON.stringify(json))) {
        throw new NotSentError(message, { status: res.status });
      }
      throw answerFailure('evolution', message, { status: res.status });
    }
    return (json ?? {}) as T;
  }

  /** Subscribe to the inbound Redis bus, and find out whether a phone is linked. */
  override async connect(): Promise<void> {
    const instance = await this.openInstance();
    // Only now: a subscription makes the webhook skip the durable backlog, so a
    // sidecar that is still down must not leave one behind.
    this.connected = true;
    await this.subscriber.onInbound(this.userId, async (wire) => {
      if (!this.connected || wire.channel === 'telegram') return;
      await this.dispatchInbound(wire);
    });
    await this.reportLink(instance);
  }

  async link(): Promise<void> {
    await this.reportLink(await this.openInstance());
  }

  /** Ensure the instance exists; its answer has a QR code if no phone is linked. */
  private async openInstance(): Promise<EvolutionInstance> {
    // Try connecting existing instance; if 404, create it with QR + webhook.
    try {
      const instance = await this.request<EvolutionInstance>(
        'GET',
        `/instance/connect/${encodeURIComponent(this.instanceName)}`,
      );
      // Instances created before a domain or API key change keep the old
      // webhook, so refresh it. Best-effort: pairing still works without it.
      if (this.webhookUrl) {
        await this.request(
          'POST',
          `/webhook/set/${encodeURIComponent(this.instanceName)}`,
          { webhook: { enabled: true, ...this.webhookConfig(this.webhookUrl) } },
        ).catch((err) => {
          console.warn(
            '[evolution] webhook refresh failed',
            err instanceof Error ? err.message : err,
          );
        });
      }
      return instance;
    } catch {
      return this.request('POST', '/instance/create', {
        instanceName: this.instanceName,
        qrcode: true,
        integration: 'WHATSAPP-BAILEYS',
        ...(this.webhookUrl
          ? {
              webhook: this.webhookConfig(this.webhookUrl),
            }
          : {}),
      });
    }

  }

  private async reportLink(instance: EvolutionInstance): Promise<void> {
    const qr = qrOf(instance);
    const state = (
      instance.instance?.state ?? instance.instance?.status
    )?.toLowerCase();
    if (qr) {
      await this.fireConnection({ state: 'connecting', qr });
      await this.fireEvent({ kind: 'qr', qr });
    } else if (state !== 'open') {
      // Not linked as far as we know: the QR, or the news that a phone is
      // linked, arrives through the webhook.
      await this.fireConnection({ state: 'connecting' });
      await this.fireEvent({ kind: 'state', state: 'connecting' });
    } else {
      await this.fireConnection({ state: 'open' });
      await this.fireEvent({ kind: 'connected', jid: this.ownJid });
    }
  }

  /** The web route authenticates callbacks by this `apikey` header. */
  private webhookConfig(url: string): Record<string, unknown> {
    return {
      url,
      headers: { apikey: this.apiKey },
      byEvents: false,
      base64: false,
      events: ['QRCODE_UPDATED', 'CONNECTION_UPDATE', 'MESSAGES_UPSERT'],
    };
  }

  /**
   * Whether a phone is linked; null when the answer does not tell. Creates
   * nothing. While the sidecar starts, the state of a linked phone looks like
   * that of an unlinked one. `ask` also asks for a code to scan, which only an
   * unlinked one gives, but that starts a new linking session.
   */
  async isLinked({ ask }: { ask: boolean }): Promise<boolean | null> {
    const name = encodeURIComponent(this.instanceName);
    const stateOf = (i: EvolutionInstance) =>
      (i.instance?.state ?? i.instance?.status)?.toLowerCase();
    let state: string | undefined;
    try {
      state = stateOf(await this.request('GET', `/instance/connectionState/${name}`));
    } catch (err) {
      const { status, message } = err as { status?: number; message?: string };
      // A 404 can also come from a proxy in front of it.
      if (status === 404 && /does not exist/i.test(message ?? '')) return false;
      throw err;
    }
    if (state === 'open') return true;
    if (!ask) return state === 'close' ? false : null;
    const instance = await this.request<EvolutionInstance>(
      'GET',
      `/instance/connect/${name}`,
    );
    if (qrOf(instance)) return false;
    return stateOf(instance) === 'open' ? true : null;
  }

  /** The number of the linked phone, for when the webhook did not name it. */
  async linkedJid(): Promise<string | null> {
    type Listed = {
      name?: string;
      ownerJid?: string | null;
      // Evolution v1.
      instance?: { instanceName?: string; owner?: string | null };
    };
    const found = await this.request<Listed[] | Listed>(
      'GET',
      `/instance/fetchInstances?instanceName=${encodeURIComponent(this.instanceName)}`,
    );
    const mine = [found]
      .flat()
      .find((i) => (i.name ?? i.instance?.instanceName) === this.instanceName);
    return mine?.ownerJid ?? mine?.instance?.owner ?? null;
  }

  /** Request a fresh QR code directly from Evolution API. */
  async fetchQr(): Promise<string | null> {
    const res = await this.request<{ base64?: string; code?: string }>(
      'GET',
      `/instance/connect/${encodeURIComponent(this.instanceName)}`,
    );
    const qr = res.base64 ?? res.code ?? null;
    if (qr) {
      await this.fireEvent({ kind: 'qr', qr });
    }
    return qr;
  }

  /**
   * Cleanly detach Redis inbound listeners without logging out the paired
   * WhatsApp phone session. Use on worker shutdown (SIGTERM) and settings reloads.
   */
  async close(): Promise<void> {
    await super.disconnect();
  }

  /**
   * Explicit user-initiated logout: unlinks the WhatsApp phone session on
   * Evolution API and detaches listeners. Only call when an agent explicitly
   * clicks Disconnect in the UI.
   */
  async logout(): Promise<void> {
    await this.request(
      'DELETE',
      `/instance/logout/${encodeURIComponent(this.instanceName)}`,
    ).catch(() => {});
    await super.disconnect();
  }

  override async disconnect(): Promise<void> {
    await this.close();
  }

  private sendMessage(
    path: string,
    body: Record<string, unknown>,
  ): Promise<{ key?: { id?: string } }> {
    return retryRateLimited(() => this.request('POST', path, body));
  }

  private toNumber(peerId: string): string {
    const number = whatsappNumber(peerId);
    if (!number) throw foreignAddress(this.kind);
    return number;
  }

  async sendText(peerId: string, text: string): Promise<void> {
    await this.sendTextTracked(peerId, text);
  }

  async sendTextTracked(
    peerId: string,
    text: string,
  ): Promise<OutboundTextReceipt> {
    this.assertConnected('sendText');
    const res = await this.sendMessage(
      `/message/sendText/${encodeURIComponent(this.instanceName)}`,
      {
        number: this.toNumber(peerId),
        text,
      },
    );
    return { providerMessageId: res.key?.id ?? null };
  }

  async sendImage(peerId: string, link: string, caption?: string): Promise<void> {
    await this.sendImageTracked(peerId, link, caption);
  }

  async sendImageTracked(
    peerId: string,
    link: string,
    caption?: string,
  ): Promise<OutboundTextReceipt> {
    this.assertConnected('sendImage');
    const res = await this.sendMessage(
      `/message/sendMedia/${encodeURIComponent(this.instanceName)}`,
      {
        number: this.toNumber(peerId),
        mediatype: 'image',
        media: link,
        ...(caption ? { caption } : {}),
      },
    );
    return { providerMessageId: res.key?.id ?? null };
  }

  async sendAudio(peerId: string, link: string): Promise<void> {
    await this.sendAudioTracked(peerId, link);
  }

  async sendAudioTracked(
    peerId: string,
    link: string,
  ): Promise<OutboundTextReceipt> {
    this.assertConnected('sendAudio');
    const res = await this.sendMessage(
      `/message/sendWhatsAppAudio/${encodeURIComponent(this.instanceName)}`,
      {
        number: this.toNumber(peerId),
        audio: link,
      },
    );
    return { providerMessageId: res.key?.id ?? null };
  }

  async sendVideo(peerId: string, link: string, caption?: string): Promise<void> {
    this.assertConnected('sendVideo');
    await this.sendMessage(
      `/message/sendMedia/${encodeURIComponent(this.instanceName)}`,
      {
        number: this.toNumber(peerId),
        mediatype: 'video',
        media: link,
        ...(caption ? { caption } : {}),
      },
    );
  }

  /** Evolution holds the media keys, so it returns the decrypted bytes. */
  override async downloadMedia(mediaId: string): Promise<DownloadedMedia> {
    const res = await this.request<{ base64?: string; mimetype?: string }>(
      'POST',
      `/chat/getBase64FromMediaMessage/${encodeURIComponent(this.instanceName)}`,
      { message: { key: { id: mediaId } }, convertToMp4: false },
    );
    if (!res.base64) {
      throw new Error(`Evolution returned no media for ${mediaId}`);
    }
    return {
      buffer: Buffer.from(res.base64, 'base64'),
      mimeType: res.mimetype ?? null,
    };
  }

  async healthCheck(): Promise<TransportHealth> {
    try {
      const res = await this.request<{ instance?: { state?: string } }>(
        'GET',
        `/instance/connectionState/${encodeURIComponent(this.instanceName)}`,
      );
      const state = res.instance?.state ?? 'unknown';
      return {
        ok: state === 'open' || state === 'connecting',
        kind: 'evolution',
        detail: state,
      };
    } catch (err) {
      return {
        ok: false,
        kind: 'evolution',
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
