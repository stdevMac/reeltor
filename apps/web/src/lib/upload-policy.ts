/**
 * Server-side upload / photo-attachment policy.
 *
 * Client-declared size/MIME on the presign request is an early UX reject only.
 * Before a browser-uploaded object is attached to a listing we HeadObject the
 * real key and re-check ownership, size, MIME, extension, listing cap, and
 * duplicate key/checksum — never trusting the client metadata alone.
 */

export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
/** Per-listing photo object size cap (stricter than generic upload). */
export const MAX_LISTING_PHOTO_BYTES = 20 * 1024 * 1024;
/** Hard cap on photos attached to a single listing. */
export const MAX_LISTING_PHOTOS = 30;

export const ALLOWED_PHOTO_CONTENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export type AllowedPhotoContentType =
  (typeof ALLOWED_PHOTO_CONTENT_TYPES)[number];

const EXT_BY_MIME: Record<AllowedPhotoContentType, readonly string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
};

const MIME_BY_EXT: Record<string, AllowedPhotoContentType> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

export function normalizeContentType(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw.split(';')[0]?.trim().toLowerCase() ?? '';
}

export function isAllowedPhotoContentType(
  contentType: string | null | undefined,
): contentType is AllowedPhotoContentType {
  const ct = normalizeContentType(contentType);
  return (ALLOWED_PHOTO_CONTENT_TYPES as readonly string[]).includes(ct);
}

/** Last path segment extension (lowercased, no dot), or empty. */
export function extensionOfKey(key: string): string {
  const base = key.split('/').pop() ?? key;
  const dot = base.lastIndexOf('.');
  if (dot < 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

/**
 * Content type to upload a picked photo as, or null when we cannot use it. HEIC
 * is out: the image library we ship cannot decode it. Some systems report no
 * type at all, so fall back to the file name.
 */
export function photoFileContentType(file: {
  name: string;
  type: string;
}): AllowedPhotoContentType | null {
  const ct = normalizeContentType(file.type);
  if (!ct) return MIME_BY_EXT[extensionOfKey(file.name)] ?? null;
  return isAllowedPhotoContentType(ct) ? ct : null;
}

/** Safari hands over a JPEG copy of a HEIC photo when `accept` lists no HEIC. */
export const PHOTO_ACCEPT = ALLOWED_PHOTO_CONTENT_TYPES.join(',');

/**
 * True when the declared/observed MIME is compatible with the key's extension.
 * Keys without a recognized photo extension fail closed for photo attach.
 */
export function mimeMatchesExtension(
  contentType: string | null | undefined,
  key: string,
): boolean {
  const ct = normalizeContentType(contentType);
  if (!isAllowedPhotoContentType(ct)) return false;
  const ext = extensionOfKey(key);
  if (!ext) return false;
  const allowed = EXT_BY_MIME[ct];
  return allowed.includes(ext);
}

/** Presign-time check: declared image MIME must match filename extension. */
export function declaredMimeMatchesFilename(
  contentType: string,
  filename: string,
): boolean {
  const ct = normalizeContentType(contentType);
  // Non-photo uploads (video/audio/heic) skip the photo extension table —
  // those types are still gated by the route allowlist.
  if (!(ALLOWED_PHOTO_CONTENT_TYPES as readonly string[]).includes(ct)) {
    return true;
  }
  return mimeMatchesExtension(ct, filename);
}

export interface ObjectMetadata {
  sizeBytes: number;
  contentType: string | null;
  checksum: string | null;
  lastModified: Date | null;
}

export type PhotoAttachRejectReason =
  | 'invalid_key'
  | 'upload_not_found'
  | 'file_too_large'
  | 'invalid_content_type'
  | 'mime_extension_mismatch'
  | 'photo_cap_exceeded'
  | 'duplicate_key'
  | 'duplicate_checksum';

export type PhotoAttachPolicyResult =
  | {
      ok: true;
      sizeBytes: number;
      contentType: AllowedPhotoContentType;
      checksum: string | null;
    }
  | {
      ok: false;
      error: PhotoAttachRejectReason;
      status: number;
      maxBytes?: number;
      gotBytes?: number;
      maxPhotos?: number;
    };

export interface PhotoAttachPolicyInput {
  /** Namespace ownership already validated externally when true. */
  ownsKey: boolean;
  /** null when HeadObject failed / object missing. */
  metadata: ObjectMetadata | null;
  r2Key: string;
  /** Current photo count on the listing (before this attach). */
  existingPhotoCount: number;
  /** Existing r2 keys on this listing (or globally for the key). */
  existingKeys: ReadonlySet<string> | readonly string[];
  /** Optional: known content checksums already attached to the listing. */
  existingChecksums?: ReadonlySet<string> | readonly string[];
  maxBytes?: number;
  maxPhotos?: number;
}

function asSet(v: ReadonlySet<string> | readonly string[] | undefined): Set<string> {
  if (!v) return new Set();
  return v instanceof Set ? v : new Set(v);
}

/**
 * Pure policy evaluation for attaching an already-uploaded R2 object to a
 * listing. Callers supply HeadObject metadata + current listing inventory.
 */
export function evaluatePhotoAttachment(
  input: PhotoAttachPolicyInput,
): PhotoAttachPolicyResult {
  const maxBytes = input.maxBytes ?? MAX_LISTING_PHOTO_BYTES;
  const maxPhotos = input.maxPhotos ?? MAX_LISTING_PHOTOS;

  if (!input.ownsKey) {
    return { ok: false, error: 'invalid_key', status: 400 };
  }
  if (!input.metadata) {
    return { ok: false, error: 'upload_not_found', status: 400 };
  }

  const { sizeBytes, contentType, checksum } = input.metadata;

  if (sizeBytes > maxBytes) {
    return {
      ok: false,
      error: 'file_too_large',
      status: 413,
      maxBytes,
      gotBytes: sizeBytes,
    };
  }

  const ct = normalizeContentType(contentType);
  if (!isAllowedPhotoContentType(ct)) {
    return { ok: false, error: 'invalid_content_type', status: 400 };
  }

  if (!mimeMatchesExtension(ct, input.r2Key)) {
    return { ok: false, error: 'mime_extension_mismatch', status: 400 };
  }

  if (input.existingPhotoCount >= maxPhotos) {
    return {
      ok: false,
      error: 'photo_cap_exceeded',
      status: 400,
      maxPhotos,
    };
  }

  const keys = asSet(input.existingKeys);
  if (keys.has(input.r2Key)) {
    return { ok: false, error: 'duplicate_key', status: 409 };
  }

  if (checksum) {
    const checksums = asSet(input.existingChecksums);
    if (checksums.has(checksum)) {
      return { ok: false, error: 'duplicate_checksum', status: 409 };
    }
  }

  return {
    ok: true,
    sizeBytes,
    contentType: ct,
    checksum,
  };
}

/** Map a policy rejection to a JSON body for API responses. */
export function photoAttachErrorBody(
  result: Extract<PhotoAttachPolicyResult, { ok: false }>,
): Record<string, unknown> {
  const body: Record<string, unknown> = { error: result.error };
  if (result.maxBytes !== undefined) body.maxBytes = result.maxBytes;
  if (result.gotBytes !== undefined) body.gotBytes = result.gotBytes;
  if (result.maxPhotos !== undefined) body.maxPhotos = result.maxPhotos;
  return body;
}
