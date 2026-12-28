import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  answerFailure,
  foreignAddress,
  requestFailure,
  retryRateLimited,
  whatsappNumber,
} from '../send-failure';
import {
  OutsideWindowError,
  type DownloadedMedia,
  type InboundMedia,
  type InboundWireMessage,
  type OutboundTextReceipt,
  type TransportHealth,
} from '../types';
import {
  WebhookBusTransport,
  type WebhookBusTransportOptions,
} from '../webhook-bus-transport';

export const META_GRAPH_API_VERSION = 'v22.0';
export const META_GRAPH_BASE_URL = `https://graph.facebook.com/${META_GRAPH_API_VERSION}`;
const DEFAULT_TIMEOUT_MS = 15_000;
/** Rate limits that Meta may answer with a plain 400. */
const META_RATE_LIMIT_CODES = new Set([4, 80007, 130429, 131048, 131056]);

/**
 * Verify Meta Cloud API `GET /api/whatsapp/webhook` subscription challenge.
 */
export function verifyMetaWebhookChallenge(
  searchParams: URLSearchParams,
  expectedVerifyToken: string | null | undefined,
): { ok: true; challenge: string } | { ok: false } {
  if (!expectedVerifyToken) return { ok: false };
  const mode = searchParams.get('hub.mode');
  const token = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');
  if (mode !== 'subscribe' || !token || !challenge) return { ok: false };
  const a = Buffer.from(token, 'utf8');
  const b = Buffer.from(expectedVerifyToken, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false };
  return { ok: true, challenge };
}

/**
 * Verify Meta Cloud API `X-Hub-Signature-256` HMAC-SHA256 webhook signature.
 */
export function verifyMetaSignature(input: {
  rawBody: Buffer | string;
  signatureHeader: string | null | undefined;
  appSecret: string | null | undefined;
}): boolean {
  const { rawBody, signatureHeader, appSecret } = input;
  if (!appSecret || !signatureHeader) return false;
  if (!signatureHeader.startsWith('sha256=')) return false;
  const providedHex = signatureHeader.slice('sha256='.length).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) return false;

  const expectedHex = createHmac('sha256', appSecret)
    .update(rawBody)
    .digest('hex');
  return timingSafeEqual(
    Buffer.from(providedHex, 'hex'),
    Buffer.from(expectedHex, 'hex'),
  );
}

export interface ParsedMetaInboundEvent {
  phoneNumberId: string;
  displayPhoneNumber: string | null;
  message: InboundWireMessage;
}

interface MetaWebhookMessage {
  id?: string;
  from?: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  image?: { id?: string; mime_type?: string; caption?: string };
  audio?: { id?: string; mime_type?: string };
  video?: { id?: string; mime_type?: string; caption?: string };
  document?: { id?: string; mime_type?: string; caption?: string; filename?: string };
  sticker?: { id?: string; mime_type?: string };
  location?: { latitude?: number; longitude?: number; name?: string; address?: string };
  contacts?: Array<{ name?: { formatted_name?: string }; phones?: Array<{ phone?: string }> }>;
  interactive?: {
    type?: string;
    button_reply?: { id?: string; title?: string };
    list_reply?: { id?: string; title?: string };
  };
  button?: { text?: string; payload?: string };
  context?: { id?: string };
  referral?: {
    ctwa_clid?: string;
    source_id?: string;
    source_type?: string;
    source_url?: string;
    headline?: string;
    body?: string;
    image_url?: string;
    video_url?: string;
  };
}

/**
 * Parse a Meta WhatsApp Cloud API webhook POST payload into normalized
 * `InboundWireMessage` events keyed by `phoneNumberId`.
 */
export function parseMetaWebhookPayload(
  payload: unknown,
): ParsedMetaInboundEvent[] {
  if (!payload || typeof payload !== 'object') return [];
  const root = payload as {
    object?: string;
    entry?: Array<{
      changes?: Array<{
        field?: string;
        value?: {
          metadata?: {
            phone_number_id?: string;
            display_phone_number?: string;
          };
          contacts?: Array<{
            wa_id?: string;
            profile?: { name?: string };
          }>;
          messages?: MetaWebhookMessage[];
        };
      }>;
    }>;
  };

  if (root.object !== 'whatsapp_business_account' || !Array.isArray(root.entry)) {
    return [];
  }

  const events: ParsedMetaInboundEvent[] = [];

  for (const entry of root.entry) {
    for (const change of entry.changes ?? []) {
      if (change.field && change.field !== 'messages') continue;
      const value = change.value;
      const phoneNumberId = value?.metadata?.phone_number_id;
      if (!phoneNumberId || !Array.isArray(value?.messages)) continue;

      const contactNames = new Map<string, string>();
      for (const c of value.contacts ?? []) {
        if (c.wa_id && c.profile?.name) {
          contactNames.set(c.wa_id, c.profile.name);
        }
      }

      for (const msg of value.messages) {
        if (!msg.from) continue;
        const fromDigits = msg.from.replace(/\D/g, '');
        if (!fromDigits) continue;
        // Emoji reactions and "changed their number" notices are not questions:
        // surfacing them as text made the assistant answer "[reaction message]".
        if (msg.type === 'reaction' || msg.type === 'system') continue;
        const fromE164 = `+${fromDigits}`;
        const fromName = contactNames.get(msg.from) ?? null;

        let text = '';
        let nonTextKind: InboundWireMessage['nonTextKind'] = null;
        let media: InboundMedia | null = null;

        switch (msg.type) {
          case 'text':
            text = (msg.text?.body ?? '').trim();
            break;
          case 'button':
            text = (msg.button?.text ?? msg.button?.payload ?? '').trim();
            break;
          case 'interactive':
            text = (
              msg.interactive?.button_reply?.title ??
              msg.interactive?.list_reply?.title ??
              msg.interactive?.button_reply?.id ??
              msg.interactive?.list_reply?.id ??
              ''
            ).trim();
            break;
          case 'image':
            nonTextKind = 'image';
            text = (msg.image?.caption ?? '').trim() || '[image]';
            media = {
              kind: 'image',
              url: null,
              mimeType: msg.image?.mime_type ?? 'image/jpeg',
              sizeBytes: null,
              mediaId: msg.image?.id ?? null,
            };
            break;
          case 'audio':
            nonTextKind = 'audio';
            text = '[audio message]';
            media = {
              kind: 'audio',
              url: null,
              mimeType: msg.audio?.mime_type ?? 'audio/ogg',
              sizeBytes: null,
              mediaId: msg.audio?.id ?? null,
            };
            break;
          case 'video':
            nonTextKind = 'video';
            text = (msg.video?.caption ?? '').trim() || '[video]';
            media = {
              kind: 'video',
              url: null,
              mimeType: msg.video?.mime_type ?? 'video/mp4',
              sizeBytes: null,
              mediaId: msg.video?.id ?? null,
            };
            break;
          case 'document':
            nonTextKind = 'document';
            text =
              (msg.document?.caption ?? '').trim() ||
              (msg.document?.filename
                ? `[document: ${msg.document.filename}]`
                : '[document]');
            media = {
              kind: 'document',
              url: null,
              mimeType: msg.document?.mime_type ?? null,
              sizeBytes: null,
              mediaId: msg.document?.id ?? null,
            };
            break;
          case 'sticker':
            nonTextKind = 'sticker';
            text = '[sticker]';
            media = {
              kind: 'sticker',
              url: null,
              mimeType: msg.sticker?.mime_type ?? 'image/webp',
              sizeBytes: null,
              mediaId: msg.sticker?.id ?? null,
            };
            break;
          case 'location':
            nonTextKind = 'location';
            text =
              msg.location?.name ||
              msg.location?.address ||
              `[location: ${msg.location?.latitude ?? 0},${msg.location?.longitude ?? 0}]`;
            break;
          case 'contacts':
            nonTextKind = 'contact';
            text =
              msg.contacts?.[0]?.name?.formatted_name
                ? `[contact: ${msg.contacts[0].name.formatted_name}]`
                : '[contact]';
            break;
          default:
            nonTextKind = 'unknown';
            text = `[${msg.type ?? 'unknown'} message]`;
            break;
        }

        if (!text) continue;

        const tsSec = Number(msg.timestamp);
        const timestampMs =
          Number.isFinite(tsSec) && tsSec > 0 ? tsSec * 1000 : Date.now();

        const adReferral = msg.referral?.ctwa_clid
          ? {
              ctwaClid: msg.referral.ctwa_clid,
              sourceId: msg.referral.source_id,
              sourceType: msg.referral.source_type,
              sourceUrl: msg.referral.source_url,
              headline: msg.referral.headline,
              body: msg.referral.body,
              mediaUrl: msg.referral.image_url ?? msg.referral.video_url,
              capturedAt: new Date(timestampMs).toISOString(),
            }
          : null;

        events.push({
          phoneNumberId,
          displayPhoneNumber: value.metadata?.display_phone_number ?? null,
          message: {
            fromE164,
            fromName,
            text,
            providerMessageId: msg.id ?? null,
            quotedMessageId: msg.context?.id ?? null,
            nonTextKind,
            timestampMs,
            media,
            adReferral,
            channel: 'whatsapp',
          },
        });
      }
    }
  }

  return events;
}

export interface MetaDeliveryFailure {
  phoneNumberId: string;
  /** Id Meta returned when it accepted the send. */
  providerMessageId: string;
  /** Meta error code, e.g. 131047 (outside the 24h window). */
  code: number | null;
}

/**
 * Meta accepts most sends and reports the ones it could not deliver later, in
 * `value.statuses[]` of the same webhook. Returns only those failures.
 */
export function parseMetaDeliveryFailures(
  payload: unknown,
): MetaDeliveryFailure[] {
  const root = payload as {
    object?: string;
    entry?: Array<{
      changes?: Array<{
        value?: {
          metadata?: { phone_number_id?: string };
          statuses?: Array<{
            id?: string;
            status?: string;
            errors?: Array<{ code?: number }>;
          }>;
        };
      }>;
    }>;
  } | null;
  if (
    root?.object !== 'whatsapp_business_account' ||
    !Array.isArray(root.entry)
  ) {
    return [];
  }
  const failures: MetaDeliveryFailure[] = [];
  for (const change of root.entry.flatMap((e) => e.changes ?? [])) {
    const phoneNumberId = change.value?.metadata?.phone_number_id;
    if (!phoneNumberId) continue;
    for (const s of change.value?.statuses ?? []) {
      if (s.status !== 'failed' || !s.id) continue;
      failures.push({
        phoneNumberId,
        providerMessageId: s.id,
        code: s.errors?.[0]?.code ?? null,
      });
    }
  }
  return failures;
}

export interface MetaCloudTransportOptions extends WebhookBusTransportOptions {
  phoneNumberId: string;
  accessToken: string;
  graphBaseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Official Meta WhatsApp Cloud API transport (`WA_TRANSPORT=meta-cloud`).
 * Uses pure HTTPS Graph API v22.0 with zero third-party BSP fees (1,000 free
 * service conversations/month). Apache-2.0 clean.
 */
export class MetaCloudTransport extends WebhookBusTransport {
  readonly kind = 'meta-cloud' as const;
  private readonly phoneNumberId: string;
  private readonly accessToken: string;
  private readonly graphBaseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opts: MetaCloudTransportOptions) {
    super(opts);
    if (!opts.phoneNumberId?.trim()) {
      throw new Error('MetaCloudTransport requires phoneNumberId');
    }
    if (!opts.accessToken?.trim()) {
      throw new Error('MetaCloudTransport requires accessToken');
    }
    this.phoneNumberId = opts.phoneNumberId.trim();
    this.accessToken = opts.accessToken.trim();
    this.graphBaseUrl = (opts.graphBaseUrl ?? META_GRAPH_BASE_URL).replace(
      /\/+$/,
      '',
    );
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  private toRecipient(peerId: string): string {
    const number = whatsappNumber(peerId);
    if (!number) throw foreignAddress(this.kind);
    return number;
  }

  private postMessage(
    payload: Record<string, unknown>,
  ): Promise<OutboundTextReceipt> {
    return retryRateLimited(() => this.postOnce(payload));
  }

  private async postOnce(
    payload: Record<string, unknown>,
  ): Promise<OutboundTextReceipt> {
    const url = `${this.graphBaseUrl}/${encodeURIComponent(this.phoneNumberId)}/messages`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          ...payload,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw requestFailure('meta', 'Meta Cloud API request', err);
    }

    const json = (await res.json().catch(() => null)) as {
      messages?: Array<{ id?: string }>;
      error?: { code?: number; message?: string; error_subcode?: number };
    } | null;

    if (!res.ok) {
      const code = json?.error?.code;
      if (code === 131047) {
        throw new OutsideWindowError(json?.error?.message);
      }
      throw answerFailure(
        'meta',
        `Meta Cloud API error (${res.status}${code ? ` / ${code}` : ''}): ${json?.error?.message ?? 'request rejected'}`,
        {
          status: res.status,
          code,
          rateLimited: code !== undefined && META_RATE_LIMIT_CODES.has(code),
        },
      );
    }

    return {
      providerMessageId: json?.messages?.[0]?.id ?? null,
    };
  }

  async sendText(peerId: string, text: string): Promise<void> {
    await this.sendTextTracked(peerId, text);
  }

  async sendTextTracked(
    peerId: string,
    text: string,
  ): Promise<OutboundTextReceipt> {
    this.assertConnected('sendText');
    return this.postMessage({
      to: this.toRecipient(peerId),
      type: 'text',
      text: { preview_url: false, body: text },
    });
  }

  async sendTemplate(
    peerId: string,
    input: { name: string; language: string; bodyParameters: string[] },
  ): Promise<OutboundTextReceipt> {
    this.assertConnected('sendTemplate');
    return this.postMessage({
      to: this.toRecipient(peerId),
      type: 'template',
      template: {
        name: input.name,
        language: { code: input.language },
        ...(input.bodyParameters.length > 0
          ? {
              components: [
                {
                  type: 'body',
                  parameters: input.bodyParameters.map((text) => ({
                    type: 'text',
                    text,
                  })),
                },
              ],
            }
          : {}),
      },
    });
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
    return this.postMessage({
      to: this.toRecipient(peerId),
      type: 'image',
      image: { link, ...(caption ? { caption } : {}) },
    });
  }

  async sendAudio(peerId: string, link: string): Promise<void> {
    await this.sendAudioTracked(peerId, link);
  }

  async sendAudioTracked(
    peerId: string,
    link: string,
  ): Promise<OutboundTextReceipt> {
    this.assertConnected('sendAudio');
    return this.postMessage({
      to: this.toRecipient(peerId),
      type: 'audio',
      audio: { link },
    });
  }

  async sendVideo(peerId: string, link: string, caption?: string): Promise<void> {
    this.assertConnected('sendVideo');
    await this.postMessage({
      to: this.toRecipient(peerId),
      type: 'video',
      video: { link, ...(caption ? { caption } : {}) },
    });
  }

  async sendRead(_peerId: string, messageId: string): Promise<void> {
    if (!this.connected) return;
    await this.postMessage({
      status: 'read',
      message_id: messageId,
    }).catch(() => {});
  }

  /**
   * 2-step Meta Cloud API media download:
   *   1. GET /{mediaId} with Bearer token → `{ url, mime_type }`
   *   2. GET {url} with Bearer token → raw bytes
   */
  async downloadMedia(mediaId: string): Promise<DownloadedMedia> {
    const metaUrl = `${this.graphBaseUrl}/${encodeURIComponent(mediaId)}`;
    const metaRes = await this.fetchImpl(metaUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${this.accessToken}` },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!metaRes.ok) {
      throw new Error(`Meta media lookup failed (${metaRes.status})`);
    }
    const meta = (await metaRes.json()) as {
      url?: string;
      mime_type?: string;
    };
    if (!meta.url) {
      throw new Error(`Meta media lookup returned no URL for ${mediaId}`);
    }

    const binRes = await this.fetchImpl(meta.url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${this.accessToken}` },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!binRes.ok) {
      throw new Error(`Meta media download failed (${binRes.status})`);
    }
    const buffer = Buffer.from(await binRes.arrayBuffer());
    return {
      buffer,
      mimeType: meta.mime_type ?? binRes.headers.get('content-type'),
    };
  }

  async healthCheck(): Promise<TransportHealth> {
    try {
      const url = `${this.graphBaseUrl}/${encodeURIComponent(this.phoneNumberId)}?fields=id,display_phone_number`;
      const res = await this.fetchImpl(url, {
        headers: { Authorization: `Bearer ${this.accessToken}` },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) {
        return { ok: false, kind: 'meta-cloud', detail: `HTTP ${res.status}` };
      }
      return { ok: true, kind: 'meta-cloud', detail: this.phoneNumberId };
    } catch (err) {
      return {
        ok: false,
        kind: 'meta-cloud',
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
