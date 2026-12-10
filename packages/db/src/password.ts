import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';

export const DEFAULT_SCRYPT_N = 16384; // 2^14
export const DEFAULT_SCRYPT_R = 8;
export const DEFAULT_SCRYPT_P = 1;
export const SCRYPT_KEYLEN = 64;
export const SCRYPT_SALT_BYTES = 16;

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 1024;
export const PASSWORD_MIN_DISTINCT_CHARS = 5;

const MIN_SCRYPT_N = 1024;
const MAX_SCRYPT_N = 1 << 20; // 1,048,576
const MAX_SCRYPT_R = 64;
const MAX_SCRYPT_P = 16;

export type PasswordPolicyErrorCode =
  | 'too_short'
  | 'too_long'
  | 'too_few_distinct_chars'
  | 'common_or_placeholder';

export type PasswordPolicyResult =
  | { ok: true }
  | { ok: false; code: PasswordPolicyErrorCode; message: string };

export class PasswordPolicyError extends Error {
  readonly code: PasswordPolicyErrorCode;

  constructor(code: PasswordPolicyErrorCode, message: string) {
    super(message);
    this.name = 'PasswordPolicyError';
    this.code = code;
  }
}

const COMMON_PASSWORDS = new Set([
  'password',
  'password123',
  'password1234',
  'password12345',
  'password123456',
  'password!234',
  'changeme',
  'changeme123',
  'changeme1234',
  'changemeplease',
  'changemenow1',
  'admin123',
  'admin1234',
  'admin123456',
  'admin1234567',
  'admin12345678',
  'administrator',
  'administrator1',
  '123456789012',
  '1234567890123',
  '012345678901',
  '987654321098',
  'qwertyuiop12',
  'qwerty123456',
  'letmein12345',
  'welcome12345',
  'defaultpassword',
  'reeltoradmin',
  'realtoradmin',
  'placeholder',
  'placeholder1',
  'placeholder12',
  'replace_me_now',
  'replace-me-now',
  'secretpassword',
  'supersecret1',
  'supersecret12',
  'testpassword',
  'examplepassword',
  'yourpassword',
  'mysecretpassword',
  'abcdefghijkl',
  'aaaaaaaaaaaa',
]);

const BANNED_BASE_WORDS = new Set([
  'password',
  'changeme',
  'admin',
  'administrator',
  'placeholder',
  'replaceme',
  'default',
  'defaultpassword',
  'secret',
  'testpassword',
  'reeltor',
  'realtor',
]);

const BANNED_PREFIXES = ['changeme', 'placeholder', 'replace_me', 'replace-me'];

function isSimpleSequentialRun(input: string): boolean {
  const lower = input.toLowerCase();
  if (lower.length < PASSWORD_MIN_LENGTH) return false;
  let ascending = true;
  let descending = true;
  for (let i = 1; i < lower.length; i++) {
    const diff = lower.charCodeAt(i) - lower.charCodeAt(i - 1);
    if (diff !== 1) ascending = false;
    if (diff !== -1) descending = false;
  }
  return ascending || descending;
}

/**
 * Validate password against the Payverge-aligned self-hosted policy:
 *  - >= 12 characters (and <= 1024)
 *  - >= 5 distinct characters
 *  - Rejects common defaults, placeholders, and trivial digit/symbol variants
 */
export function validatePasswordPolicy(password: string): PasswordPolicyResult {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH) {
    return {
      ok: false,
      code: 'too_short',
      message: `Password must be at least ${PASSWORD_MIN_LENGTH} characters long.`,
    };
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return {
      ok: false,
      code: 'too_long',
      message: `Password must be at most ${PASSWORD_MAX_LENGTH} characters long.`,
    };
  }
  const distinctChars = new Set(Array.from(password)).size;
  if (distinctChars < PASSWORD_MIN_DISTINCT_CHARS) {
    return {
      ok: false,
      code: 'too_few_distinct_chars',
      message: `Password must contain at least ${PASSWORD_MIN_DISTINCT_CHARS} distinct characters.`,
    };
  }

  const normalized = password.trim().toLowerCase();
  const lettersOnly = normalized.replace(/[^a-z]/g, '');

  if (
    COMMON_PASSWORDS.has(normalized) ||
    BANNED_BASE_WORDS.has(lettersOnly) ||
    BANNED_PREFIXES.some((prefix) => normalized.startsWith(prefix)) ||
    isSimpleSequentialRun(normalized)
  ) {
    return {
      ok: false,
      code: 'common_or_placeholder',
      message: 'Password is too common or looks like a placeholder value.',
    };
  }

  return { ok: true };
}

export function assertValidPassword(password: string): void {
  const result = validatePasswordPolicy(password);
  if (!result.ok) {
    throw new PasswordPolicyError(result.code, result.message);
  }
}

function scryptDerive(
  password: string,
  salt: Buffer,
  keylen: number,
  N: number,
  r: number,
  p: number,
): Promise<Buffer> {
  const maxmem = Math.max(64 * 1024 * 1024, 256 * N * r);
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, { N, r, p, maxmem }, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

export interface HashPasswordOptions {
  N?: number;
  r?: number;
  p?: number;
  /** When true, enforces validatePasswordPolicy before hashing. */
  enforcePolicy?: boolean;
}

/**
 * Hash a password using Node built-in crypto.scrypt (zero native deps, Alpine-safe).
 * Output format: `scrypt$N$r$p$<saltHex>$<hashHex>`
 */
export async function hashPassword(
  password: string,
  opts: HashPasswordOptions = {},
): Promise<string> {
  if (opts.enforcePolicy) {
    assertValidPassword(password);
  }
  const N = opts.N ?? DEFAULT_SCRYPT_N;
  const r = opts.r ?? DEFAULT_SCRYPT_R;
  const p = opts.p ?? DEFAULT_SCRYPT_P;

  if (!isPowerOfTwo(N) || N < MIN_SCRYPT_N || N > MAX_SCRYPT_N) {
    throw new Error(`Invalid scrypt cost parameter N: ${N}`);
  }
  if (!Number.isInteger(r) || r < 1 || r > MAX_SCRYPT_R) {
    throw new Error(`Invalid scrypt block size r: ${r}`);
  }
  if (!Number.isInteger(p) || p < 1 || p > MAX_SCRYPT_P) {
    throw new Error(`Invalid scrypt parallelization p: ${p}`);
  }

  const salt = randomBytes(SCRYPT_SALT_BYTES);
  const derived = await scryptDerive(password, salt, SCRYPT_KEYLEN, N, r, p);
  return `scrypt$${N}$${r}$${p}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

const HEX_RE = /^[0-9a-f]+$/i;

/**
 * Verify a plaintext password against a stored `scrypt$N$r$p$<saltHex>$<hashHex>` hash
 * using constant-time comparison (`crypto.timingSafeEqual`).
 */
export async function verifyPassword(
  password: string,
  storedHash: string,
): Promise<boolean> {
  if (typeof password !== 'string' || typeof storedHash !== 'string') {
    return false;
  }
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }

  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const saltHex = parts[4] ?? '';
  const hashHex = parts[5] ?? '';

  if (
    !isPowerOfTwo(N) ||
    N < MIN_SCRYPT_N ||
    N > MAX_SCRYPT_N ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > MAX_SCRYPT_R ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > MAX_SCRYPT_P
  ) {
    return false;
  }

  if (
    saltHex.length < 16 ||
    saltHex.length % 2 !== 0 ||
    hashHex.length < 32 ||
    hashHex.length % 2 !== 0 ||
    !HEX_RE.test(saltHex) ||
    !HEX_RE.test(hashHex)
  ) {
    return false;
  }

  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  const derived = await scryptDerive(password, salt, expected.length, N, r, p);
  if (derived.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(derived, expected);
}

const DUMMY_SALT = Buffer.from('00112233445566778899aabbccddeeff', 'hex');

/**
 * Perform a dummy scrypt derivation when a login email does not exist so
 * response timing does not leak account existence.
 */
export async function verifyPasswordDummy(password: string): Promise<void> {
  await scryptDerive(
    typeof password === 'string' ? password : '',
    DUMMY_SALT,
    SCRYPT_KEYLEN,
    DEFAULT_SCRYPT_N,
    DEFAULT_SCRYPT_R,
    DEFAULT_SCRYPT_P,
  );
}
