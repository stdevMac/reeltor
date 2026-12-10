import { describe, expect, it } from 'vitest';
import {
  assertValidPassword,
  DEFAULT_SCRYPT_N,
  DEFAULT_SCRYPT_P,
  DEFAULT_SCRYPT_R,
  hashPassword,
  PasswordPolicyError,
  validatePasswordPolicy,
  verifyPassword,
  verifyPasswordDummy,
} from './password';

describe('validatePasswordPolicy', () => {
  it('accepts strong passphrases >= 12 chars with >= 5 distinct chars', () => {
    expect(validatePasswordPolicy('correct-horse-battery-staple')).toEqual({ ok: true });
    expect(validatePasswordPolicy('K9!mP2$vL8@qR4')).toEqual({ ok: true });
    expect(() => assertValidPassword('Sunset-Palermo-2026!')).not.toThrow();
  });

  it('rejects passwords shorter than 12 characters', () => {
    const res = validatePasswordPolicy('Short123!@#');
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('too_short');
  });

  it('rejects passwords with fewer than 5 distinct characters', () => {
    const res = validatePasswordPolicy('abababababab');
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('too_few_distinct_chars');
  });

  it.each([
    'password1234',
    'Password123456!',
    'changeme1234',
    'changeme-please-now',
    'admin1234567',
    '123456789012',
    'abcdefghijkl',
    'placeholder-secret',
    'defaultpassword',
  ])('rejects common/placeholder password "%s"', (weak) => {
    const res = validatePasswordPolicy(weak);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('common_or_placeholder');
    expect(() => assertValidPassword(weak)).toThrow(PasswordPolicyError);
  });
});

describe('scrypt hashPassword & verifyPassword', () => {
  it('produces scrypt$N$r$p$saltHex$hashHex format with random 16-byte salt', async () => {
    const h1 = await hashPassword('Sunset-Palermo-2026!');
    const h2 = await hashPassword('Sunset-Palermo-2026!');

    expect(h1).not.toBe(h2);
    const parts = h1.split('$');
    expect(parts).toHaveLength(6);
    expect(parts[0]).toBe('scrypt');
    expect(Number(parts[1])).toBe(DEFAULT_SCRYPT_N);
    expect(Number(parts[2])).toBe(DEFAULT_SCRYPT_R);
    expect(Number(parts[3])).toBe(DEFAULT_SCRYPT_P);
    expect(parts[4]).toMatch(/^[0-9a-f]{32}$/); // 16 bytes = 32 hex chars
    expect(parts[5]).toMatch(/^[0-9a-f]{128}$/); // 64 bytes = 128 hex chars
  });

  it('verifies matching password and rejects wrong password', async () => {
    const hash = await hashPassword('Sunset-Palermo-2026!');
    await expect(verifyPassword('Sunset-Palermo-2026!', hash)).resolves.toBe(true);
    await expect(verifyPassword('Sunset-Palermo-2026?', hash)).resolves.toBe(false);
    await expect(verifyPassword('', hash)).resolves.toBe(false);
  });

  it('rejects malformed or tampered hashes safely without throwing', async () => {
    await expect(verifyPassword('Sunset-Palermo-2026!', 'not-a-hash')).resolves.toBe(false);
    await expect(verifyPassword('Sunset-Palermo-2026!', 'bcrypt$10$abc')).resolves.toBe(false);
    await expect(verifyPassword('Sunset-Palermo-2026!', 'scrypt$15$8$1$aabbccdd$11223344')).resolves.toBe(false);
    await expect(verifyPassword('Sunset-Palermo-2026!', 'scrypt$16384$8$1$zzzz$1122')).resolves.toBe(false);
  });

  it('enforces policy when enforcePolicy option is enabled', async () => {
    await expect(hashPassword('password1234', { enforcePolicy: true })).rejects.toThrow(
      PasswordPolicyError,
    );
  });

  it('verifyPasswordDummy completes without throwing', async () => {
    await expect(verifyPasswordDummy('anything-at-all')).resolves.toBeUndefined();
  });
});
