import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALG = 'aes-256-gcm';
const IV_LEN = 12;
const KEY_LEN = 32;

function keyBytes(keyB64: string): Buffer {
  const bytes = Buffer.from(keyB64, 'base64');
  if (bytes.length !== KEY_LEN) {
    throw new Error(`encryption key must be ${KEY_LEN} bytes, got ${bytes.length}`);
  }
  return bytes;
}

/** Encrypt a short secret → JSON envelope string for a `text` column. */
export function encryptSecret(plaintext: string, keyB64: string): string {
  const key = keyBytes(keyB64);
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv(ALG, key, iv);
  const ct = Buffer.concat([cipher.update(Buffer.from(plaintext, 'utf8')), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: 1,
    alg: ALG,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: ct.toString('base64'),
  });
}

const TAG_LEN = 16;

/** Decrypt a JSON envelope string back to the secret. Throws on tamper. */
export function decryptSecret(envelopeJson: string, keyB64: string): string {
  const key = keyBytes(keyB64);
  const env = JSON.parse(envelopeJson) as {
    v?: unknown;
    alg?: unknown;
    iv?: unknown;
    tag?: unknown;
    ct?: unknown;
  };
  // Validate the envelope shape BEFORE handing anything to node:crypto. A
  // malformed/legacy envelope (non-string field, wrong-length IV/tag) would
  // otherwise surface as an opaque raw crypto error (e.g. ERR_CRYPTO_INVALID_IV)
  // instead of a controlled, typed failure. (L38)
  if (env.v !== undefined && env.v !== 1) {
    throw new Error(`secret-crypto: unsupported version: ${String(env.v)}`);
  }
  if (env.alg !== ALG) throw new Error(`secret-crypto: unsupported alg: ${String(env.alg)}`);
  if (
    typeof env.iv !== 'string' ||
    typeof env.tag !== 'string' ||
    typeof env.ct !== 'string'
  ) {
    throw new Error('secret-crypto: malformed envelope (iv/tag/ct must be strings)');
  }
  const iv = Buffer.from(env.iv, 'base64');
  const tag = Buffer.from(env.tag, 'base64');
  if (iv.length !== IV_LEN) {
    throw new Error(`secret-crypto: malformed envelope (iv must be ${IV_LEN} bytes, got ${iv.length})`);
  }
  if (tag.length !== TAG_LEN) {
    throw new Error(`secret-crypto: malformed envelope (tag must be ${TAG_LEN} bytes, got ${tag.length})`);
  }
  const decipher = createDecipheriv(ALG, key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(Buffer.from(env.ct, 'base64')), decipher.final()]);
  return plain.toString('utf8');
}


/** Try the primary key, then the previous key or keys in order. */
export function decryptSecretWithRotation(
  envelopeJson: string,
  primaryKeyB64: string,
  previousKeyB64?: string | readonly string[] | null,
): string {
  try {
    return decryptSecret(envelopeJson, primaryKeyB64);
  } catch (primaryErr) {
    const previousKeys =
      typeof previousKeyB64 === 'string' ? [previousKeyB64] : (previousKeyB64 ?? []);
    for (const key of previousKeys) {
      if (!key) continue;
      try {
        return decryptSecret(envelopeJson, key);
      } catch {
        // Not this key; the error of the current key is the useful one.
      }
    }
    throw primaryErr;
  }
}
