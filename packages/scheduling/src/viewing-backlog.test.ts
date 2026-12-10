import { describe, it, expect, vi } from 'vitest';
import {
  ViewingNotifyBacklog,
  ViewingBacklogDrainer,
  viewingBacklogKey,
  VIEWING_BACKLOG_CAP,
  VIEWING_BACKLOG_TTL_S,
} from './viewing-backlog';
import { publishViewingNotification, type ViewingNotification } from './notify-events';

function reminder(userId: string, viewingId: string): ViewingNotification {
  return {
    kind: 'buyer_reminder',
    userId,
    viewingId,
    buyerJid: 'j@s.whatsapp.net',
    conversationId: 'c1',
    listingId: 'l1',
    startAtIso: '2026-07-01T17:00:00Z',
    listingLabel: 'Av. Santa Fe 1234',
    agentTimezone: 'UTC',
    locale: 'es-AR',
    buyerLocale: 'es-AR',
  };
}

/** Minimal in-memory Redis list, head=index 0 (LPUSH prepends). */
function fakeListRedis() {
  const store = new Map<string, string[]>();
  const expires = new Map<string, number>();
  return {
    store,
    expires,
    lpush: vi.fn(async (key: string, value: string) => {
      const arr = store.get(key) ?? [];
      arr.unshift(value);
      store.set(key, arr);
      return arr.length;
    }),
    ltrim: vi.fn(async (key: string, start: number, stop: number) => {
      const arr = store.get(key) ?? [];
      // emulate Redis LTRIM with possibly-negative stop
      const s = start < 0 ? arr.length + start : start;
      const e = stop < 0 ? arr.length + stop : stop;
      store.set(key, arr.slice(s, e + 1));
      return 'OK';
    }),
    expire: vi.fn(async (key: string, seconds: number) => {
      expires.set(key, seconds);
      return 1;
    }),
    lrange: vi.fn(async (key: string, start: number, stop: number) => {
      const arr = store.get(key) ?? [];
      const s = start < 0 ? arr.length + start : start;
      const e = stop < 0 ? arr.length + stop : stop;
      return arr.slice(s, e + 1);
    }),
  };
}

describe('ViewingNotifyBacklog', () => {
  it('push LPUSHes, caps with LTRIM, and arms a TTL', async () => {
    const redis = fakeListRedis();
    const backlog = new ViewingNotifyBacklog(redis);
    await backlog.push(reminder('u1', 'v1'));
    const key = viewingBacklogKey('u1');
    expect(redis.lpush).toHaveBeenCalledWith(key, expect.stringContaining('buyer_reminder'));
    expect(redis.ltrim).toHaveBeenCalledWith(key, 0, VIEWING_BACKLOG_CAP - 1);
    expect(redis.expire).toHaveBeenCalledWith(key, VIEWING_BACKLOG_TTL_S);
  });

  it('drains oldest-first and removes only delivered entries', async () => {
    const redis = fakeListRedis();
    const backlog = new ViewingNotifyBacklog(redis);
    // push v1 then v2 then v3 → store head=v3,v2,v1; oldest is v1.
    await backlog.push(reminder('u1', 'v1'));
    await backlog.push(reminder('u1', 'v2'));
    await backlog.push(reminder('u1', 'v3'));
    const seen: string[] = [];
    const processed = await backlog.drain('u1', (n) => {
      seen.push(n.viewingId);
      return true;
    });
    expect(processed).toBe(3);
    expect(seen).toEqual(['v1', 'v2', 'v3']); // FIFO
    expect(redis.store.get(viewingBacklogKey('u1'))).toEqual([]);
  });

  it('preserves an undelivered message AND everything newer than it', async () => {
    const redis = fakeListRedis();
    const backlog = new ViewingNotifyBacklog(redis);
    await backlog.push(reminder('u1', 'v1'));
    await backlog.push(reminder('u1', 'v2'));
    await backlog.push(reminder('u1', 'v3'));
    const seen: string[] = [];
    // deliver v1, then report v2 NOT delivered → stop, keep v2 + v3.
    const processed = await backlog.drain('u1', (n) => {
      seen.push(n.viewingId);
      return n.viewingId !== 'v2';
    });
    expect(processed).toBe(1);
    expect(seen).toEqual(['v1', 'v2']);
    const remaining = (redis.store.get(viewingBacklogKey('u1')) ?? []).map(
      (s) => (JSON.parse(s) as ViewingNotification).viewingId,
    );
    expect(remaining).toEqual(['v3', 'v2']); // head→tail = newest→oldest
  });

  it('drops unparseable / unrecognised rows but keeps draining', async () => {
    const redis = fakeListRedis();
    const key = viewingBacklogKey('u1');
    redis.store.set(key, [
      JSON.stringify(reminder('u1', 'v2')), // newest
      'not json',
      JSON.stringify({ kind: 'nope' }),
      JSON.stringify(reminder('u1', 'v1')), // oldest
    ]);
    const backlog = new ViewingNotifyBacklog(redis);
    const seen: string[] = [];
    const processed = await backlog.drain('u1', (n) => {
      seen.push(n.viewingId);
      return true;
    });
    expect(processed).toBe(4);
    expect(seen).toEqual(['v1', 'v2']);
    expect(redis.store.get(key)).toEqual([]);
  });
});

describe('ViewingBacklogDrainer', () => {
  it('register drains immediately and routes by userId', async () => {
    const drained: string[] = [];
    const backlog = {
      drain: vi.fn(async (userId: string, handler: (n: ViewingNotification) => unknown) => {
        drained.push(userId);
        await handler(reminder(userId, 'v1'));
        return 1;
      }),
    };
    const dispatched: Array<{ userId: string; viewingId: string }> = [];
    const drainer = new ViewingBacklogDrainer({
      backlog,
      dispatch: (userId, n) => {
        dispatched.push({ userId, viewingId: n.viewingId });
        return true;
      },
    });
    await drainer.register('u1');
    expect(drained).toEqual(['u1']);
    expect(dispatched).toEqual([{ userId: 'u1', viewingId: 'v1' }]);
  });

  it('a tick drains every registered user; unregister stops it', async () => {
    const backlog = { drain: vi.fn(async (_userId: string, _handler: unknown) => 0) };
    const drainer = new ViewingBacklogDrainer({ backlog, dispatch: () => true });
    await drainer.register('u1');
    await drainer.register('u2');
    backlog.drain.mockClear();
    await drainer.tick();
    expect(backlog.drain.mock.calls.map((c) => c[0]).sort()).toEqual(['u1', 'u2']);
    drainer.unregister('u1');
    backlog.drain.mockClear();
    await drainer.tick();
    expect(backlog.drain.mock.calls.map((c) => c[0])).toEqual(['u2']);
  });

  it('a tick iterates a snapshot — unregister mid-tick does not skip a later user', async () => {
    // Adversarial-review HIGH: tick() awaits drainNow per user, so a connection
    // event can unregister another user mid-loop. Iterating the live Set would
    // skip an as-yet-unvisited user; the snapshot guarantees every user
    // registered at tick-start is still drained.
    const drained: string[] = [];
    let drainerRef: ViewingBacklogDrainer;
    const backlog = {
      drain: vi.fn(async (userId: string) => {
        drained.push(userId);
        // While draining the first user, unregister the second — this mutates
        // the underlying Set mid-iteration.
        if (userId === 'u1') drainerRef.unregister('u2');
        return 0;
      }),
    };
    const drainer = new ViewingBacklogDrainer({ backlog, dispatch: () => true });
    drainerRef = drainer;
    await drainer.register('u1');
    await drainer.register('u2');
    backlog.drain.mockClear();
    drained.length = 0;
    await drainer.tick();
    // Both u1 AND u2 were drained even though u2 was unregistered during u1's drain.
    expect(drained.sort()).toEqual(['u1', 'u2']);
  });
});

describe('publishViewingNotification durability', () => {
  it('returns the receiver count and does NOT backlog when delivered live', async () => {
    const redis = { ...fakeListRedis(), publish: vi.fn().mockResolvedValue(2) };
    const count = await publishViewingNotification(redis, reminder('u1', 'v1'));
    expect(count).toBe(2);
    expect(redis.lpush).not.toHaveBeenCalled();
  });

  it('pushes to the durable backlog on a 0-subscriber publish (list-capable client)', async () => {
    const redis = { ...fakeListRedis(), publish: vi.fn().mockResolvedValue(0) };
    const count = await publishViewingNotification(redis, reminder('u1', 'v1'));
    expect(count).toBe(0);
    expect(redis.lpush).toHaveBeenCalledWith(
      viewingBacklogKey('u1'),
      expect.stringContaining('buyer_reminder'),
    );
  });

  it('a publish-only client (no list ops) is back-compat: no throw, no backlog', async () => {
    const redis = { publish: vi.fn().mockResolvedValue(0) };
    await expect(publishViewingNotification(redis, reminder('u1', 'v1'))).resolves.toBe(0);
  });

  it('a backlog push failure never breaks the publish path', async () => {
    const redis = {
      ...fakeListRedis(),
      publish: vi.fn().mockResolvedValue(0),
      lpush: vi.fn().mockRejectedValue(new Error('redis down')),
    };
    await expect(publishViewingNotification(redis, reminder('u1', 'v1'))).resolves.toBe(0);
  });
});
