import { EventEmitter } from 'node:events';
import type IORedis from 'ioredis';
import { describe, expect, it } from 'vitest';
import { waitForRedisReady } from './redis-ready';

function fakeRedis(status: string) {
  return Object.assign(new EventEmitter(), { status }) as unknown as IORedis & EventEmitter;
}

describe('waitForRedisReady', () => {
  it('waits for the first connect instead of letting the command fail', async () => {
    const redis = fakeRedis('connecting');
    let ready = false;
    const waiting = waitForRedisReady(redis).then(() => {
      ready = true;
    });
    await Promise.resolve();
    expect(ready).toBe(false);
    redis.emit('ready');
    await waiting;
    expect(ready).toBe(true);
    expect(redis.eventNames()).toEqual([]);
  });

  it('rejects when the connection closes or never opens', async () => {
    const closed = fakeRedis('connecting');
    const waiting = waitForRedisReady(closed);
    closed.emit('close');
    await expect(waiting).rejects.toThrow(/closed/);
    await expect(waitForRedisReady(fakeRedis('connecting'), 5)).rejects.toThrow(/timeout/);
  });
});
