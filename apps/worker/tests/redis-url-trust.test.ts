import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertRedisUrlTrustedForProduction } from '../src/env.js';

describe('worker assertRedisUrlTrustedForProduction (S1 twin)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('accepts a passwordless remote host only with the explicit opt-in', () => {
    vi.stubEnv('REDIS_ALLOW_PASSWORDLESS', 'true');
    expect(() =>
      assertRedisUrlTrustedForProduction('redis://red-private:6379'),
    ).not.toThrow();
  });

  it('rejects passwordless redis:// on a remote host', () => {
    expect(() =>
      assertRedisUrlTrustedForProduction('redis://10.0.0.5:6379'),
    ).toThrow(/authentication or TLS/i);
  });

  it('accepts passworded redis:// and rediss://', () => {
    expect(() =>
      assertRedisUrlTrustedForProduction('redis://:secret@10.0.0.5:6379'),
    ).not.toThrow();
    expect(() =>
      assertRedisUrlTrustedForProduction('rediss://10.0.0.5:6379'),
    ).not.toThrow();
  });

  it('allows passwordless localhost', () => {
    expect(() =>
      assertRedisUrlTrustedForProduction('redis://localhost:6379'),
    ).not.toThrow();
  });
});
