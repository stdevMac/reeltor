/**
 * Tenant-isolation guard for client-supplied R2 object keys.
 *
 * R2 upload keys minted by the presigner (POST /api/upload-url) are always
 * shaped `uploads/<userId>/<uuid>-<safeFilename>` where safeFilename is
 * `[A-Za-z0-9._-]`-sanitized — a SINGLE path segment with no slashes
 * (see upload-url/route.ts). Several routes accept such a key from the client
 * and attach/serve it (listing photos, brand logo, WhatsApp media). Without a
 * namespace check an authenticated tenant could submit ANOTHER tenant's key
 * and exfiltrate their private object across public surfaces (IDOR — H2/H4/H10).
 *
 * This module centralizes the exact guard that was previously inlined (and
 * subtly inconsistent) in /api/whatsapp/send and /api/me so every key-accepting
 * route enforces the same shape:
 *   - prefix MUST be `uploads/<userId>/`
 *   - NO `..` traversal anywhere in the key
 *   - exactly ONE trailing segment matching the minted charset (no nested dirs)
 */

export class InvalidKeyError extends Error {
  constructor(message = 'invalid_key') {
    super(message);
    this.name = 'InvalidKeyError';
  }
}

/**
 * Returns true iff `key` is a well-formed R2 upload key in `userId`'s namespace.
 * Mirrors the exact shape minted by the presigner so a hand-crafted request
 * can't reference a foreign object or traverse out of the namespace.
 */
export function isOwnUploadKey(userId: string, key: string): boolean {
  if (!userId || !key) return false;
  // A `..` segment must never appear — a prefix match alone would let
  // `uploads/<id>/../../videos/x.mp4` slip past the ownership gate.
  if (key.includes('..')) return false;
  if (!key.startsWith(`uploads/${userId}/`)) return false;
  // Exactly one trailing segment (no slashes after the namespace) matching the
  // sanitized charset the presigner emits. Anchored so the WHOLE key is checked.
  return new RegExp(`^uploads/${escapeRegExp(userId)}/[A-Za-z0-9._-]+$`).test(key);
}

/**
 * Throws {@link InvalidKeyError} unless `key` is in `userId`'s upload namespace.
 * Callers map the throw to a 400 `invalid_key` response.
 */
export function assertOwnUploadKey(userId: string, key: string): void {
  if (!isOwnUploadKey(userId, key)) {
    throw new InvalidKeyError();
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
