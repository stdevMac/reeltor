/**
 * Download inbound messaging media and store it in configured object storage.
 * Every error path returns null — never throws (fail-soft).
 */

import { randomUUID } from 'node:crypto';
import { putObject as defaultPutObject } from '@reeltor/storage-notify/r2';

/**
 * Hard cap on inbound (buyer-controlled) WhatsApp media we will download,
 * store, and (for audio) transcribe. Transcription is paid per audio length,
 * so an oversized blob is both a cost-amplification and a memory-spike vector.
 * Env-overridable; defaults to 16 MB.
 */
export const MAX_INBOUND_MEDIA_BYTES = (() => {
  const raw = process.env.WA_MAX_INBOUND_MEDIA_BYTES;
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 16 * 1024 * 1024;
})();

/** Fetch timeout for the buyer-blob download (matches transcribe's 20s). */
const MEDIA_FETCH_TIMEOUT_MS = 20_000;

export interface StoredMedia {
  kind: 'audio' | 'image' | 'document';
  r2Key: string;
  mimeType: string | null;
  sizeBytes: number;
  /** The bytes just downloaded. Not persisted; used for one in-process pass. */
  bytes: Buffer;
}

export interface DownloadMediaOptions {
  userId: string;
  kind: 'audio' | 'image' | 'document';
  url: string;
  mimeType: string | null;
  /** Optional Bearer token for authenticated provider media downloads (e.g. Meta Cloud). */
  bearerToken?: string;
  /** Parsed/declared size from the inbound webhook, if known (bytes). */
  sizeBytes?: number | null;
  /** Max bytes to accept; defaults to MAX_INBOUND_MEDIA_BYTES. */
  maxBytes?: number;
  fetchImpl?: typeof fetch;
  put?: (key: string, body: Buffer, contentType: string) => Promise<void>;
}

/** Derive a file extension from the mime type or fall back to the URL's extension. */
function extFromMime(mimeType: string | null, url: string): string {
  if (mimeType) {
    if (mimeType === 'audio/opus' || mimeType === 'audio/ogg') return 'ogg';
    if (mimeType === 'audio/mpeg') return 'mp3';
    if (mimeType === 'image/jpeg') return 'jpg';
    if (mimeType === 'image/png') return 'png';
    if (mimeType === 'image/webp') return 'webp';
    if (mimeType === 'application/pdf') return 'pdf';
  }
  // Fall back to URL extension
  try {
    const pathname = new URL(url).pathname;
    const dot = pathname.lastIndexOf('.');
    if (dot !== -1 && dot < pathname.length - 1) {
      return pathname.slice(dot + 1).toLowerCase();
    }
  } catch {
    // malformed URL — fall through
  }
  return 'bin';
}

export async function downloadAndStoreMedia(
  opts: DownloadMediaOptions,
): Promise<StoredMedia | null> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const put = opts.put ?? defaultPutObject;
  const maxBytes = opts.maxBytes ?? MAX_INBOUND_MEDIA_BYTES;
  try {
    // (1) Skip the download entirely if the declared size already exceeds the cap.
    if (
      typeof opts.sizeBytes === 'number' &&
      Number.isFinite(opts.sizeBytes) &&
      opts.sizeBytes > maxBytes
    ) {
      return null;
    }
    const res = await fetchImpl(opts.url, {
      headers: opts.bearerToken ? { Authorization: `Bearer ${opts.bearerToken}` } : {},
      signal: AbortSignal.timeout(MEDIA_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    // (2) Bail before buffering if the server advertises an over-cap body.
    const contentLength = Number(res.headers?.get?.('content-length'));
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      return null;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) return null;
    // (3) Final guard on the actual bytes received (chunked/no-header case).
    if (buf.length > maxBytes) return null;

    const ext = extFromMime(opts.mimeType, opts.url);
    const key = `wa-media/${opts.userId}/${randomUUID()}.${ext}`;
    const contentType = opts.mimeType ?? 'application/octet-stream';
    await put(key, buf, contentType);

    return {
      kind: opts.kind,
      r2Key: key,
      mimeType: opts.mimeType,
      sizeBytes: buf.length,
      bytes: buf,
    };
  } catch {
    return null;
  }
}
