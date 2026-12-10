import { NextResponse } from 'next/server';
import { Readable } from 'node:stream';
import {
  getObjectStream,
  guessContentTypeFromKey,
  headObject,
  isPrivateMediaKey,
  isSafeR2Key,
  verifyPrivateMediaSignature,
} from '@reeltor/storage-notify/storage';

export const runtime = 'nodejs';

/**
 * Only serve known non-executable media MIME types inline. Anything else
 * (e.g. text/html, image/svg+xml, application/javascript) is forced to
 * `application/octet-stream` with `Content-Disposition: attachment` so
 * user uploads can never execute script on the app origin.
 */
const SAFE_INLINE_MIMES = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/heic',
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'audio/mpeg',
  'audio/ogg',
  'audio/opus',
  'audio/mp4',
  'audio/aac',
  'audio/webm',
  'audio/wav',
]);

function normalizeAndValidateSegments(rawSegments: string[]): string | null {
  if (!Array.isArray(rawSegments) || rawSegments.length === 0) return null;
  const decoded: string[] = [];
  for (const seg of rawSegments) {
    let part: string;
    try {
      part = decodeURIComponent(seg);
    } catch {
      return null;
    }
    if (
      !part ||
      part === '.' ||
      part === '..' ||
      part.includes('/') ||
      part.includes('\\') ||
      part.includes('\0')
    ) {
      return null;
    }
    decoded.push(part);
  }
  const key = decoded.join('/');
  if (!isSafeR2Key(key)) return null;
  return key;
}

export interface ParsedByteRange {
  start: number;
  end: number;
}

/**
 * Parse a single HTTP `Range: bytes=...` header against `totalSize`.
 * Returns:
 *   - `'none'` when no Range header was supplied
 *   - `'invalid'` when malformed or unsatisfiable (caller responds 416)
 *   - `{ start, end }` (inclusive) when valid
 */
export function parseByteRangeHeader(
  header: string | null,
  totalSize: number,
): 'none' | 'invalid' | ParsedByteRange {
  if (!header) return 'none';
  const trimmed = header.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) return 'invalid';
  const spec = trimmed.slice(6).trim();
  // Reject multi-range specs (browsers only request single byte ranges for video scrubbing).
  if (!spec || spec.includes(',')) return 'invalid';
  if (totalSize <= 0) return 'invalid';

  const dash = spec.indexOf('-');
  if (dash < 0) return 'invalid';
  const startStr = spec.slice(0, dash).trim();
  const endStr = spec.slice(dash + 1).trim();

  if (startStr === '' && endStr === '') return 'invalid';

  if (startStr === '') {
    // Suffix range: bytes=-<length>
    if (!/^\d+$/.test(endStr)) return 'invalid';
    const suffix = Number(endStr);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid';
    const start = Math.max(0, totalSize - suffix);
    return { start, end: totalSize - 1 };
  }

  if (!/^\d+$/.test(startStr)) return 'invalid';
  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) {
    return 'invalid';
  }

  if (endStr === '') {
    return { start, end: totalSize - 1 };
  }

  if (!/^\d+$/.test(endStr)) return 'invalid';
  const rawEnd = Number(endStr);
  if (!Number.isSafeInteger(rawEnd) || rawEnd < start) {
    return 'invalid';
  }
  const end = Math.min(rawEnd, totalSize - 1);
  return { start, end };
}

function computeEtag(
  checksum: string | null,
  sizeBytes: number,
  lastModified: Date | null,
): string {
  if (checksum) return `"${checksum.replaceAll('"', '')}"`;
  const mtimeHex = lastModified ? Math.floor(lastModified.getTime()).toString(16) : '0';
  return `W/"${sizeBytes.toString(16)}-${mtimeHex}"`;
}

function buildMediaHeaders(opts: {
  contentType: string | null;
  contentLength: number;
  etag: string;
  isPrivate: boolean;
  lastModified: Date | null;
  contentRange?: string;
}): Headers {
  const headers = new Headers();
  const normalizedMime = opts.contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (normalizedMime && SAFE_INLINE_MIMES.has(normalizedMime)) {
    headers.set('Content-Type', normalizedMime);
  } else {
    headers.set('Content-Type', 'application/octet-stream');
    headers.set('Content-Disposition', 'attachment');
  }
  headers.set('Content-Length', String(opts.contentLength));
  headers.set('Accept-Ranges', 'bytes');
  headers.set('ETag', opts.etag);
  headers.set(
    'Cache-Control',
    opts.isPrivate
      ? 'private, no-store'
      : 'public, max-age=31536000, immutable',
  );
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
  if (opts.lastModified) {
    headers.set('Last-Modified', opts.lastModified.toUTCString());
  }
  if (opts.contentRange) {
    headers.set('Content-Range', opts.contentRange);
  }
  return headers;
}

function ifNoneMatchMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === '*') return true;
  const bare = etag.replace(/^W\//, '');
  return header
    .split(',')
    .map((t) => t.trim().replace(/^W\//, ''))
    .includes(bare);
}

interface RouteContext {
  params: Promise<{ key: string[] }>;
}

async function resolveValidatedKey(
  req: Request,
  ctx: RouteContext,
): Promise<
  | { ok: true; key: string; isPrivate: boolean }
  | { ok: false; response: NextResponse }
> {
  const { key: segments } = await ctx.params;
  const key = normalizeAndValidateSegments(segments);
  if (!key) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'invalid_key' }, { status: 400 }),
    };
  }
  // Never expose internal metadata sidecars (case-insensitive for case-insensitive FS).
  if (key.toLowerCase().endsWith('.meta.json')) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'not_found' }, { status: 404 }),
    };
  }

  const isPrivate = isPrivateMediaKey(key);
  if (isPrivate) {
    const url = new URL(req.url);
    const exp = url.searchParams.get('exp');
    const sig = url.searchParams.get('sig');
    if (!verifyPrivateMediaSignature(key, exp, sig)) {
      return {
        ok: false,
        response: NextResponse.json({ error: 'forbidden' }, { status: 403 }),
      };
    }
  }
  return { ok: true, key, isPrivate };
}

export async function HEAD(req: Request, ctx: RouteContext) {
  const validated = await resolveValidatedKey(req, ctx);
  if (!validated.ok) return validated.response;

  const meta = await headObject(validated.key);
  if (!meta) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  const etag = computeEtag(meta.checksum, meta.sizeBytes, meta.lastModified);
  const headers = buildMediaHeaders({
    contentType: meta.contentType ?? guessContentTypeFromKey(validated.key),
    contentLength: meta.sizeBytes,
    etag,
    isPrivate: validated.isPrivate,
    lastModified: meta.lastModified,
  });

  if (ifNoneMatchMatches(req.headers.get('if-none-match'), etag)) {
    return new NextResponse(null, { status: 304, headers });
  }

  return new NextResponse(null, { status: 200, headers });
}

export async function GET(req: Request, ctx: RouteContext) {
  const validated = await resolveValidatedKey(req, ctx);
  if (!validated.ok) return validated.response;

  const rangeHeader = req.headers.get('range');

  if (rangeHeader) {
    const meta = await headObject(validated.key);
    if (!meta) {
      return NextResponse.json({ error: 'not_found' }, { status: 404 });
    }
    const parsedRange = parseByteRangeHeader(rangeHeader, meta.sizeBytes);
    if (parsedRange === 'invalid') {
      return new NextResponse(null, {
        status: 416,
        headers: {
          'Content-Range': `bytes */${meta.sizeBytes}`,
          'Accept-Ranges': 'bytes',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    if (parsedRange !== 'none') {
      const result = await getObjectStream(validated.key, parsedRange);
      if (!result) {
        return NextResponse.json({ error: 'not_found' }, { status: 404 });
      }
      const etag = computeEtag(
        result.checksum ?? meta.checksum,
        meta.sizeBytes,
        result.lastModified ?? meta.lastModified,
      );
      const headers = buildMediaHeaders({
        contentType:
          result.contentType ??
          meta.contentType ??
          guessContentTypeFromKey(validated.key),
        contentLength: parsedRange.end - parsedRange.start + 1,
        etag,
        isPrivate: validated.isPrivate,
        lastModified: result.lastModified ?? meta.lastModified,
        contentRange: `bytes ${parsedRange.start}-${parsedRange.end}/${meta.sizeBytes}`,
      });
      const webStream = Readable.toWeb(result.stream) as ReadableStream<Uint8Array>;
      return new NextResponse(webStream, { status: 206, headers });
    }
  }

  const result = await getObjectStream(validated.key);
  if (!result) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  const etag = computeEtag(
    result.checksum,
    result.sizeBytes,
    result.lastModified,
  );
  const headers = buildMediaHeaders({
    contentType: result.contentType ?? guessContentTypeFromKey(validated.key),
    contentLength: result.sizeBytes,
    etag,
    isPrivate: validated.isPrivate,
    lastModified: result.lastModified,
  });

  if (ifNoneMatchMatches(req.headers.get('if-none-match'), etag)) {
    result.stream.destroy();
    return new NextResponse(null, { status: 304, headers });
  }

  const webStream = Readable.toWeb(result.stream) as ReadableStream<Uint8Array>;
  return new NextResponse(webStream, { status: 200, headers });
}
