import { describe, expect, it, vi } from 'vitest';
import {
  WaControlPublisher,
  WaControlSubscriber,
  WaOutboundPublisher,
  WaOutboundSubscriber,
  commandsChannel,
  commandsPattern,
  userIdFromCommandsChannel,
  eventsChannel,
  outboundChannel,
  type OutboundCommand,
  type WaCommand,
  type WaEvent,
  type RedisLike,
} from '../src/index';

interface FakeRedis extends RedisLike {
  emit(channel: string, message: string): Promise<void>;
}

function makeFakeRedis(): FakeRedis {
  const handlers: Array<(channel: string, message: string) => void | Promise<void>> = [];
  let subscribed: string[] = [];
  return {
    publish: vi.fn().mockResolvedValue(1),
    subscribe: vi.fn(async (...channels: string[]) => {
      subscribed.push(...channels);
      return channels.length;
    }),
    on(event: 'message', handler: (channel: string, message: string) => void | Promise<void>) {
      if (event !== 'message') return;
      handlers.push(handler);
    },
    off() {
      handlers.length = 0;
    },
    async emit(channel: string, message: string) {
      if (!subscribed.includes(channel)) return;
      for (const h of handlers) await h(channel, message);
    },
  };
}

describe('WaControl channel constants', () => {
  it('commandsChannel is per-user', () => {
    expect(commandsChannel('user_1')).toBe('wa:commands:user_1');
    expect(commandsChannel('user_2')).toBe('wa:commands:user_2');
  });

  it('eventsChannel is per-user', () => {
    expect(eventsChannel('user_42')).toBe('wa:events:user_42');
  });

  it('outboundChannel is per-user and namespaced under wa:outbound', () => {
    expect(outboundChannel('user_42')).toBe('wa:outbound:user_42');
    expect(outboundChannel('user_99')).toBe('wa:outbound:user_99');
  });

  it('commandsPattern matches every per-user command channel', () => {
    expect(commandsPattern()).toBe('wa:commands:*');
  });

  it('userIdFromCommandsChannel parses the userId, and round-trips commandsChannel', () => {
    expect(userIdFromCommandsChannel('wa:commands:user_7')).toBe('user_7');
    expect(userIdFromCommandsChannel(commandsChannel('abc-123'))).toBe('abc-123');
    // Rejects non-command channels and the empty-userId edge.
    expect(userIdFromCommandsChannel('wa:inbound:user_7')).toBeNull();
    expect(userIdFromCommandsChannel('wa:commands:')).toBeNull();
  });
});

describe('WaControlPublisher', () => {
  it('publishes a "connect" command on the user-scoped channel', async () => {
    const redis = makeFakeRedis();
    const pub = new WaControlPublisher(redis);
    await pub.publishCommand('user_42', { kind: 'connect' });

    expect(redis.publish).toHaveBeenCalledWith(
      'wa:commands:user_42',
      JSON.stringify({ kind: 'connect' }),
    );
  });

  it('publishes a "disconnect" command', async () => {
    const redis = makeFakeRedis();
    const pub = new WaControlPublisher(redis);
    await pub.publishCommand('user_42', { kind: 'disconnect' });

    expect(redis.publish).toHaveBeenCalledWith(
      'wa:commands:user_42',
      JSON.stringify({ kind: 'disconnect' }),
    );
  });

  it('publishes an event (qr) on the events channel', async () => {
    const redis = makeFakeRedis();
    const pub = new WaControlPublisher(redis);
    await pub.publishEvent('user_42', { kind: 'qr', qr: 'PAYLOAD' });

    expect(redis.publish).toHaveBeenCalledWith(
      'wa:events:user_42',
      JSON.stringify({ kind: 'qr', qr: 'PAYLOAD' }),
    );
  });
});

describe('WaControlSubscriber', () => {
  it('routes a "connect" command from Redis to the registered handler', async () => {
    const redis = makeFakeRedis();
    const sub = new WaControlSubscriber(redis);
    const seen: Array<{ userId: string; command: WaCommand }> = [];
    await sub.onCommand('user_42', (command) =>
      void seen.push({ userId: 'user_42', command }),
    );

    await redis.emit(
      'wa:commands:user_42',
      JSON.stringify({ kind: 'connect' } as WaCommand),
    );
    expect(seen).toEqual([{ userId: 'user_42', command: { kind: 'connect' } }]);
  });

  it('only fires handlers for matching userId', async () => {
    const redis = makeFakeRedis();
    const sub = new WaControlSubscriber(redis);
    const seen: WaCommand[] = [];
    await sub.onCommand('user_42', (command) => void seen.push(command));

    // Different user — should not register a subscription for user_42's handler
    await redis.emit(
      'wa:commands:user_99',
      JSON.stringify({ kind: 'connect' } as WaCommand),
    );
    expect(seen).toHaveLength(0);
  });

  it('routes events to event handlers', async () => {
    const redis = makeFakeRedis();
    const sub = new WaControlSubscriber(redis);
    const seen: WaEvent[] = [];
    await sub.onEvent('user_42', (event) => void seen.push(event));

    await redis.emit(
      'wa:events:user_42',
      JSON.stringify({ kind: 'qr', qr: 'PAYLOAD' } as WaEvent),
    );
    expect(seen).toEqual([{ kind: 'qr', qr: 'PAYLOAD' }]);
  });

  it('silently drops malformed JSON on the channel', async () => {
    const redis = makeFakeRedis();
    const sub = new WaControlSubscriber(redis);
    const seen: WaCommand[] = [];
    await sub.onCommand('user_42', (command) => void seen.push(command));

    await redis.emit('wa:commands:user_42', 'not-json');
    expect(seen).toHaveLength(0);
  });

  it('drops messages missing required "kind" field', async () => {
    const redis = makeFakeRedis();
    const sub = new WaControlSubscriber(redis);
    const seen: WaCommand[] = [];
    await sub.onCommand('user_42', (command) => void seen.push(command));

    await redis.emit('wa:commands:user_42', JSON.stringify({ noKind: true }));
    expect(seen).toHaveLength(0);
  });
});

describe('WaOutboundPublisher', () => {
  it('publishes a first-touch outbound command on the user-scoped outbound channel', async () => {
    const redis = makeFakeRedis();
    const pub = new WaOutboundPublisher(redis);
    const cmd: OutboundCommand = {
      kind: 'first_touch',
      buyerJid: '5491122222222@s.whatsapp.net',
      text: 'Hola Ana — tengo un piso en Recoleta que encaja con lo que buscás.',
      conversationId: 'conv_abc',
      listingId: 'lst_xyz',
    };
    await pub.publishOutbound('user_42', cmd);

    expect(redis.publish).toHaveBeenCalledWith(
      'wa:outbound:user_42',
      JSON.stringify(cmd),
    );
  });
});

describe('WaOutboundSubscriber', () => {
  it('routes a first_touch outbound command to the registered handler', async () => {
    const redis = makeFakeRedis();
    const sub = new WaOutboundSubscriber(redis);
    const seen: OutboundCommand[] = [];
    await sub.onOutbound('user_42', (c) => void seen.push(c));

    const cmd: OutboundCommand = {
      kind: 'first_touch',
      buyerJid: '5491122222222@s.whatsapp.net',
      text: 'first hello',
      conversationId: 'conv_abc',
      listingId: null,
    };
    await redis.emit('wa:outbound:user_42', JSON.stringify(cmd));
    expect(seen).toEqual([cmd]);
  });

  it('only fires handler for matching userId', async () => {
    const redis = makeFakeRedis();
    const sub = new WaOutboundSubscriber(redis);
    const seen: OutboundCommand[] = [];
    await sub.onOutbound('user_42', (c) => void seen.push(c));

    await redis.emit(
      'wa:outbound:user_99',
      JSON.stringify({
        kind: 'first_touch',
        buyerJid: 'x@s.whatsapp.net',
        text: 'no',
        conversationId: 'c',
        listingId: null,
      } as OutboundCommand),
    );
    expect(seen).toHaveLength(0);
  });

  it('silently drops malformed JSON', async () => {
    const redis = makeFakeRedis();
    const sub = new WaOutboundSubscriber(redis);
    const seen: OutboundCommand[] = [];
    await sub.onOutbound('user_42', (c) => void seen.push(c));

    await redis.emit('wa:outbound:user_42', 'not-json');
    expect(seen).toHaveLength(0);
  });

  it('drops messages missing required fields', async () => {
    const redis = makeFakeRedis();
    const sub = new WaOutboundSubscriber(redis);
    const seen: OutboundCommand[] = [];
    await sub.onOutbound('user_42', (c) => void seen.push(c));

    // missing text
    await redis.emit(
      'wa:outbound:user_42',
      JSON.stringify({
        kind: 'first_touch',
        buyerJid: 'x@s.whatsapp.net',
        conversationId: 'c',
      }),
    );
    // wrong kind
    await redis.emit(
      'wa:outbound:user_42',
      JSON.stringify({
        kind: 'connect',
      }),
    );
    expect(seen).toHaveLength(0);
  });

  // --- isOutboundCommand guard: explicit rejection cases ---

  it('guard: rejects media with kind "video" (only image|audio allowed)', async () => {
    const redis = makeFakeRedis();
    const sub = new WaOutboundSubscriber(redis);
    const seen: OutboundCommand[] = [];
    await sub.onOutbound('user_42', (c) => void seen.push(c));

    await redis.emit(
      'wa:outbound:user_42',
      JSON.stringify({
        kind: 'agent_reply',
        buyerJid: 'x@s.whatsapp.net',
        text: '',
        conversationId: 'c',
        listingId: null,
        media: { kind: 'video', url: 'https://cdn.example/v.mp4' },
      }),
    );
    expect(seen).toHaveLength(0);
  });

  it('guard: rejects media with url as a number (non-string url)', async () => {
    const redis = makeFakeRedis();
    const sub = new WaOutboundSubscriber(redis);
    const seen: OutboundCommand[] = [];
    await sub.onOutbound('user_42', (c) => void seen.push(c));

    await redis.emit(
      'wa:outbound:user_42',
      JSON.stringify({
        kind: 'agent_reply',
        buyerJid: 'x@s.whatsapp.net',
        text: 'caption',
        conversationId: 'c',
        listingId: null,
        media: { kind: 'image', url: 123 },
      }),
    );
    expect(seen).toHaveLength(0);
  });

  it('guard: rejects media present but not an object (e.g. media is a string)', async () => {
    const redis = makeFakeRedis();
    const sub = new WaOutboundSubscriber(redis);
    const seen: OutboundCommand[] = [];
    await sub.onOutbound('user_42', (c) => void seen.push(c));

    await redis.emit(
      'wa:outbound:user_42',
      JSON.stringify({
        kind: 'agent_reply',
        buyerJid: 'x@s.whatsapp.net',
        text: 'hi',
        conversationId: 'c',
        listingId: null,
        media: 'x',
      }),
    );
    expect(seen).toHaveLength(0);
  });

  it('guard: accepts a valid media-only command (text empty + media present)', async () => {
    const redis = makeFakeRedis();
    const sub = new WaOutboundSubscriber(redis);
    const seen: OutboundCommand[] = [];
    await sub.onOutbound('user_42', (c) => void seen.push(c));

    const cmd = {
      kind: 'agent_reply' as const,
      buyerJid: 'x@s.whatsapp.net',
      text: '',
      conversationId: 'c',
      listingId: null,
      media: { kind: 'audio' as const, url: 'https://x/a.ogg' },
    };
    await redis.emit('wa:outbound:user_42', JSON.stringify(cmd));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual(cmd);
  });

  it('guard: accepts a valid text-only command (no media field)', async () => {
    const redis = makeFakeRedis();
    const sub = new WaOutboundSubscriber(redis);
    const seen: OutboundCommand[] = [];
    await sub.onOutbound('user_42', (c) => void seen.push(c));

    const cmd = {
      kind: 'first_touch' as const,
      buyerJid: 'x@s.whatsapp.net',
      text: 'hola',
      conversationId: 'c',
      listingId: null,
    };
    await redis.emit('wa:outbound:user_42', JSON.stringify(cmd));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual(cmd);
  });
});
