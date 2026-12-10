import { describe, expect, it } from 'vitest';
import { heartbeatKey, isRunnerLive, type HeartbeatRedis } from '../src/index';

function fakeRedis(value: string | null): HeartbeatRedis {
  return {
    async get(key: string) {
      return key === heartbeatKey() ? value : null;
    },
  };
}

describe('isRunnerLive', () => {
  const now = Date.parse('2026-05-29T12:00:00.000Z');

  it('returns true for a fresh heartbeat (< 45s old)', async () => {
    const fresh = new Date(now - 10_000).toISOString();
    expect(await isRunnerLive(fakeRedis(fresh), now)).toBe(true);
  });

  it('returns false when the heartbeat key is absent', async () => {
    expect(await isRunnerLive(fakeRedis(null), now)).toBe(false);
  });

  it('returns false for a stale heartbeat (> 45s old)', async () => {
    const stale = new Date(now - 60_000).toISOString();
    expect(await isRunnerLive(fakeRedis(stale), now)).toBe(false);
  });

  it('returns false for an unparseable heartbeat value', async () => {
    expect(await isRunnerLive(fakeRedis('not-a-date'), now)).toBe(false);
  });

  it('heartbeatKey matches the /api/ready contract', () => {
    expect(heartbeatKey()).toBe('reeltor:wa-runner:heartbeat');
  });
});
