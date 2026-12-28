import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  classifySendFailure,
  DisabledTransport,
  EvolutionTransport,
  isExternalMessagingEnabled,
  MetaCloudTransport,
  OutsideWindowError,
  parseEvolutionWebhook,
  parseMetaDeliveryFailures,
  parseMetaWebhookPayload,
  parseTelegramUpdate,
  resolveMessagingConfig,
  splitTelegramMessage,
  TelegramTransport,
  verifyEvolutionApiKey,
  verifyMetaSignature,
  verifyMetaWebhookChallenge,
  verifyTelegramWebhookSecret,
  type InboundSubscriberLike,
  type InboundWireMessage,
  type WaEvent,
} from '../src/index';

function makeFakeSubscriber(): InboundSubscriberLike & {
  push: (userId: string, wire: InboundWireMessage) => Promise<void>;
  unsubscribed: string[];
} {
  const handlers = new Map<
    string,
    (msg: InboundWireMessage) => void | Promise<void>
  >();
  const unsubscribed: string[] = [];
  return {
    unsubscribed,
    async onInbound(userId, handler) {
      handlers.set(userId, handler);
    },
    async offInbound(userId) {
      handlers.delete(userId);
      unsubscribed.push(userId);
    },
    async push(userId, wire) {
      const h = handlers.get(userId);
      if (h) await h(wire);
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('resolveMessagingConfig & DisabledTransport', () => {
  it('defaults to WA_TRANSPORT=disabled with externalMessagingEnabled=false', () => {
    const cfg = resolveMessagingConfig({});
    expect(cfg.waTransport).toBe('disabled');
    expect(cfg.telegramEnabled).toBe(false);
    expect(cfg.externalMessagingEnabled).toBe(false);
    expect(isExternalMessagingEnabled({})).toBe(false);
  });

  it('enables external messaging when TELEGRAM_BOT_TOKEN or WA_TRANSPORT is set', () => {
    expect(isExternalMessagingEnabled({ TELEGRAM_BOT_TOKEN: '123:abc' })).toBe(true);
    expect(isExternalMessagingEnabled({ WA_TRANSPORT: 'meta-cloud' })).toBe(true);
    expect(isExternalMessagingEnabled({ WA_TRANSPORT: 'evolution' })).toBe(true);
    expect(isExternalMessagingEnabled({ WA_TRANSPORT: 'disabled' })).toBe(false);
  });

  it('honors TELEGRAM_MODE and EVOLUTION_INSTANCE_NAME over legacy defaults', () => {
    const cfg = resolveMessagingConfig({
      TELEGRAM_BOT_TOKEN: '123:abc',
      TELEGRAM_MODE: 'webhook',
      EVOLUTION_INSTANCE_NAME: 'my-brokerage',
      EVOLUTION_INSTANCE_PREFIX: 'legacy-prefix',
    });
    expect(cfg.telegramMode).toBe('webhook');
    expect(cfg.evolutionInstancePrefix).toBe('my-brokerage');

    const pollingCfg = resolveMessagingConfig({
      TELEGRAM_BOT_TOKEN: '123:abc',
      TELEGRAM_MODE: 'polling',
      TELEGRAM_WEBHOOK_URL: 'https://example.com/hook',
      EVOLUTION_INSTANCE_PREFIX: 'legacy-prefix',
    });
    expect(pollingCfg.telegramMode).toBe('polling');
    expect(pollingCfg.evolutionInstancePrefix).toBe('legacy-prefix');
  });

  it('DisabledTransport is healthy and rejects outbound sends', async () => {
    const t = new DisabledTransport();
    await t.connect();
    expect(t.getOwnJid()).toBeNull();
    expect(await t.healthCheck()).toEqual({
      ok: true,
      kind: 'disabled',
      detail: 'disabled',
    });
    await expect(t.sendText()).rejects.toThrow(/disabled/i);
    await t.disconnect();
  });
});

describe('MetaCloudTransport', () => {
  it('verifies hub.challenge GET subscription requests', () => {
    const okParams = new URLSearchParams({
      'hub.mode': 'subscribe',
      'hub.verify_token': 'my-verify-token',
      'hub.challenge': 'challenge-999',
    });
    expect(verifyMetaWebhookChallenge(okParams, 'my-verify-token')).toEqual({
      ok: true,
      challenge: 'challenge-999',
    });
    expect(verifyMetaWebhookChallenge(okParams, 'wrong-token')).toEqual({
      ok: false,
    });
  });

  it('verifies X-Hub-Signature-256 HMAC-SHA256 signatures in constant time', () => {
    const raw = Buffer.from('{"object":"whatsapp_business_account"}');
    const secret = 'meta_app_secret_123';
    const sig = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;

    expect(
      verifyMetaSignature({ rawBody: raw, signatureHeader: sig, appSecret: secret }),
    ).toBe(true);
    expect(
      verifyMetaSignature({
        rawBody: raw,
        signatureHeader: 'sha256=' + '0'.repeat(64),
        appSecret: secret,
      }),
    ).toBe(false);
    expect(
      verifyMetaSignature({ rawBody: raw, signatureHeader: null, appSecret: secret }),
    ).toBe(false);
  });

  it('parses text and media webhook payloads', () => {
    const events = parseMetaWebhookPayload({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: {
                  phone_number_id: 'pn_123',
                  display_phone_number: '+5491100001111',
                },
                contacts: [{ wa_id: '5491122223333', profile: { name: 'Ana' } }],
                messages: [
                  {
                    id: 'wamid.1',
                    from: '5491122223333',
                    timestamp: '1700000000',
                    type: 'text',
                    text: { body: 'Hola, sigue disponible?' },
                  },
                  {
                    id: 'wamid.2',
                    from: '5491122223333',
                    timestamp: '1700000010',
                    type: 'image',
                    image: { id: 'media_77', mime_type: 'image/jpeg', caption: 'Esta' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(events).toHaveLength(2);
    expect(events[0]!.phoneNumberId).toBe('pn_123');
    expect(events[0]!.message).toMatchObject({
      fromE164: '+5491122223333',
      fromName: 'Ana',
      text: 'Hola, sigue disponible?',
      providerMessageId: 'wamid.1',
      channel: 'whatsapp',
    });
    expect(events[1]!.message.media).toMatchObject({
      kind: 'image',
      mediaId: 'media_77',
      mimeType: 'image/jpeg',
    });
  });

  it('sends text via Graph API v22.0, surfaces 131047 as OutsideWindowError, and downloads media in 2 steps', async () => {
    const sub = makeFakeSubscriber();
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith('/pn_1/messages')) {
        const body = JSON.parse(String(init?.body)) as { text?: { body?: string } };
        if (body.text?.body === 'trigger-131047') {
          return jsonResponse({ error: { code: 131047, message: 'Re-engagement message' } }, 400);
        }
        return jsonResponse({ messages: [{ id: 'wamid.out.1' }] });
      }
      if (url === 'https://lookaside.fbsbx.com/download/media_99') {
        return new Response(Uint8Array.from([1, 2, 3, 4]), {
          status: 200,
          headers: { 'content-type': 'audio/ogg' },
        });
      }
      if (url.endsWith('/media_99')) {
        return jsonResponse({
          url: 'https://lookaside.fbsbx.com/download/media_99',
          mime_type: 'audio/ogg',
        });
      }
      return jsonResponse({ id: 'pn_1' });
    });

    const t = new MetaCloudTransport({
      userId: 'u1',
      ownJid: '5491100001111@s.whatsapp.net',
      subscriber: sub,
      phoneNumberId: 'pn_1',
      accessToken: 'meta-tok',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await t.connect();
    const receipt = await t.sendTextTracked('5491122223333@s.whatsapp.net', 'Hola!');
    expect(receipt).toEqual({ providerMessageId: 'wamid.out.1' });
    expect(calls[0]!.url).toBe('https://graph.facebook.com/v22.0/pn_1/messages');

    await expect(
      t.sendText('5491122223333@s.whatsapp.net', 'trigger-131047'),
    ).rejects.toBeInstanceOf(OutsideWindowError);

    const media = await t.downloadMedia('media_99');
    expect(media.mimeType).toBe('audio/ogg');
    expect([...media.buffer]).toEqual([1, 2, 3, 4]);

    await t.disconnect();
    expect(sub.unsubscribed).toEqual(['u1']);
  });
});

describe('TelegramTransport', () => {
  it('verifies webhook secret and parses private updates', () => {
    expect(verifyTelegramWebhookSecret('sec-1', 'sec-1')).toBe(true);
    expect(verifyTelegramWebhookSecret('sec-2', 'sec-1')).toBe(false);

    const wire = parseTelegramUpdate({
      update_id: 42,
      message: {
        message_id: 7,
        date: 1700000000,
        chat: { id: 987654, type: 'private', first_name: 'Lucas', username: 'lucasdev' },
        from: { id: 987654, is_bot: false, first_name: 'Lucas' },
        text: 'Quiero coordinar una visita',
      },
    });
    expect(wire).toMatchObject({
      fromE164: 'tg:987654',
      fromName: 'Lucas',
      text: 'Quiero coordinar una visita',
      providerMessageId: 'tg:987654:7',
      channel: 'telegram',
    });

    // Ignores group chats
    expect(
      parseTelegramUpdate({
        update_id: 43,
        message: {
          message_id: 8,
          date: 1700000000,
          chat: { id: -1001, type: 'supergroup' },
          text: 'group noise',
        },
      }),
    ).toBeNull();
  });

  it('polls getUpdates, dispatches inbound, sends text & escalations', async () => {
    const sentPayloads: Array<{ method: string; body: unknown }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = url.split('/').pop() ?? '';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      sentPayloads.push({ method, body });
      if (method === 'getMe') {
        return jsonResponse({ ok: true, result: { id: 555, username: 'reeltor_bot' } });
      }
      if (method === 'getUpdates') {
        return jsonResponse({
          ok: true,
          result: [
            {
              update_id: 101,
              message: {
                message_id: 12,
                date: 1700000100,
                chat: { id: 321, type: 'private', first_name: 'Maria' },
                text: 'Precio?',
              },
            },
          ],
        });
      }
      if (method === 'sendMessage') {
        return jsonResponse({ ok: true, result: { message_id: 77 } });
      }
      return jsonResponse({ ok: true, result: {} });
    });

    const t = new TelegramTransport({
      botToken: '123:TESTTOKEN',
      mode: 'webhook',
      escalationChatId: '999000',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const received: Array<{ fromJid: string; text: string }> = [];
    t.onMessage((msg) => {
      received.push({ fromJid: msg.fromJid, text: msg.text });
    });

    await t.connect();
    expect(t.getOwnJid()).toBe('tg:bot:555');

    const count = await t.pollOnce();
    expect(count).toBe(1);
    expect(received).toEqual([{ fromJid: 'tg:321', text: 'Precio?' }]);

    const receipt = await t.sendTextTracked('tg:321', 'USD 180,000');
    expect(receipt).toEqual({ providerMessageId: 'tg:321:77' });

    const esc = await t.sendEscalation('Buyer needs callback');
    expect(esc).toEqual({ providerMessageId: 'tg:999000:77' });

    // Chunk long messages over 4096 chars into multiple sendMessage calls
    const longText = `${'A'.repeat(3000)}\n\n${'B'.repeat(2000)}`;
    expect(splitTelegramMessage(longText)).toHaveLength(2);
    sentPayloads.length = 0;
    await t.sendTextTracked('tg:321', longText);
    expect(sentPayloads.filter((p) => p.method === 'sendMessage')).toHaveLength(2);

    // Send .ogg Opus voice replies via sendVoice, non-Opus audio via sendAudio
    sentPayloads.length = 0;
    await t.sendAudioTracked('tg:321', 'https://cdn.example/voice.ogg?sig=1');
    expect(sentPayloads[0]).toMatchObject({
      method: 'sendVoice',
      body: { chat_id: '321', voice: 'https://cdn.example/voice.ogg?sig=1' },
    });

    sentPayloads.length = 0;
    await t.sendAudioTracked('tg:321', 'https://cdn.example/track.mp3');
    expect(sentPayloads[0]).toMatchObject({
      method: 'sendAudio',
      body: { chat_id: '321', audio: 'https://cdn.example/track.mp3' },
    });

    await t.disconnect();
  });

  it('calls deleteWebhook on polling boot', async () => {
    const methods: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const method = String(input).split('/').pop() ?? '';
      methods.push(method);
      if (method === 'getMe') {
        return jsonResponse({ ok: true, result: { id: 556, username: 'poll_bot' } });
      }
      if (method === 'deleteWebhook') {
        return jsonResponse({ ok: true, result: true });
      }
      return jsonResponse({ ok: true, result: [] });
    });

    const t = new TelegramTransport({
      botToken: '123:POLLTOKEN',
      mode: 'polling',
      pollTimeoutSeconds: 1,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await t.connect();
    await t.disconnect();
    expect(methods).toContain('deleteWebhook');
  });
});

describe('EvolutionTransport', () => {
  it('verifies apikey and parses qrcode.updated, connection.update, and messages.upsert', () => {
    expect(verifyEvolutionApiKey('evo-key', 'evo-key')).toBe(true);
    expect(verifyEvolutionApiKey('wrong', 'evo-key')).toBe(false);

    expect(
      parseEvolutionWebhook({
        event: 'qrcode.updated',
        instance: 'reeltor_u1',
        data: { qrcode: { base64: 'data:image/png;base64,AAA' } },
      }),
    ).toEqual({
      kind: 'qr',
      instance: 'reeltor_u1',
      event: { kind: 'qr', qr: 'data:image/png;base64,AAA' },
    });

    expect(
      parseEvolutionWebhook({
        event: 'connection.update',
        instance: 'reeltor_u1',
        data: { state: 'open', wuid: '5491100001111@s.whatsapp.net' },
      }),
    ).toMatchObject({
      kind: 'connection',
      instance: 'reeltor_u1',
      event: { kind: 'connected', jid: '5491100001111@s.whatsapp.net' },
    });

    const inbound = parseEvolutionWebhook({
      event: 'messages.upsert',
      instance: 'reeltor_u1',
      data: {
        key: { remoteJid: '5491199998888@s.whatsapp.net', fromMe: false, id: 'evo-m1' },
        pushName: 'Diego',
        messageTimestamp: 1700000200,
        message: { conversation: 'Hola desde Evolution' },
      },
    });
    expect(inbound).toMatchObject({
      kind: 'inbound',
      instance: 'reeltor_u1',
      message: {
        fromE164: '+5491199998888',
        fromName: 'Diego',
        text: 'Hola desde Evolution',
        providerMessageId: 'evo-m1',
      },
    });
  });

  it('emits WaEvent { kind: "qr" } on connect and sends text via Evolution REST API', async () => {
    const sub = makeFakeSubscriber();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/instance/connect/')) {
        return jsonResponse({ base64: 'data:image/png;base64,QRDATA' });
      }
      if (url.includes('/message/sendText/')) {
        return jsonResponse({ key: { id: 'evo-out-1' } });
      }
      if (url.includes('/instance/connectionState/')) {
        return jsonResponse({ instance: { state: 'open' } });
      }
      return jsonResponse({});
    });

    const t = new EvolutionTransport({
      userId: 'u1',
      ownJid: '5491100001111@s.whatsapp.net',
      subscriber: sub,
      apiUrl: 'http://evolution:8080',
      apiKey: 'evo-secret',
      instanceName: 'reeltor_u1',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const events: WaEvent[] = [];
    t.onEvent((e) => {
      events.push(e);
    });

    await t.connect();
    expect(events).toContainEqual({
      kind: 'qr',
      qr: 'data:image/png;base64,QRDATA',
    });

    const receipt = await t.sendTextTracked('5491199998888@s.whatsapp.net', 'Hola Diego!');
    expect(receipt).toEqual({ providerMessageId: 'evo-out-1' });

    expect(await t.healthCheck()).toEqual({
      ok: true,
      kind: 'evolution',
      detail: 'open',
    });

    await t.close();
    // Clean close() / disconnect() must NOT log out the paired phone session!
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes('/instance/logout/')),
    ).toBe(false);

    await t.logout();
    // Explicit user-initiated logout() DOES call DELETE /instance/logout/<instance>.
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).includes('/instance/logout/')),
    ).toBe(true);
  });
});

describe('MetaCloud non-message events', () => {
  it('ignores reactions and system notices so the assistant never answers them', () => {
    const msg = (type: string) => ({
      id: `wamid.${type}`,
      from: '5491122223333',
      timestamp: '1700000000',
      type,
    });
    const events = parseMetaWebhookPayload({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: 'pn_123' },
                messages: [msg('reaction'), msg('system'), msg('unsupported')],
              },
            },
          ],
        },
      ],
    });
    expect(events.map((e) => e.message.providerMessageId)).toEqual([
      'wamid.unsupported',
    ]);
  });
});

describe('TelegramTransport robustness', () => {
  it('bounds a long poll with a timeout even when an abort signal is passed', async () => {
    const t = new TelegramTransport({
      botToken: '1:T',
      mode: 'webhook',
      pollTimeoutSeconds: -9.5, // (timeout + 10) * 1000 = 500ms
      fetchImpl: ((_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal!.reason),
          );
        })) as unknown as typeof fetch,
    });
    await expect(t.pollOnce(new AbortController().signal)).rejects.toThrow(
      /timed out or aborted/,
    );
  });

  it('refuses a WhatsApp message instead of answering it as a Telegram chat', async () => {
    const t = new TelegramTransport({
      botToken: '1:T',
      mode: 'webhook',
      fetchImpl: (async () =>
        jsonResponse({ ok: true, result: { id: 1 } })) as unknown as typeof fetch,
    });
    const got: string[] = [];
    t.onMessage((m) => {
      got.push(m.fromJid);
    });
    await t.connect();
    const wire: InboundWireMessage = {
      fromE164: '+5491122223333',
      fromName: null,
      text: 'hola',
      providerMessageId: 'w1',
      nonTextKind: null,
      timestampMs: 1,
      media: null,
      channel: 'whatsapp',
    };
    expect(await t.deliverInbound(wire)).toBe(false);
    expect(
      await t.deliverInbound({ ...wire, fromE164: 'tg:9', channel: 'telegram' }),
    ).toBe(true);
    expect(got).toEqual(['tg:9']);
  });
});

describe('EvolutionTransport pairing and media', () => {
  function evo(
    fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
    sub = makeFakeSubscriber(),
  ) {
    return new EvolutionTransport({
      userId: 'u1',
      ownJid: '5491100001111@s.whatsapp.net',
      subscriber: sub,
      apiUrl: 'http://evolution:8080',
      apiKey: 'evo-secret',
      instanceName: 'reeltor_u1',
      webhookUrl: 'https://homes.example/api/whatsapp/evolution/webhook',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
  }

  it('creates the instance with an authenticated webhook and reads the nested QR', async () => {
    let createBody: any;
    const t = evo(async (url, init) => {
      if (url.includes('/instance/connect/')) return jsonResponse({}, 404);
      createBody = JSON.parse(String(init?.body));
      return jsonResponse({
        instance: { status: 'connecting' },
        qrcode: { base64: 'data:image/png;base64,NEW' },
      });
    });
    const events: WaEvent[] = [];
    t.onEvent((e) => {
      events.push(e);
    });
    await t.connect();
    expect(createBody.webhook.headers).toEqual({ apikey: 'evo-secret' });
    expect(events).toEqual([{ kind: 'qr', qr: 'data:image/png;base64,NEW' }]);
  });

  it('refreshes the webhook of an existing instance and does not claim an unpaired one is connected', async () => {
    const calls: string[] = [];
    const t = evo(async (url) => {
      calls.push(url);
      return jsonResponse(
        url.includes('/instance/connect/') ? { instance: { state: 'close' } } : {},
      );
    });
    const events: WaEvent[] = [];
    t.onEvent((e) => {
      events.push(e);
    });
    await t.connect();
    expect(calls.some((u) => u.includes('/webhook/set/reeltor_u1'))).toBe(true);
    expect(events).toEqual([{ kind: 'state', state: 'connecting' }]);
  });

  it('resolves @lid senders to their phone and never exposes the sender-written media URL', () => {
    const upsert = (key: object) =>
      parseEvolutionWebhook({
        event: 'messages.upsert',
        instance: 'reeltor_u1',
        data: {
          key: { fromMe: false, id: 'M1', ...key },
          message: {
            audioMessage: { mimetype: 'audio/ogg', url: 'http://169.254.169.254/x' },
          },
        },
      });
    const ok = upsert({
      remoteJid: '123456789012345@lid',
      remoteJidAlt: '5491122223333@s.whatsapp.net',
    });
    expect(ok).toMatchObject({
      kind: 'inbound',
      message: {
        fromE164: '+5491122223333',
        media: { url: null, mediaId: 'M1' },
      },
    });
    expect(upsert({ remoteJid: '123456789012345@lid' }).kind).toBe('ignored');
  });

  it('leaves inbound alone when the sidecar is down', async () => {
    const sub = makeFakeSubscriber();
    const onInbound = vi.spyOn(sub, 'onInbound');
    const t = evo(async () => {
      throw new Error('ECONNREFUSED');
    }, sub);
    await expect(t.connect()).rejects.toThrow('ECONNREFUSED');
    expect(onInbound).not.toHaveBeenCalled();
    expect(t.getOwnJid()).toBeNull();
  });

  it.each([
    ['text', { extendedTextMessage: { text: 'ok', contextInfo: { stanzaId: 'A1' } } }],
    ['voice note', { audioMessage: { contextInfo: { stanzaId: 'A1' } } }],
    ['photo', { imageMessage: { contextInfo: { stanzaId: 'A1' } } }],
    ['video', { videoMessage: { contextInfo: { stanzaId: 'A1' } } }],
    ['document', { documentMessage: { contextInfo: { stanzaId: 'A1' } } }],
    [
      'captioned document',
      {
        documentWithCaptionMessage: {
          message: { documentMessage: { caption: 'plano', contextInfo: { stanzaId: 'A1' } } },
        },
      },
    ],
  ])('knows which message a %s answers', (_kind, message) => {
    const event = (data: object) =>
      parseEvolutionWebhook({
        event: 'messages.upsert',
        instance: 'reeltor_u1',
        data: { key: { remoteJid: '5491122223333@s.whatsapp.net', id: 'M1' }, ...data },
      });
    expect(event({ message })).toMatchObject({ message: { quotedMessageId: 'A1' } });
    expect(
      event({ message: { conversation: 'ok' }, contextInfo: { stanzaId: 'A1' } }),
    ).toMatchObject({ message: { quotedMessageId: 'A1' } });
  });

  it('downloads decrypted media through Evolution', async () => {
    const t = evo(async () =>
      jsonResponse({
        base64: Buffer.from('voice').toString('base64'),
        mimetype: 'audio/ogg',
      }),
    );
    const media = await t.downloadMedia('M1');
    expect(media.buffer.toString()).toBe('voice');
    expect(media.mimeType).toBe('audio/ogg');
  });
});

describe('parseMetaDeliveryFailures', () => {
  const payload = (statuses: unknown[]) => ({
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: { metadata: { phone_number_id: 'pn_1' }, statuses },
          },
        ],
      },
    ],
  });

  it('returns failed sends and ignores delivered and read receipts', () => {
    expect(
      parseMetaDeliveryFailures(
        payload([
          { id: 'wamid.1', status: 'delivered', recipient_id: '549' },
          { id: 'wamid.2', status: 'read', recipient_id: '549' },
          {
            id: 'wamid.3',
            status: 'failed',
            recipient_id: '549',
            errors: [{ code: 131047, title: 'Re-engagement message' }],
          },
          { id: 'wamid.4', status: 'failed' },
        ]),
      ),
    ).toEqual([
      { phoneNumberId: 'pn_1', providerMessageId: 'wamid.3', code: 131047 },
      { phoneNumberId: 'pn_1', providerMessageId: 'wamid.4', code: null },
    ]);
  });

  it('ignores unrelated payloads', () => {
    expect(parseMetaDeliveryFailures(null)).toEqual([]);
    expect(parseMetaDeliveryFailures({ object: 'page', entry: [] })).toEqual([]);
  });
});

describe('stopping inbound while replies still go out', () => {
  it('telegram waits for the update being handled and confirms it', async () => {
    const offsets: Array<number | undefined> = [];
    let served = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = String(input).split('/').pop() ?? '';
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (method === 'getMe') {
        return jsonResponse({ ok: true, result: { id: 1, username: 'b' } });
      }
      if (method === 'sendMessage') {
        return jsonResponse({ ok: true, result: { message_id: 9 } });
      }
      if (method !== 'getUpdates') return jsonResponse({ ok: true, result: true });
      if (body.timeout === 0) {
        offsets.push(body.offset);
        return jsonResponse({ ok: true, result: [] });
      }
      if (!served) {
        served = true;
        return jsonResponse({
          ok: true,
          result: [
            {
              update_id: 41,
              message: {
                message_id: 1,
                date: 1700000000,
                chat: { id: 7, type: 'private' },
                text: 'hola',
              },
            },
          ],
        });
      }
      return new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    });
    const t = new TelegramTransport({
      botToken: '1:T',
      mode: 'polling',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    let handled = false;
    let started = false;
    t.onMessage(async () => {
      started = true;
      await new Promise((r) => setTimeout(r, 20));
      handled = true;
    });
    await t.connect();
    await vi.waitFor(() => expect(started).toBe(true));
    await t.stopInbound();
    expect(handled).toBe(true);
    expect(offsets).toEqual([42]);
    await expect(t.sendTextTracked('tg:7', 'chau')).resolves.toEqual({
      providerMessageId: 'tg:7:9',
    });
    await t.disconnect();
  });

  it('telegram never confirms updates it did not handle', async () => {
    const message = (id: number) => ({
      update_id: id,
      message: {
        message_id: id,
        date: 1700000000,
        chat: { id: 7, type: 'private' },
        text: `m${id}`,
      },
    });
    const confirmed: number[] = [];
    let served = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = String(input).split('/').pop() ?? '';
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (method === 'getMe') {
        return jsonResponse({ ok: true, result: { id: 1, username: 'b' } });
      }
      if (method !== 'getUpdates') return jsonResponse({ ok: true, result: true });
      if (body.timeout === 0) {
        confirmed.push(body.offset);
        return jsonResponse({ ok: true, result: [] });
      }
      if (served) {
        return new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
        );
      }
      served = true;
      return jsonResponse({ ok: true, result: [message(41), message(42), message(43)] });
    });
    const t = new TelegramTransport({
      botToken: '1:T',
      mode: 'polling',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const handled: string[] = [];
    let release!: () => void;
    const busy = new Promise<void>((resolve) => (release = resolve));
    t.onMessage(async (m) => {
      handled.push(m.text);
      if (m.text === 'm42') await busy;
    });
    await t.connect();
    await vi.waitFor(() => expect(handled).toEqual(['m41', 'm42']));
    const stopped = t.stopInbound();
    release();
    await stopped;
    expect(handled).toEqual(['m41', 'm42']);
    expect(confirmed).toEqual([43]);
    await t.disconnect();
  });
});

describe('sending', () => {
  const PHONE = '5491155550000@s.whatsapp.net';
  const TELEGRAM = 'tg:5491155550000';
  const transports = {
    'meta-cloud': (fetchImpl: typeof fetch) =>
      new MetaCloudTransport({
        userId: 'u1',
        ownJid: '5491100000000@s.whatsapp.net',
        subscriber: makeFakeSubscriber(),
        phoneNumberId: 'pn',
        accessToken: 'token',
        fetchImpl,
      }),
    evolution: (fetchImpl: typeof fetch) =>
      new EvolutionTransport({
        userId: 'u1',
        ownJid: '5491100000000@s.whatsapp.net',
        subscriber: makeFakeSubscriber(),
        apiUrl: 'http://evolution.test',
        apiKey: 'k',
        instanceName: 'i',
        fetchImpl,
      }),
    telegram: (fetchImpl: typeof fetch) =>
      new TelegramTransport({
        botToken: 'token',
        mode: 'webhook',
        fetchImpl,
      }),
  };
  /** Connected, with `fetchImpl` answering from then on. */
  async function connected(kind: Kind, fetchImpl: () => Promise<Response>) {
    let ready = false;
    const t = transports[kind](async () =>
      ready ? fetchImpl() : jsonResponse({ ok: true, result: {}, instance: { state: 'open' } }),
    );
    await t.connect();
    ready = true;
    return t;
  }
  type Kind = keyof typeof transports;
  const kinds = Object.keys(transports) as Kind[];
  const ownPeer = (kind: Kind) => (kind === 'telegram' ? TELEGRAM : PHONE);

  it.each(kinds)('%s only writes to its own addresses', async (kind) => {
    const fetchImpl = vi.fn(async () => jsonResponse({ ok: true, result: {} }));
    const t = await connected(kind, fetchImpl);
    const foreign = [
      kind === 'telegram' ? PHONE : TELEGRAM,
      'web:5491155550000',
      '5491155550000-123@g.us',
      '',
    ];
    for (const peer of foreign) {
      const sends = [
        t.sendText(peer, 'hola'),
        t.sendTextTracked!(peer, 'hola'),
        t.sendImage!(peer, 'https://example.com/a.jpg'),
        t.sendAudio!(peer, 'https://example.com/a.ogg'),
      ];
      for (const result of await Promise.allSettled(sends)) {
        expect(result.status, peer).toBe('rejected');
        expect(classifySendFailure((result as PromiseRejectedResult).reason)).toBe('rejected');
      }
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  const refusal = { error: { code: 100, message: 'no' }, description: 'no', message: 'no' };
  const answers: Array<[string, () => Response | Promise<Response>, string]> = [
    ['400', () => jsonResponse(refusal, 400), 'rejected'],
    ['403', () => jsonResponse(refusal, 403), 'rejected'],
    ['500', () => jsonResponse(refusal, 500), 'unknown'],
    ['502 without JSON', () => new Response('<html>', { status: 502 }), 'unknown'],
    ['a timeout', () => Promise.reject(new DOMException('late', 'TimeoutError')), 'unknown'],
    ['a broken connection', () => Promise.reject(new TypeError('fetch failed')), 'unknown'],
    [
      'no connection',
      () =>
        Promise.reject(
          new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }),
        ),
      'not_sent',
    ],
  ];
  it.each(kinds.flatMap((kind) => answers.map((a) => [kind, ...a] as const)))(
    '%s: %s',
    async (kind, _name, answer, outcome) => {
      const fetchImpl = vi.fn(async () => answer());
      const t = await connected(kind, fetchImpl);
      const err = await t.sendTextTracked!(ownPeer(kind), 'hola').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect(classifySendFailure(err)).toBe(outcome);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    },
  );

  it.each(kinds)('%s waits out a rate limit', async (kind) => {
    vi.useFakeTimers();
    try {
      const ok = {
        ok: true,
        result: { message_id: 1 },
        messages: [{ id: 'm1' }],
        key: { id: 'm1' },
      };
      const fetchImpl = vi
        .fn()
        .mockImplementationOnce(async () => jsonResponse(refusal, 429))
        .mockImplementation(async () => jsonResponse(ok));
      const t = await connected(kind, fetchImpl);
      const sending = t.sendTextTracked!(ownPeer(kind), 'hola');
      await vi.runAllTimersAsync();
      expect((await sending).providerMessageId).toBeTruthy();
      expect(fetchImpl).toHaveBeenCalledTimes(2);

      fetchImpl.mockImplementation(async () => jsonResponse(refusal, 429));
      const failing = t.sendTextTracked!(ownPeer(kind), 'hola').catch(
        (e: unknown) => e,
      );
      await vi.runAllTimersAsync();
      expect(classifySendFailure(await failing)).toBe('not_sent');
    } finally {
      vi.useRealTimers();
    }
  });
});

it.each([
  ['/start casa-en-palermo', 'es-419', 'Hola, me interesa esta propiedad. [#casa-en-palermo]'],
  ['/start casa-1', 'pt-br', 'Olá, tenho interesse neste imóvel. [#casa-1]'],
  ['/start@CasaBot casa-1', undefined, "Hi, I'm interested in this property. [#casa-1]"],
  ['/start', 'es', 'Hola'],
  ['/start now please', 'en', '/start now please'],
])('reads the Telegram Start button as words: %s (%s)', (text, language_code, words) => {
  const wire = parseTelegramUpdate({
    update_id: 1,
    message: {
      message_id: 1,
      date: 1700000000,
      chat: { id: 5, type: 'private' },
      from: { id: 5, language_code },
      text,
    },
  });
  expect(wire?.text).toBe(words);
});
