import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import {
  encryptSecret,
  decryptSecret,
  decryptSecretWithRotation,
} from './secret-crypto';

const KEY = randomBytes(32).toString('base64');
const PREV_KEY = randomBytes(32).toString('base64');

describe('secret-crypto round-trip', () => {
  it('encrypts and decrypts back to the plaintext', () => {
    const env = encryptSecret('hunter2', KEY);
    expect(decryptSecret(env, KEY)).toBe('hunter2');
  });

  it('rejects a tampered ciphertext (GCM auth tag)', () => {
    const env = JSON.parse(encryptSecret('secret', KEY));
    env.ct = Buffer.from('tampered').toString('base64');
    expect(() => decryptSecret(JSON.stringify(env), KEY)).toThrow();
  });
});

describe('decryptSecret malformed-envelope validation (L38)', () => {
  function base() {
    return JSON.parse(encryptSecret('x', KEY)) as Record<string, unknown>;
  }

  it('throws a clear typed error (not a raw crypto error) on non-string iv', () => {
    const env = base();
    env.iv = 123; // not a string
    expect(() => decryptSecret(JSON.stringify(env), KEY)).toThrow(
      /secret-crypto: malformed envelope/i,
    );
  });

  it('throws on missing iv/tag/ct fields', () => {
    for (const field of ['iv', 'tag', 'ct']) {
      const env = base();
      delete env[field];
      expect(() => decryptSecret(JSON.stringify(env), KEY)).toThrow(
        /secret-crypto: malformed envelope/i,
      );
    }
  });

  it('throws on an IV that is not 12 bytes', () => {
    const env = base();
    env.iv = randomBytes(16).toString('base64'); // wrong length
    expect(() => decryptSecret(JSON.stringify(env), KEY)).toThrow(
      /secret-crypto: malformed envelope/i,
    );
  });

  it('throws on an auth tag that is not 16 bytes', () => {
    const env = base();
    env.tag = randomBytes(8).toString('base64'); // wrong length
    expect(() => decryptSecret(JSON.stringify(env), KEY)).toThrow(
      /secret-crypto: malformed envelope/i,
    );
  });

  it('throws on an unsupported version field', () => {
    const env = base();
    env.v = 99;
    expect(() => decryptSecret(JSON.stringify(env), KEY)).toThrow(
      /secret-crypto/i,
    );
  });

  it('still rejects the existing wrong-alg case', () => {
    const env = base();
    env.alg = 'aes-128-gcm';
    expect(() => decryptSecret(JSON.stringify(env), KEY)).toThrow(
      /unsupported alg/i,
    );
  });

  it('throws on non-JSON input', () => {
    expect(() => decryptSecret('not json {', KEY)).toThrow();
  });
});

describe('decryptSecretWithRotation (WA-02)', () => {
  it('decrypts with the primary key', () => {
    const env = encryptSecret('primary-secret', KEY);
    expect(decryptSecretWithRotation(env, KEY, PREV_KEY)).toBe('primary-secret');
  });

  it('falls back to the previous key when primary fails', () => {
    const env = encryptSecret('rotated-secret', PREV_KEY);
    expect(decryptSecretWithRotation(env, KEY, PREV_KEY)).toBe('rotated-secret');
  });

  it('tries every previous key', () => {
    const other = randomBytes(32).toString('base64');
    const env = encryptSecret('older-secret', PREV_KEY);
    expect(decryptSecretWithRotation(env, KEY, [other, PREV_KEY])).toBe('older-secret');
    expect(() => decryptSecretWithRotation(env, KEY, [other])).toThrow();
  });

  it('throws when neither primary nor previous can decrypt', () => {
    const other = randomBytes(32).toString('base64');
    const env = encryptSecret('x', other);
    expect(() => decryptSecretWithRotation(env, KEY, PREV_KEY)).toThrow();
  });

  it('does not try previous when previous is unset', () => {
    const env = encryptSecret('x', PREV_KEY);
    expect(() => decryptSecretWithRotation(env, KEY, null)).toThrow();
    expect(() => decryptSecretWithRotation(env, KEY, undefined)).toThrow();
  });
});
