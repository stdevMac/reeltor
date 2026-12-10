import { describe, expect, it } from 'vitest';
import { assertRedisUrlTrustedForProduction } from '../src/env.js';

describe('worker assertRedisUrlTrustedForProduction (S1 twin)', () => {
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
