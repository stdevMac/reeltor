import { describe, expect, it, vi } from 'vitest';
import { FakeTransport, type MessagingTransport, type TelegramTransport } from '@reeltor/messaging';
import { CompositeMessagingTransport } from '../src/messaging/runtime';
import { SEND_METHODS, UnsupportedSendError, type SendMethod } from '../src/messaging/send-through';
import { createThreadTransport } from '../src/messaging/thread-transport';
import { ANA, setup } from './helpers/engine-harness';

const ARGS: Record<SendMethod, unknown[]> = {
  sendText: ['hola'],
  sendTextTracked: ['hola'],
  sendTemplate: [{ name: 'aviso', language: 'es', bodyParameters: [] }],
  sendInteractive: [{ type: 'flow' }],
  sendCarousel: ['¿Cuál?', []],
  sendImage: ['https://cdn.example/1.jpg', 'Living'],
  sendImageTracked: ['https://cdn.example/1.jpg', 'Living'],
  sendAudio: ['https://cdn.example/1.ogg'],
  sendAudioTracked: ['https://cdn.example/1.ogg'],
  sendVideo: ['https://cdn.example/1.mp4', 'Recorrido'],
  sendTyping: [],
  sendTypingStop: [],
  sendRead: ['wamid.1'],
};
const COSMETIC = ['sendTyping', 'sendTypingStop', 'sendRead'];
const UNTRACKED: Record<string, string> = {
  sendTextTracked: 'sendText',
  sendImageTracked: 'sendImage',
  sendAudioTracked: 'sendAudio',
};

const withSends = (methods: readonly string[]) => {
  const calls: unknown[][] = [];
  const transport = {
    kind: 'fake',
    getOwnJid: () => 'mate@s.whatsapp.net',
    ...Object.fromEntries(
      methods.map((name) => [
        name,
        async (...args: unknown[]) => {
          calls.push([name, ...args]);
          return { providerMessageId: 'wamid.sent' };
        },
      ]),
    ),
  } as unknown as MessagingTransport;
  return { transport, calls };
};
const own = {
  none: () => null,
  connected: () => withSends(SEND_METHODS).transport,
  'without any optional method': () => withSends(['sendText']).transport,
};
const call = (transport: MessagingTransport, name: SendMethod) =>
  (transport[name] as (...args: unknown[]) => Promise<unknown>)(ANA, ...ARGS[name]);

const wrappers = {
  ...Object.fromEntries(
    Object.entries(own).map(([kind, getOwn]) => [
      `an agent's own transport: ${kind}`,
      (real: MessagingTransport) => createThreadTransport(getOwn, async () => real),
    ]),
  ),
  'WhatsApp next to Telegram': (real: MessagingTransport) =>
    new CompositeMessagingTransport({
      wa: Object.assign(real, { onMessage: () => {} }),
      telegram: new FakeTransport() as unknown as TelegramTransport,
      attachTelegramInbound: false,
    }),
};

describe.each(Object.entries(wrappers))('%s', (_kind, wrap) => {
  it.each(SEND_METHODS)('%s goes out through the transport of the thread', async (name) => {
    const { transport, calls } = withSends(SEND_METHODS);
    await call(wrap(transport), name);
    expect(calls).toEqual([[name, ANA, ...ARGS[name]]]);
  });

  it.each(SEND_METHODS)('%s is never reported as sent when that one lacks it', async (name) => {
    const { transport, calls } = withSends(SEND_METHODS.filter((m) => m !== name));
    const sent = call(wrap(transport), name);
    if (UNTRACKED[name]) {
      expect(await sent).toEqual({ providerMessageId: null });
      expect(calls).toEqual([[UNTRACKED[name], ANA, ...ARGS[name]]]);
      return;
    }
    if (COSMETIC.includes(name)) await sent;
    else await expect(sent).rejects.toBeInstanceOf(UnsupportedSendError);
    expect(calls).toEqual([]);
  });

  it.each(['sendImageTracked', 'sendAudioTracked'] as const)(
    '%s fails when there is no plain send either',
    async (name) => {
      const { transport } = withSends(['sendText']);
      await expect(call(wrap(transport), name)).rejects.toBeInstanceOf(UnsupportedSendError);
    },
  );
});

describe('what is not a send stays on the agent’s own transport', () => {
  const never = async (): Promise<MessagingTransport> => {
    throw new Error('WhatsApp is not connected');
  };

  it('with one', async () => {
    const mine = new FakeTransport({ ownJid: 'me@s.whatsapp.net' });
    const downloadMedia = vi.fn(async () => ({ buffer: Buffer.alloc(0), mimeType: null }));
    Object.assign(mine, { downloadMedia });
    const transport = createThreadTransport(() => mine, never);
    const seen = vi.fn();
    transport.onMessage(seen);
    transport.onConnectionUpdate(seen);
    transport.onEvent!(seen);
    await transport.connect();
    expect(seen).toHaveBeenCalledTimes(2);
    expect(transport.kind).toBe('fake');
    expect(transport.getOwnJid()).toBe('me@s.whatsapp.net');
    await transport.downloadMedia!('file-1');
    expect(downloadMedia).toHaveBeenCalledWith('file-1');
    expect(await transport.healthCheck()).toMatchObject({ ok: true, kind: 'fake' });
    await transport.disconnect();
    expect(mine.getOwnJid()).toBeNull();
  });

  it('without one', async () => {
    const transport = createThreadTransport(() => null, never);
    await transport.connect();
    transport.onMessage(() => {});
    transport.onConnectionUpdate(() => {});
    transport.onEvent!(() => {});
    expect(transport.kind).toBe('disabled');
    expect(transport.getOwnJid()).toBeNull();
    // Callers look before they download or deliver.
    expect(transport.downloadMedia).toBeUndefined();
    expect(transport.deliverInbound).toBeUndefined();
    expect(await transport.healthCheck()).toMatchObject({ kind: 'disabled' });
    await transport.disconnect();
    for (const name of SEND_METHODS) {
      await expect(call(transport, name)).rejects.toThrow('not connected');
    }
  });
});

describe('the assistant of an agent without a number of their own', () => {
  const start = async (options: Record<string, unknown>, lacks: string[] = []) => {
    const t = await setup(options);
    for (const name of lacks) Object.assign(t.transport, { [name]: undefined });
    (t.engine as unknown as { transport: MessagingTransport }).transport =
      createThreadTransport(() => null, async () => t.transport);
    return t;
  };
  const photos = {
    decide: () => ({ kind: 'send_photos', count: 2, caption: 'Mirá' }) as never,
    resolveListingPhotos: async () => [
      { url: 'https://cdn.example/1.jpg', aiEnhanced: false },
      { url: 'https://cdn.example/2.jpg', aiEnhanced: false },
    ],
  };

  it('sends the photos it says it sent', async () => {
    const t = await start(photos);
    await t.say(ANA, 'fotos');
    expect(t.transport.sent.filter((m) => m.kind === 'image').map((m) => m.link)).toEqual([
      'https://cdn.example/1.jpg',
      'https://cdn.example/2.jpg',
    ]);
  });

  it('hands over to a person when photos cannot be sent', async () => {
    const t = await start(photos, ['sendImage', 'sendImageTracked']);
    await t.say(ANA, 'fotos');
    expect(t.transcript.filter((m) => m.bodyText?.includes('Mirá'))).toEqual([]);
    expect(await t.storage.getMode(ANA)).toBe('escalated');
  });

  it('sends a link where there is no video, and text where there is no voice', async () => {
    const video = await start(
      {
        decide: () => ({ kind: 'send_video', caption: 'Recorrido' }) as never,
        resolveListingVideo: async () => ({ url: 'https://cdn.example/1.mp4' }),
      },
      ['sendVideo'],
    );
    await video.say(ANA, 'video');
    expect(video.sentTo(ANA)).toEqual(['Recorrido\n\nhttps://cdn.example/1.mp4']);

    const voice = await start(
      { synthesizeVoiceReply: async () => ({ url: 'https://cdn.example/1.ogg' }) },
      ['sendAudio', 'sendAudioTracked'],
    );
    await voice.say(ANA, 'hola');
    expect(voice.sentTo(ANA)).toEqual(['respuesta']);
  });
});
