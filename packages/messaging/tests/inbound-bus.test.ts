import { describe, it, expect, vi } from 'vitest';
import {
  inboundChannel,
  WaInboundPublisher,
  WaInboundSubscriber,
  type InboundWireMessage,
  type RedisLike,
} from '../src/index';

// Minimal in-memory pub/sub fake satisfying RedisLike.
function makeFakeRedis() {
  const handlers: Array<(ch: string, msg: string) => void> = [];
  const subscribed = new Set<string>();
  const redis: RedisLike = {
    async publish(ch, msg) { if (subscribed.has(ch)) handlers.forEach((h) => h(ch, msg)); return 1; },
    async subscribe(ch) { subscribed.add(ch); return 1; },
    on(_e, h) { handlers.push(h as any); return redis; },
    off() { return redis; },
  };
  return redis;
}

describe('inbound bus', () => {
  it('names the channel per user', () => {
    expect(inboundChannel('u1')).toBe('wa:inbound:u1');
  });

  it('delivers a published inbound to the per-user handler', async () => {
    const redis = makeFakeRedis();
    const pub = new WaInboundPublisher(redis);
    const sub = new WaInboundSubscriber(redis);
    const got: InboundWireMessage[] = [];
    await sub.onInbound('u1', (m) => { got.push(m); });

    const msg: InboundWireMessage = {
      fromE164: '+549', fromName: 'A', text: 'hi',
      providerMessageId: 'wamid.1', nonTextKind: null, timestampMs: 1000, media: null,
    };
    await pub.publishInbound('u1', msg);
    expect(got).toEqual([msg]);
  });

  it('does not cross users', async () => {
    const redis = makeFakeRedis();
    const pub = new WaInboundPublisher(redis);
    const sub = new WaInboundSubscriber(redis);
    const got: InboundWireMessage[] = [];
    await sub.onInbound('u1', (m) => { got.push(m); });
    await pub.publishInbound('u2', {
      fromE164: '+1', fromName: null, text: 'x', providerMessageId: null, nonTextKind: null, timestampMs: 1, media: null,
    });
    expect(got).toEqual([]);
  });

  it('preserves a non-null media object through the JSON stringify→parse roundtrip', async () => {
    const redis = makeFakeRedis();
    const pub = new WaInboundPublisher(redis);
    const sub = new WaInboundSubscriber(redis);
    const got: InboundWireMessage[] = [];
    await sub.onInbound('u1', (m) => { got.push(m); });

    const msg: InboundWireMessage = {
      fromE164: '+549', fromName: null, text: '[audio message]',
      providerMessageId: 'wamid.r1', nonTextKind: 'audio', timestampMs: 2000,
      media: { kind: 'audio', url: 'https://app.kapso.ai/blob/abc.ogg', mimeType: 'audio/opus', sizeBytes: 4300 },
    };
    await pub.publishInbound('u1', msg);
    expect(got[0]?.media).toEqual({ kind: 'audio', url: 'https://app.kapso.ai/blob/abc.ogg', mimeType: 'audio/opus', sizeBytes: 4300 });
  });

  it('contains a handler failure instead of raising an unhandled rejection', async () => {
    const listeners: Array<(ch: string, msg: string) => unknown> = [];
    const redis: RedisLike = {
      async publish() { return 1; },
      async subscribe() { return 1; },
      on(_e, h) { listeners.push(h); return redis; },
      off() { return redis; },
    };
    const sub = new WaInboundSubscriber(redis);
    await sub.onInbound('u1', async () => { throw new Error('db down'); });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const wire = {
      fromE164: '+1', fromName: null, text: 'x', providerMessageId: null, nonTextKind: null, timestampMs: 1, media: null,
    };
    await expect(listeners[0]!(inboundChannel('u1'), JSON.stringify(wire))).resolves.toBeUndefined();
    expect(errors).toHaveBeenCalledTimes(1);
    errors.mockRestore();
  });

  it('stop() refuses new messages and waits for the one being handled', async () => {
    const listeners: Array<(ch: string, msg: string) => unknown> = [];
    const subscribed = new Set<string>();
    const redis: RedisLike = {
      async publish(ch, msg) {
        if (!subscribed.has(ch)) return 0;
        for (const h of listeners) void h(ch, msg);
        return 1;
      },
      async subscribe(ch) { subscribed.add(ch); return 1; },
      async unsubscribe(ch) { subscribed.delete(ch); return 0; },
      on(_e, h) { listeners.push(h); return redis; },
      off() { return redis; },
    };
    const sub = new WaInboundSubscriber(redis);
    let finished = false;
    await sub.onInbound('u1', async () => {
      await new Promise((r) => setTimeout(r, 20));
      finished = true;
    });
    const wire: InboundWireMessage = {
      fromE164: '+1', fromName: null, text: 'x', providerMessageId: null, nonTextKind: null, timestampMs: 1, media: null,
    };
    const pub = new WaInboundPublisher(redis);
    await pub.publishInbound('u1', wire);
    await sub.stop();
    expect(finished).toBe(true);
    // Zero receivers is what sends the next message to the durable backlog.
    expect(await pub.publishInbound('u1', wire)).toBe(0);
  });
});
