/**
 * Bounded remote image download for untrusted listing photo URLs.
 *
 * Hard limits (defaults):
 *   - 15s wall-clock abort
 *   - 20 MiB streamed body (declared Content-Length rejected before read)
 *   - at most 3 redirects, with SSRF revalidation on every hop
 *   - magic-byte verification (JPEG / PNG / WebP) before return
 *
 * Never call unbounded `arrayBuffer()` / `buffer()` on untrusted responses.
 */
import { isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';

export const DOWNLOAD_TIMEOUT_MS = 15_000;
export const DOWNLOAD_MAX_BYTES = 20 * 1024 * 1024; // 20 MiB
export const DOWNLOAD_MAX_REDIRECTS = 3;

export type DownloadImageErrorCode =
  | 'timeout'
  | 'too_large'
  | 'ssrf'
  | 'bad_magic'
  | 'http_error'
  | 'too_many_redirects'
  | 'empty_body'
  | 'content_mismatch'
  | 'invalid_url'
  | 'aborted';

export class DownloadImageError extends Error {
  readonly code: DownloadImageErrorCode;
  constructor(code: DownloadImageErrorCode, message: string) {
    super(message);
    this.name = 'DownloadImageError';
    this.code = code;
  }
}

export interface DownloadImageResult {
  buffer: Buffer;
  contentType: 'image/jpeg' | 'image/png' | 'image/webp';
  finalUrl: string;
  bytesRead: number;
}

export interface DownloadImageOpts {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /**
   * Override SSRF check (default: reject non-http(s) + private/loopback/link-local
   * resolved addresses). Tests inject this to allow a local fixture server.
   */
  assertSafeUrl?: (url: string) => void | Promise<void>;
  /** DNS resolve hook for non-literal hosts (default: dns.lookup all). */
  resolveHost?: (hostname: string) => Promise<string[]>;
  signal?: AbortSignal;
}

// ─── SSRF helpers ────────────────────────────────────────────────────────────

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n >>> 0;
}

function inRangeV4(ip: number, base: string, bits: number): boolean {
  const b = ipv4ToInt(base);
  if (b === null) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ip & mask) === (b & mask);
}

/** Expand an IPv6 literal (already validated by isIP) into 8 16-bit groups. */
function ipv6Groups(ip: string): number[] | null {
  let addr = ip.toLowerCase();
  const tail = addr.slice(addr.lastIndexOf(':') + 1);
  if (tail.includes('.')) {
    const v4 = ipv4ToInt(tail);
    if (v4 === null) return null;
    addr = `${addr.slice(0, -tail.length)}${(v4 >>> 16).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const [head = '', rest] = addr.split('::');
  const parse = (part: string) =>
    part ? part.split(':').map((group) => parseInt(group, 16)) : [];
  const left = parse(head);
  const right = parse(rest ?? '');
  const groups =
    rest === undefined
      ? left
      : [...left, ...new Array<number>(8 - left.length - right.length).fill(0), ...right];
  return groups.length === 8 && groups.every((g) => Number.isInteger(g)) ? groups : null;
}

export function isPrivateIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const n = ipv4ToInt(ip);
    if (n === null) return true;
    return (
      inRangeV4(n, '0.0.0.0', 8) ||
      inRangeV4(n, '10.0.0.0', 8) ||
      inRangeV4(n, '127.0.0.0', 8) ||
      inRangeV4(n, '169.254.0.0', 16) ||
      inRangeV4(n, '172.16.0.0', 12) ||
      inRangeV4(n, '192.168.0.0', 16) ||
      inRangeV4(n, '100.64.0.0', 10) ||
      inRangeV4(n, '192.0.0.0', 24) ||
      inRangeV4(n, '198.18.0.0', 15) ||
      inRangeV4(n, '224.0.0.0', 3) // multicast + reserved
    );
  }
  if (v === 6) {
    if (ip.includes('%')) return true; // zone-scoped → link-local
    const g = ipv6Groups(ip);
    if (!g) return true;
    const embeddedV4 = (hi: number, lo: number) =>
      isPrivateIp(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`);
    const leadingZeros = g.findIndex((group) => group !== 0);
    // ::, ::1 and the deprecated IPv4-compatible ::/96
    if (leadingZeros === -1 || leadingZeros >= 6) return true;
    // IPv4-mapped ::ffff:a.b.c.d (URL normalizes it to ::ffff:HHHH:HHHH)
    if (leadingZeros === 5 && g[5] === 0xffff) return embeddedV4(g[6]!, g[7]!);
    if (g[0] === 0x64 && g[1] === 0xff9b) return embeddedV4(g[6]!, g[7]!); // NAT64
    if (g[0] === 0x2002) return embeddedV4(g[1]!, g[2]!); // 6to4
    return (
      (g[0]! & 0xfe00) === 0xfc00 || // ULA
      (g[0]! & 0xff80) === 0xfe80 || // link-local + site-local
      (g[0]! & 0xff00) === 0xff00 // multicast
    );
  }
  return true; // unknown form → refuse
}

async function defaultResolveHost(hostname: string): Promise<string[]> {
  const records = await dnsLookup(hostname, { all: true });
  return records.map((r) => r.address);
}

export async function assertPublicHttpUrl(
  urlStr: string,
  resolveHost: (hostname: string) => Promise<string[]> = defaultResolveHost,
): Promise<void> {
  let u: URL;
  try {
    u = new URL(urlStr);
  } catch {
    throw new DownloadImageError('invalid_url', `invalid URL: ${urlStr}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new DownloadImageError(
      'ssrf',
      `blocked non-http(s) scheme: ${u.protocol}`,
    );
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host) {
    throw new DownloadImageError('ssrf', 'empty hostname');
  }
  if (isIP(host)) {
    if (isPrivateIp(host)) {
      throw new DownloadImageError('ssrf', `blocked private IP: ${host}`);
    }
    return;
  }
  let addrs: string[];
  try {
    addrs = await resolveHost(host);
  } catch (err) {
    throw new DownloadImageError(
      'ssrf',
      `DNS resolution failed for ${host}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
  if (addrs.length === 0) {
    throw new DownloadImageError('ssrf', `no addresses for ${host}`);
  }
  for (const addr of addrs) {
    if (isPrivateIp(addr)) {
      throw new DownloadImageError(
        'ssrf',
        `blocked private resolved address ${addr} for ${host}`,
      );
    }
  }
}

// ─── Magic bytes ─────────────────────────────────────────────────────────────

export type DetectedImageType = 'image/jpeg' | 'image/png' | 'image/webp';

export function detectImageMagic(
  buf: Buffer,
): DetectedImageType | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function headerContentType(res: Response): string {
  return (res.headers.get('content-type') ?? '')
    .split(';')[0]
    ?.trim()
    .toLowerCase() ?? '';
}

// ─── Stream body with hard byte cap ──────────────────────────────────────────

async function readBodyBounded(
  res: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Buffer> {
  // Prefer declared Content-Length for an early reject (no body read).
  const declared = res.headers.get('content-length');
  if (declared != null && declared !== '') {
    const n = Number(declared);
    if (Number.isFinite(n) && n > maxBytes) {
      // Cancel the body if present so the socket is released.
      try {
        await res.body?.cancel();
      } catch {
        /* ignore */
      }
      throw new DownloadImageError(
        'too_large',
        `Content-Length ${n} exceeds max ${maxBytes}`,
      );
    }
  }

  if (!res.body) {
    throw new DownloadImageError('empty_body', 'response has no body');
  }

  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      if (signal.aborted) {
        throw new DownloadImageError('aborted', 'download aborted');
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
        throw new DownloadImageError(
          'too_large',
          `streamed body exceeded max ${maxBytes} bytes`,
        );
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }

  if (total === 0) {
    throw new DownloadImageError('empty_body', 'empty image body');
  }
  return Buffer.concat(chunks, total);
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Download a remote image under strict resource bounds. Throws
 * {@link DownloadImageError} on policy violations; rethrows other network
 * errors from the underlying fetch.
 */
export async function downloadImage(
  urlStr: string,
  opts: DownloadImageOpts = {},
): Promise<DownloadImageResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DOWNLOAD_MAX_BYTES;
  const maxRedirects = opts.maxRedirects ?? DOWNLOAD_MAX_REDIRECTS;
  const resolveHost = opts.resolveHost ?? defaultResolveHost;
  const assertSafeUrl =
    opts.assertSafeUrl ??
    ((u: string) => assertPublicHttpUrl(u, resolveHost));

  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  if (opts.signal) {
    if (opts.signal.aborted) {
      throw new DownloadImageError('aborted', 'download aborted');
    }
    opts.signal.addEventListener('abort', onOuterAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let current = urlStr;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      await assertSafeUrl(current);

      let res: Response;
      try {
        res = await fetchImpl(current, {
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            Accept: 'image/jpeg,image/png,image/webp,image/*;q=0.8,*/*;q=0.1',
            'User-Agent': 'Mozilla/5.0 (compatible; RealtorBot/1.0)',
          },
        });
      } catch (err) {
        throw mapAbortOrRethrow(err, controller, timeoutMs);
      }

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        try {
          await res.body?.cancel();
        } catch {
          /* ignore */
        }
        if (!location) {
          throw new DownloadImageError(
            'http_error',
            `redirect ${res.status} without Location`,
          );
        }
        current = new URL(location, current).toString();
        continue;
      }

      if (!res.ok) {
        try {
          await res.body?.cancel();
        } catch {
          /* ignore */
        }
        throw new DownloadImageError(
          'http_error',
          `HTTP ${res.status} fetching ${current}`,
        );
      }

      let buffer: Buffer;
      try {
        buffer = await readBodyBounded(res, maxBytes, controller.signal);
      } catch (err) {
        throw mapAbortOrRethrow(err, controller, timeoutMs);
      }
      const magic = detectImageMagic(buffer);
      if (!magic) {
        throw new DownloadImageError(
          'bad_magic',
          'body is not a JPEG/PNG/WebP image',
        );
      }

      // If the server advertised a concrete image type, it must agree with
      // magic bytes (guards against content-type / body mismatch).
      const declaredType = headerContentType(res);
      // `image/jpg` is not registered but common on portal CDNs.
      const advertised = declaredType === 'image/jpg' ? 'image/jpeg' : declaredType;
      if (
        advertised.startsWith('image/') &&
        advertised !== 'image/*' &&
        advertised !== magic
      ) {
        throw new DownloadImageError(
          'content_mismatch',
          `Content-Type ${advertised} does not match magic ${magic}`,
        );
      }

      return {
        buffer,
        contentType: magic,
        finalUrl: current,
        bytesRead: buffer.length,
      };
    }

    throw new DownloadImageError(
      'too_many_redirects',
      `exceeded ${maxRedirects} redirects`,
    );
  } finally {
    clearTimeout(timer);
    if (opts.signal) {
      opts.signal.removeEventListener('abort', onOuterAbort);
    }
  }
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: string; message?: string };
  return (
    e.name === 'AbortError' ||
    e.name === 'TimeoutError' ||
    e.code === 'ABORT_ERR' ||
    (typeof e.message === 'string' && /aborted/i.test(e.message))
  );
}

function mapAbortOrRethrow(
  err: unknown,
  controller: AbortController,
  timeoutMs: number,
): never {
  if (controller.signal.aborted || isAbortError(err)) {
    throw new DownloadImageError(
      'timeout',
      `download timed out after ${timeoutMs}ms`,
    );
  }
  throw err;
}
