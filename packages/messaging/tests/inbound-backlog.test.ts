import { describe, it, expect } from 'vitest';
import {
  backlogKey,
  TelegramTransport,
  WaInboundPublisher,
  WaInboundBacklog,
  WA_INBOUND_BACKLOG_CAP,
  WA_INBOUND_BACKLOG_TTL_S,
  type InboundWireMessage,
  type RedisLike,
  type RedisListLike,
} from '../src/index';

/**
 * In-memory fake that records publish receiver-count AND backs a Redis list so
 * the backlog helpers (lpush/ltrim/expire/lrange/del) can be exercised without
 * a real Redis. publish() returns the number of *currently subscribed* handlers
 * for the channel, mirroring ioredis' PUBLISH return contract.
 */
function makeFakeRedis(opts?: { subscribers?: number }) {
  const lists = new Map<string, string[]>();
  const ttls = new Map<string, number>();
  let subscriberCount = opts?.subscribers ?? 0;
  const redis: RedisLike & RedisListLike = {
    async publish() {
      return subscriberCount;
    },
    async subscribe() {
      return 1;
    },
    on() {
      return redis;
    },
    off() {
      return redis;
    },
    async lpush(key, ...values) {
      const list = lists.get(key) ?? [];
      // Redis LPUSH prepends each value left-to-right, so the LAST arg ends up first.
      for (const v of values) list.unshift(v);
      lists.set(key, list);
      return list.length;
    },
    async ltrim(key, start, stop) {
      const list = lists.get(key) ?? [];
      const end = stop < 0 ? list.length + stop + 1 : stop + 1;
      lists.set(key, list.slice(start, end));
      return 'OK';
    },
    async expire(key, seconds) {
      if (!lists.has(key)) return 0;
      ttls.set(key, seconds);
      return 1;
    },
    async lrange(key, start, stop) {
      const list = lists.get(key) ?? [];
      const end = stop < 0 ? list.length + stop + 1 : stop + 1;
      return list.slice(start, end);
    },
    async lrem(key, count, value) {
      expect(count).toBe(-1);
      const list = lists.get(key) ?? [];
      const at = list.lastIndexOf(value);
      if (at === -1) return 0;
      list.splice(at, 1);
      return 1;
    },
  };
  return {
    redis,
    setSubscribers: (n: number) => {
      subscriberCount = n;
    },
    list: (key: string) => lists.get(key) ?? [],
    ttl: (key: string) => ttls.get(key),
  };
}

const sample = (over?: Partial<InboundWireMessage>): InboundWireMessage => ({
  fromE164: '+5491155555555',
  fromName: 'Ana',
  text: 'hola',
  providerMessageId: 'wamid.1',
  nonTextKind: null,
  timestampMs: 1000,
  media: null,
  ...over,
});

describe('publishInbound receiver count', () => {
  it('returns the number of subscribers that received the message', async () => {
    const { redis, setSubscribers } = makeFakeRedis({ subscribers: 1 });
    const pub = new WaInboundPublisher(redis);
    expect(await pub.publishInbound('u1', sample())).toBe(1);
    setSubscribers(0);
    expect(await pub.publishInbound('u1', sample())).toBe(0);
  });
});

describe('WaInboundBacklog', () => {
  it('names the backlog key per user', () => {
    expect(backlogKey('u1')).toBe('wa:inbound:backlog:u1');
  });

  it('pushes a message onto the per-user backlog with a cap and TTL', async () => {
    const fake = makeFakeRedis();
    const backlog = new WaInboundBacklog(fake.redis);
    await backlog.push('u1', sample({ text: 'first' }));
    await backlog.push('u1', sample({ text: 'second' }));

    const key = backlogKey('u1');
    const stored = fake.list(key).map((s) => JSON.parse(s) as InboundWireMessage);
    // FIFO order preserved by the drain (oldest-first); see drain test.
    expect(stored.map((m) => m.text)).toEqual(['second', 'first']);
    // TTL is set so an abandoned backlog self-expires.
    expect(fake.ttl(key)).toBe(WA_INBOUND_BACKLOG_TTL_S);
  });

  it('caps the backlog length to WA_INBOUND_BACKLOG_CAP (newest kept)', async () => {
    const fake = makeFakeRedis();
    const backlog = new WaInboundBacklog(fake.redis);
    for (let i = 0; i < WA_INBOUND_BACKLOG_CAP + 5; i++) {
      await backlog.push('u1', sample({ providerMessageId: `wamid.${i}`, text: `m${i}` }));
    }
    expect(fake.list(backlogKey('u1')).length).toBe(WA_INBOUND_BACKLOG_CAP);
  });

  it('drains the backlog oldest-first and clears it', async () => {
    const fake = makeFakeRedis();
    const backlog = new WaInboundBacklog(fake.redis);
    await backlog.push('u1', sample({ providerMessageId: 'a', text: 'one' }));
    await backlog.push('u1', sample({ providerMessageId: 'b', text: 'two' }));
    await backlog.push('u1', sample({ providerMessageId: 'c', text: 'three' }));

    const seen: string[] = [];
    const drained = await backlog.drain('u1', async (m) => {
      seen.push(m.text);
    });

    expect(seen).toEqual(['one', 'two', 'three']); // FIFO
    expect(drained).toBe(3);
    expect(fake.list(backlogKey('u1'))).toEqual([]); // cleared
  });

  it('drain is a no-op (0) when the backlog is empty', async () => {
    const fake = makeFakeRedis();
    const backlog = new WaInboundBacklog(fake.redis);
    let calls = 0;
    const drained = await backlog.drain('u1', async () => {
      calls++;
    });
    expect(drained).toBe(0);
    expect(calls).toBe(0);
  });

  it('skips malformed backlog entries without throwing', async () => {
    const fake = makeFakeRedis();
    // Inject a bad row directly so the drain must tolerate it.
    await fake.redis.lpush(backlogKey('u1'), 'not-json');
    await fake.redis.lpush(backlogKey('u1'), JSON.stringify(sample({ text: 'good' })));
    const backlog = new WaInboundBacklog(fake.redis);
    const seen: string[] = [];
    const drained = await backlog.drain('u1', async (m) => {
      seen.push(m.text);
    });
    // 2 entries read, 1 valid dispatched; the bad row is dropped (already 401-verified
    // upstream, an unparseable backlog row is unrecoverable — count it drained).
    expect(seen).toEqual(['good']);
    expect(drained).toBe(2);
    expect(fake.list(backlogKey('u1'))).toEqual([]);
  });

  it('does not clear messages that arrived during the drain dispatch', async () => {
    const fake = makeFakeRedis();
    const backlog = new WaInboundBacklog(fake.redis);
    await backlog.push('u1', sample({ providerMessageId: 'a', text: 'one' }));
    // Simulate a late arrival mid-drain: push a new row while dispatching.
    const drained = await backlog.drain('u1', async (m) => {
      if (m.text === 'one') {
        await fake.redis.lpush(backlogKey('u1'), JSON.stringify(sample({ text: 'late' })));
      }
    });
    expect(drained).toBe(1);
    // The late arrival must survive (not be lost by a blind DEL).
    const remaining = fake.list(backlogKey('u1')).map((s) => JSON.parse(s).text);
    expect(remaining).toEqual(['late']);
  });

  it('preserves a message the handler reports undelivered (returns false)', async () => {
    const fake = makeFakeRedis();
    const backlog = new WaInboundBacklog(fake.redis);
    await backlog.push('u1', sample({ providerMessageId: 'a', text: 'one' }));
    const seen: string[] = [];
    const drained = await backlog.drain('u1', (m) => {
      seen.push(m.text);
      return false; // not delivered — e.g. the agent's transport is gone
    });
    expect(seen).toEqual(['one']); // handler still invoked
    expect(drained).toBe(0); // nothing trimmed
    // The undelivered message must survive for a later drain (this is the whole
    // point of the durable backlog — a disconnected user can't lose messages).
    const remaining = fake.list(backlogKey('u1')).map((s) => JSON.parse(s).text);
    expect(remaining).toEqual(['one']);
  });

  it('trims only delivered messages and preserves from the first undelivered onward', async () => {
    const fake = makeFakeRedis();
    const backlog = new WaInboundBacklog(fake.redis);
    await backlog.push('u1', sample({ providerMessageId: 'a', text: 'one' })); // oldest
    await backlog.push('u1', sample({ providerMessageId: 'b', text: 'two' }));
    await backlog.push('u1', sample({ providerMessageId: 'c', text: 'three' })); // newest
    const seen: string[] = [];
    const drained = await backlog.drain('u1', (m) => {
      seen.push(m.text);
      return m.text === 'one'; // deliver the oldest only, then transport drops
    });
    // Stops at the first non-delivery — doesn't keep dispatching past it.
    expect(seen).toEqual(['one', 'two']);
    expect(drained).toBe(1);
    // 'two' (undelivered) and 'three' (never reached) survive, FIFO order intact
    // for the next drain (index 0 is newest, last index is oldest).
    const remaining = fake.list(backlogKey('u1')).map((s) => JSON.parse(s).text);
    expect(remaining).toEqual(['three', 'two']);
  });

  it('preserves all messages when the handler throws (transient error)', async () => {
    const fake = makeFakeRedis();
    const backlog = new WaInboundBacklog(fake.redis);
    await backlog.push('u1', sample({ providerMessageId: 'a', text: 'one' }));
    await backlog.push('u1', sample({ providerMessageId: 'b', text: 'two' }));
    const drained = await backlog.drain('u1', () => {
      throw new Error('redis blip mid-dispatch');
    });
    expect(drained).toBe(0);
    // A transient dispatch error must not consume the backlog.
    const remaining = fake.list(backlogKey('u1')).map((s) => JSON.parse(s).text);
    expect(remaining).toEqual(['two', 'one']);
  });

  it('delivers Telegram while WhatsApp messages wait for their transport', async () => {
    const fake = makeFakeRedis();
    const backlog = new WaInboundBacklog(fake.redis);
    const telegram = new TelegramTransport({
      botToken: 'test',
      mode: 'webhook',
      fetchImpl: async () =>
        new Response(JSON.stringify({ ok: true, result: { id: 1, username: 'bot' } })),
    } as never);
    const seen: string[] = [];
    telegram.onMessage((m) => {
      seen.push(m.text);
    });
    await telegram.connect();
    await backlog.push('u1', sample({ text: 'wa 1' }));
    await backlog.push('u1', sample({ fromE164: 'tg:77', text: 'tg 1', channel: 'telegram' }));
    await backlog.push('u1', sample({ text: 'wa 2' }));
    await backlog.push('u1', sample({ fromE164: 'tg:77', text: 'tg 2', channel: 'telegram' }));
    expect(await backlog.drain('u1', (m) => telegram.deliverInbound(m))).toBe(2);
    expect(seen).toEqual(['tg 1', 'tg 2']);
    const remaining = fake.list(backlogKey('u1')).map((s) => JSON.parse(s).text);
    expect(remaining).toEqual(['wa 2', 'wa 1']);
    await telegram.disconnect();
  });
});
