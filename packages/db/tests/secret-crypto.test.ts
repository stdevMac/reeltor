import { describe, it, expect } from 'vitest';
import { encryptSecret, decryptSecret } from '../src/secret-crypto';

const key = Buffer.alloc(32, 7).toString('base64'); // deterministic 32-byte key

describe('secret-crypto', () => {
  it('round-trips a secret', () => {
    const env = encryptSecret('sig-secret-123', key);
    expect(env).not.toContain('sig-secret-123'); // ciphertext, not plaintext
    expect(decryptSecret(env, key)).toBe('sig-secret-123');
  });

  it('throws on a tampered envelope', () => {
    const env = JSON.parse(encryptSecret('x', key));
    env.ct = Buffer.from('garbage').toString('base64');
    expect(() => decryptSecret(JSON.stringify(env), key)).toThrow();
  });

  it('throws on a tampered auth tag', () => {
    const env = JSON.parse(encryptSecret('x', key));
    env.tag = Buffer.from('badtag').toString('base64');
    expect(() => decryptSecret(JSON.stringify(env), key)).toThrow();
  });

  it('rejects a wrong-length key', () => {
    expect(() => encryptSecret('x', Buffer.alloc(16).toString('base64'))).toThrow(/32 bytes/);
  });
});
