import { createHash, createHmac } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { access, constants as fsConstants, mkdir } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getSettings, isMaskedPlaceholder, isSettingsLocked } from '@reeltor/db';
import { getStorageDir } from '@reeltor/storage-notify/storage';
import { adminGuard } from '@/lib/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PROBE_TIMEOUT_MS = 8_000;
export const MAX_SMTP_BANNER_BYTES = 4096;
const MAX_PROBE_RESPONSE_BYTES = 1024 * 1024; // 1 MiB cap on probe HTTP bodies

const SUPPORTED_GROUPS = new Set([
  'llm',
  'storage',
  'email',
  'telegram',
  'whatsapp',
  'video',
  'tts',
  'google_calendar',
  'google_oauth',
  'geocoding',
]);

const testBodySchema = z
  .object({
    overrides: z.record(z.string(), z.string()).optional(),
  })
  .optional();

const BLOCKED_METADATA_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
  'instance-data.ec2.internal',
]);

export class IntegrationSsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IntegrationSsrfError';
  }
}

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

function isBlockedIpv4Int(n: number): boolean {
  const a = (n >>> 24) & 0xff;
  const b = (n >>> 16) & 0xff;
  // 0.0.0.0/8 (unspecified / "this host")
  if (a === 0) return true;
  // 169.254.0.0/16 (link-local + AWS/GCP/Azure IMDS 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  if (a >= 224) return true;
  return false;
}

function isBlockedIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  return n === null ? true : isBlockedIpv4Int(n);
}

/**
 * Canonically parse any valid IPv6 literal (compressed, expanded, leading-zero,
 * or dotted-IPv4 tail) into 8 × 16-bit unsigned groups (128 bits).
 */
function parseIpv6Groups(raw: string): number[] | null {
  if (!raw || raw.includes('%')) return null;
  let addr = raw.toLowerCase();

  const lastColon = addr.lastIndexOf(':');
  if (lastColon !== -1 && addr.slice(lastColon + 1).includes('.')) {
    const v4 = ipv4ToInt(addr.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    addr = `${addr.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = addr.split('::');
  if (halves.length > 2) return null;

  const parsePart = (part: string): number[] | null => {
    if (part === '') return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (const tok of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
      out.push(parseInt(tok, 16));
    }
    return out;
  };

  if (halves.length === 1) {
    const groups = parsePart(halves[0]!);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parsePart(halves[0]!);
  const right = parsePart(halves[1]!);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isBlockedIpv6(ip: string): boolean {
  const groups = parseIpv6Groups(ip);
  if (!groups) return true; // fail closed on unparseable or zone-scoped IPv6

  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const zero0to3 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0;
  const zero0to4 = zero0to3 && g4 === 0;
  const zero0to5 = zero0to4 && g5 === 0;

  // Unspecified ::
  if (zero0to5 && g6 === 0 && g7 === 0) return true;
  // Allow IPv6 loopback ::1 for legitimate local self-hosted services (e.g. Ollama/SMTP)
  if (zero0to5 && g6 === 0 && g7 === 1) return false;
  // Deprecated IPv4-compatible ::/96 — block all (prevents ::169.254.169.254 / ::a9fe:a9fe)
  if (zero0to5) return true;

  // IPv4-mapped ::ffff:0:0/96 (dotted, hex, or expanded 0:0:0:0:0:ffff:a9fe:a9fe)
  if (zero0to4 && g5 === 0xffff) {
    return isBlockedIpv4Int(((g6 << 16) | g7) >>> 0);
  }
  // IPv4-translated ::ffff:0:0:0/96
  if (zero0to3 && g4 === 0xffff && g5 === 0) {
    return isBlockedIpv4Int(((g6 << 16) | g7) >>> 0);
  }
  // NAT64 well-known 64:ff9b::/96 & local-use 64:ff9b:1::/48
  if (g0 === 0x0064 && g1 === 0xff9b) {
    if (g2 === 0x0001) return true;
    if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      return isBlockedIpv4Int(((g6 << 16) | g7) >>> 0);
    }
  }
  // AWS IPv6 IMDS fd00:ec2::/32 (including leading-zero fd00:0ec2::254)
  if (g0 === 0xfd00 && g1 === 0x0ec2) return true;
  // Discard 100::/64
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
  // 6to4 2002::/16 carrying blocked IPv4
  if (g0 === 0x2002 && isBlockedIpv4Int(((g1 << 16) | g2) >>> 0)) return true;
  // Teredo 2001::/32
  if (g0 === 0x2001 && g1 === 0x0000) return true;
  // Link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfe80) return true;
  // Deprecated site-local fec0::/10
  if ((g0 & 0xffc0) === 0xfec0) return true;
  // Multicast ff00::/8
  if ((g0 & 0xff00) === 0xff00) return true;

  return false;
}

export function isBlockedIpAddress(ip: string): boolean {
  const cleaned = ip.replace(/^\[|\]$/g, '').trim();
  if (!cleaned || cleaned.includes('%')) return true;
  const version = net.isIP(cleaned);
  if (version === 4) return isBlockedIpv4(cleaned);
  if (version === 6) return isBlockedIpv6(cleaned);
  return true;
}

interface SafeIntegrationTarget {
  url: URL;
  hostname: string;
  pinnedIp: string;
  family: 4 | 6;
}

async function resolveSafeIntegrationTarget(
  urlStr: string,
): Promise<SafeIntegrationTarget> {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new IntegrationSsrfError('Invalid URL format.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new IntegrationSsrfError(`Unsupported URL scheme: ${parsed.protocol}`);
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname) {
    throw new IntegrationSsrfError('URL hostname is required.');
  }

  if (
    BLOCKED_METADATA_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.metadata.google.internal')
  ) {
    throw new IntegrationSsrfError(`Blocked metadata hostname: ${hostname}`);
  }

  const ipVersion = net.isIP(hostname);
  if (ipVersion) {
    if (isBlockedIpAddress(hostname)) {
      throw new IntegrationSsrfError(`Blocked link-local or metadata IP: ${hostname}`);
    }
    return {
      url: parsed,
      hostname,
      pinnedIp: hostname,
      family: ipVersion === 6 ? 6 : 4,
    };
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookup(hostname, { all: true });
  } catch {
    throw new IntegrationSsrfError(`Could not resolve hostname: ${hostname}`);
  }

  if (addresses.length === 0) {
    throw new IntegrationSsrfError(`Hostname resolved to no addresses: ${hostname}`);
  }

  for (const addr of addresses) {
    if (isBlockedIpAddress(addr.address)) {
      throw new IntegrationSsrfError(
        `Hostname "${hostname}" resolved to blocked IP ${addr.address}.`,
      );
    }
  }

  const first = addresses[0]!;
  return {
    url: parsed,
    hostname,
    pinnedIp: first.address,
    family: first.family === 6 ? 6 : 4,
  };
}

/**
 * Validate an operator-configured integration URL against SSRF attacks:
 *  - Restricts scheme strictly to http: or https:
 *  - Always blocks cloud metadata endpoints (169.254.169.254, fd00:ec2::254,
 *    metadata.google.internal, etc.), link-local ranges (169.254.0.0/16,
 *    fe80::/10), unspecified 0.0.0.0/8, canonical 128-bit IPv6 variants
 *    (::ffff:0:0/96, ::/96, 64:ff9b::/96, ff00::/8), and DNS records resolving to them.
 *  - Allows legitimate self-hosted private endpoints (e.g. http://ollama:11434,
 *    http://minio:9000, http://kokoro:8880) when valid.
 */
export async function assertSafeIntegrationUrl(urlStr: string): Promise<URL> {
  const target = await resolveSafeIntegrationTarget(urlStr);
  return target.url;
}

async function safeProbeFetch(
  urlStr: string,
  init: { method?: string; headers?: Record<string, string> } = {},
): Promise<Response> {
  const target = await resolveSafeIntegrationTarget(urlStr);
  const { url, hostname, pinnedIp, family } = target;
  const isHttps = url.protocol === 'https:';
  const port = url.port ? Number(url.port) : isHttps ? 443 : 80;

  return new Promise<Response>((resolveResponse, rejectResponse) => {
    const pinnedLookup: NonNullable<http.RequestOptions['lookup']> = (
      requestedHost,
      options,
      callback,
    ) => {
      type LookupCb = (
        err: NodeJS.ErrnoException | null,
        address: string | Array<{ address: string; family: number }>,
        fam?: number,
      ) => void;
      const cb = (typeof options === 'function' ? options : callback) as LookupCb;
      const opts = typeof options === 'object' && options !== null ? options : {};
      const norm = requestedHost.replace(/^\[|\]$/g, '').toLowerCase();
      if (norm !== hostname) {
        cb(
          new IntegrationSsrfError(
            `Unexpected DNS lookup for ${requestedHost}`,
          ) as unknown as NodeJS.ErrnoException,
          '',
        );
        return;
      }
      if ((opts as { all?: boolean }).all) {
        cb(null, [{ address: pinnedIp, family }]);
      } else {
        cb(null, pinnedIp, family);
      }
    };

    const reqOpts: https.RequestOptions = {
      protocol: url.protocol,
      hostname,
      port,
      path: `${url.pathname}${url.search}`,
      method: init.method ?? 'GET',
      headers: {
        Host: url.host,
        ...(init.headers ?? {}),
      },
      lookup: pinnedLookup,
      timeout: PROBE_TIMEOUT_MS,
      ...(isHttps ? { servername: net.isIP(hostname) ? undefined : hostname } : {}),
    };

    const transport = isHttps ? https : http;
    const req = transport.request(reqOpts, (res) => {
      const status = res.statusCode ?? 502;
      // Never follow redirects — prevent redirect-based SSRF bypasses.
      if (status >= 300 && status < 400) {
        res.destroy();
        rejectResponse(
          new IntegrationSsrfError(
            `Integration probe rejected HTTP ${status} redirect.`,
          ),
        );
        return;
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;
      res.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes > MAX_PROBE_RESPONSE_BYTES) {
          res.destroy();
          rejectResponse(new Error('Integration probe response exceeded 1 MiB cap.'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (v === undefined) continue;
          if (Array.isArray(v)) {
            for (const item of v) headers.append(k, item);
          } else {
            headers.set(k, v);
          }
        }
        const body =
          status === 204 || status === 304 || (init.method ?? 'GET').toUpperCase() === 'HEAD'
            ? null
            : Buffer.concat(chunks, totalBytes);
        resolveResponse(new Response(body, { status, headers }));
      });
      res.on('error', rejectResponse);
    });

    req.on('timeout', () => {
      req.destroy(new Error(`Probe request timed out after ${PROBE_TIMEOUT_MS}ms`));
    });
    req.on('error', rejectResponse);
    req.end();
  });
}

function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

function buildS3SignedHeadRequest(input: {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}): { url: string; headers: Record<string, string> } {
  const base = new URL(input.endpoint);
  let targetUrl: URL;
  if (input.forcePathStyle) {
    targetUrl = new URL(`/${encodeURIComponent(input.bucket)}`, base);
  } else {
    targetUrl = new URL(base.toString());
    targetUrl.hostname = `${input.bucket}.${base.hostname}`;
    targetUrl.pathname = '/';
  }

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex('');
  const host = targetUrl.host;
  const canonicalUri = targetUrl.pathname || '/';
  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = [
    'HEAD',
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const region = input.region || 'auto';
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${input.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  return {
    url: targetUrl.toString(),
    headers: {
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      Authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

async function probeSmtpBanner(
  host: string,
  port: number,
  secure: boolean,
): Promise<string> {
  const { pinnedIp, family, hostname } = await resolveSafeIntegrationTarget(
    `http://${net.isIP(host) === 6 && !host.startsWith('[') ? `[${host}]` : host}`,
  );
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    const timer = setTimeout(() => {
      socket.destroy();
      finish(() => reject(new Error('SMTP connection timed out')));
    }, PROBE_TIMEOUT_MS);

    // Connect directly to the already-validated pinned IP (closes DNS rebinding
    // TOCTOU), while preserving TLS SNI via `servername: hostname`.
    const socket = secure
      ? tls.connect({
          host: pinnedIp,
          port,
          ...(net.isIP(hostname) ? {} : { servername: hostname }),
        })
      : net.createConnection({ host: pinnedIp, port, family });

    let buffer = '';
    let bytesReceived = 0;
    socket.on('data', (chunk: Buffer) => {
      bytesReceived += chunk.length;
      if (bytesReceived > MAX_SMTP_BANNER_BYTES) {
        socket.destroy();
        finish(() =>
          reject(new Error(`SMTP banner exceeded ${MAX_SMTP_BANNER_BYTES} byte limit`)),
        );
        return;
      }
      buffer += chunk.toString('utf8');
      if (buffer.includes('\n')) {
        const firstLine = buffer.split(/\r?\n/)[0]?.trim() ?? '';
        socket.end();
        if (firstLine.startsWith('220')) {
          finish(() => resolve(firstLine));
        } else {
          finish(() =>
            reject(new Error(`Unexpected SMTP greeting: ${firstLine || 'empty'}`)),
          );
        }
      }
    });
    socket.on('error', (err) => {
      finish(() => reject(err));
    });
    socket.on('close', () => {
      finish(() => reject(new Error('SMTP connection closed before greeting')));
    });
  });
}

type ProbeResult = {
  ok: boolean;
  group: string;
  latencyMs: number;
  message: string;
  details?: Record<string, unknown>;
};

async function runGroupProbe(
  group: string,
  val: (key: string) => string | undefined,
): Promise<Omit<ProbeResult, 'group' | 'latencyMs'>> {
  switch (group) {
    case 'llm': {
      const apiKey = val('LLM_API_KEY');
      const rawBase = val('LLM_BASE_URL') || (apiKey ? 'https://openrouter.ai/api/v1' : '');
      if (!rawBase) {
        return {
          ok: false,
          message: 'Configure LLM_BASE_URL (e.g. http://ollama:11434/v1) or LLM_API_KEY first.',
        };
      }
      const base = rawBase.replace(/\/+$/, '');
      const headers: Record<string, string> = {};
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      const res = await safeProbeFetch(`${base}/models`, { headers });
      if (!res.ok) {
        return {
          ok: false,
          message: `LLM endpoint returned HTTP ${res.status}.`,
        };
      }
      const json = (await res.json().catch(() => ({}))) as { data?: unknown[] };
      const count = Array.isArray(json.data) ? json.data.length : undefined;
      return {
        ok: true,
        message:
          count !== undefined
            ? `Connected to LLM endpoint (${count} models available).`
            : 'Connected to LLM endpoint.',
        details: count !== undefined ? { modelCount: count } : undefined,
      };
    }

    case 'storage': {
      const driver = (val('STORAGE_DRIVER') ?? 'local').toLowerCase();
      if (driver === 'local') {
        const dir = getStorageDir({ STORAGE_DIR: val('STORAGE_DIR') });
        try {
          await mkdir(dir, { recursive: true });
          await access(dir, fsConstants.R_OK | fsConstants.W_OK);
          return { ok: true, message: `Local storage directory "${dir}" is readable and writable.` };
        } catch (err) {
          return {
            ok: false,
            message: `Local storage directory "${dir}" is not accessible: ${err instanceof Error ? err.message : 'unknown error'}`,
          };
        }
      }

      const endpoint = val('S3_ENDPOINT');
      const bucket = val('S3_BUCKET');
      const accessKeyId = val('S3_ACCESS_KEY_ID');
      const secretAccessKey = val('S3_SECRET_ACCESS_KEY');
      if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
        return {
          ok: false,
          message: 'S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY are required.',
        };
      }
      const signed = buildS3SignedHeadRequest({
        endpoint,
        bucket,
        region: val('S3_REGION') ?? 'auto',
        accessKeyId,
        secretAccessKey,
        forcePathStyle: (val('S3_FORCE_PATH_STYLE') ?? 'false').toLowerCase() === 'true',
      });
      const res = await safeProbeFetch(signed.url, {
        method: 'HEAD',
        headers: signed.headers,
      });
      if (!res.ok) {
        return { ok: false, message: `S3 HeadBucket failed with HTTP ${res.status}.` };
      }
      return { ok: true, message: `Connected to S3 bucket "${bucket}".` };
    }

    case 'email': {
      const provider = (val('EMAIL_PROVIDER') ?? 'log').toLowerCase();
      if (provider === 'log') {
        return { ok: true, message: 'Console log email transport is active (zero external dependencies).' };
      }
      if (provider === 'resend') {
        const apiKey = val('RESEND_API_KEY');
        if (!apiKey) return { ok: false, message: 'RESEND_API_KEY is not configured.' };
        const res = await safeProbeFetch('https://api.resend.com/domains', {
          headers: { Authorization: `Bearer ${apiKey}` },
        });
        if (!res.ok) return { ok: false, message: `Resend API returned HTTP ${res.status}.` };
        return { ok: true, message: 'Connected to Resend API.' };
      }
      if (provider === 'smtp') {
        const host = val('SMTP_HOST');
        const port = Number(val('SMTP_PORT') ?? '587');
        const secure = (val('SMTP_SECURE') ?? 'false').toLowerCase() === 'true' || port === 465;
        if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
          return { ok: false, message: 'Valid SMTP_HOST and SMTP_PORT are required.' };
        }
        const greeting = await probeSmtpBanner(host, port, secure);
        return { ok: true, message: `Connected to SMTP server ${host}:${port}.`, details: { greeting } };
      }
      return { ok: false, message: `Unknown EMAIL_PROVIDER: ${provider}` };
    }

    case 'telegram': {
      const token = val('TELEGRAM_BOT_TOKEN');
      if (!token) return { ok: false, message: 'TELEGRAM_BOT_TOKEN is not configured.' };
      const res = await safeProbeFetch(
        `https://api.telegram.org/bot${encodeURIComponent(token)}/getMe`,
      );
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        result?: { username?: string };
        description?: string;
      };
      if (!res.ok || !data.ok) {
        return { ok: false, message: data.description ?? `Telegram returned HTTP ${res.status}.` };
      }
      return {
        ok: true,
        message: data.result?.username
          ? `Connected to Telegram bot @${data.result.username}.`
          : 'Connected to Telegram Bot API.',
        details: { username: data.result?.username },
      };
    }

    case 'whatsapp': {
      const transport = (val('WA_TRANSPORT') ?? 'disabled').toLowerCase();
      if (transport === 'disabled') {
        return { ok: true, message: 'WhatsApp transport is disabled (built-in Web Chat remains active).' };
      }
      if (transport === 'meta-cloud') {
        const token = val('WA_META_ACCESS_TOKEN');
        const phoneNumberId = val('WA_META_PHONE_NUMBER_ID');
        if (!token || !phoneNumberId) {
          return {
            ok: false,
            message: 'WA_META_ACCESS_TOKEN and WA_META_PHONE_NUMBER_ID are required.',
          };
        }
        const res = await safeProbeFetch(
          `https://graph.facebook.com/v22.0/${encodeURIComponent(phoneNumberId)}?fields=display_phone_number,verified_name`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        if (!res.ok) {
          return { ok: false, message: `Meta Cloud API returned HTTP ${res.status}.` };
        }
        const info = (await res.json().catch(() => ({}))) as {
          display_phone_number?: string;
          verified_name?: string;
        };
        return {
          ok: true,
          message: `Connected to Meta WhatsApp Cloud API (${info.display_phone_number ?? phoneNumberId}).`,
          details: info,
        };
      }
      if (transport === 'evolution') {
        const apiUrl = val('EVOLUTION_API_URL');
        const apiKey = val('EVOLUTION_API_KEY');
        if (!apiUrl || !apiKey) {
          return { ok: false, message: 'EVOLUTION_API_URL and EVOLUTION_API_KEY are required.' };
        }
        const base = apiUrl.replace(/\/+$/, '');
        const res = await safeProbeFetch(`${base}/instance/fetchInstances`, {
          headers: { apikey: apiKey },
        });
        if (!res.ok) {
          return { ok: false, message: `Evolution API returned HTTP ${res.status}.` };
        }
        return { ok: true, message: 'Connected to Evolution API sidecar.' };
      }
      return { ok: false, message: `Unsupported WA_TRANSPORT: ${transport}` };
    }

    case 'video': {
      const engine = (val('VIDEO_ENGINE') ?? 'slideshow').toLowerCase();
      if (engine === 'slideshow') {
        return { ok: true, message: 'Local FFmpeg Ken-Burns slideshow engine active ($0.00/video).' };
      }
      if (engine === 'openrouter') {
        const key = val('VIDEO_API_KEY') ?? val('LLM_API_KEY');
        if (!key) return { ok: false, message: 'VIDEO_API_KEY or LLM_API_KEY is required for OpenRouter video.' };
        const res = await safeProbeFetch('https://openrouter.ai/api/v1/auth/key', {
          headers: { Authorization: `Bearer ${key}` },
        });
        if (!res.ok) return { ok: false, message: `OpenRouter returned HTTP ${res.status}.` };
        return { ok: true, message: 'Connected to OpenRouter video API.' };
      }
      if (engine === 'fal') {
        const key = val('FAL_API_KEY') ?? val('VIDEO_API_KEY');
        if (!key) return { ok: false, message: 'FAL_API_KEY is required for fal.ai video.' };
        const res = await safeProbeFetch('https://api.fal.ai/v1/models', {
          headers: { Authorization: `Key ${key}` },
        });
        if (res.status === 401 || res.status === 403) {
          return { ok: false, message: `fal.ai rejected credentials (HTTP ${res.status}).` };
        }
        return { ok: true, message: 'Connected to fal.ai API.' };
      }
      if (engine === 'google_veo') {
        const key = val('GOOGLE_AI_API_KEY') ?? val('VIDEO_API_KEY');
        if (!key) return { ok: false, message: 'GOOGLE_AI_API_KEY is required for Google Veo.' };
        const res = await safeProbeFetch(
          'https://generativelanguage.googleapis.com/v1beta/models',
          { headers: { 'x-goog-api-key': key } },
        );
        if (!res.ok) return { ok: false, message: `Google AI API returned HTTP ${res.status}.` };
        return { ok: true, message: 'Connected to Google AI (Veo) API.' };
      }
      return { ok: false, message: `Unsupported VIDEO_ENGINE: ${engine}` };
    }

    case 'tts': {
      const provider = (val('TTS_PROVIDER') ?? 'none').toLowerCase();
      if (provider === 'none') {
        return { ok: true, message: 'TTS disabled (music-only videos, $0.00 cost).' };
      }
      if (provider === 'openai') {
        const base = (val('TTS_BASE_URL') || 'https://api.openai.com/v1').replace(/\/+$/, '');
        const key = val('TTS_API_KEY');
        const headers: Record<string, string> = {};
        if (key) headers.Authorization = `Bearer ${key}`;
        const res = await safeProbeFetch(`${base}/models`, { headers });
        if (!res.ok) {
          return { ok: false, message: `TTS endpoint returned HTTP ${res.status}.` };
        }
        return { ok: true, message: `Connected to OpenAI-compatible TTS endpoint (${base}).` };
      }
      if (provider === 'elevenlabs') {
        const key = val('ELEVENLABS_API_KEY') ?? val('TTS_API_KEY');
        if (!key) return { ok: false, message: 'ELEVENLABS_API_KEY is not configured.' };
        const res = await safeProbeFetch('https://api.elevenlabs.io/v1/user', {
          headers: { 'xi-api-key': key },
        });
        if (!res.ok) return { ok: false, message: `ElevenLabs API returned HTTP ${res.status}.` };
        return { ok: true, message: 'Connected to ElevenLabs API.' };
      }
      return { ok: false, message: `Unsupported TTS_PROVIDER: ${provider}` };
    }

    case 'google_calendar': {
      const clientId = val('GOOGLE_CALENDAR_CLIENT_ID');
      const clientSecret = val('GOOGLE_CALENDAR_CLIENT_SECRET');
      if (!clientId || !clientSecret) {
        return {
          ok: false,
          message: 'GOOGLE_CALENDAR_CLIENT_ID and GOOGLE_CALENDAR_CLIENT_SECRET are required.',
        };
      }
      const res = await safeProbeFetch(
        'https://accounts.google.com/.well-known/openid-configuration',
      );
      if (!res.ok) {
        return { ok: false, message: `Google OAuth discovery returned HTTP ${res.status}.` };
      }
      return {
        ok: true,
        message: 'Google Calendar OAuth credentials are configured and Google OAuth is reachable.',
      };
    }

    case 'google_oauth': {
      const clientId = val('AUTH_GOOGLE_ID');
      const clientSecret = val('AUTH_GOOGLE_SECRET');
      if (!clientId || !clientSecret) {
        return {
          ok: false,
          message: 'AUTH_GOOGLE_ID and AUTH_GOOGLE_SECRET are required.',
        };
      }
      const res = await safeProbeFetch(
        'https://accounts.google.com/.well-known/openid-configuration',
      );
      if (!res.ok) {
        return { ok: false, message: `Google OAuth discovery returned HTTP ${res.status}.` };
      }
      return {
        ok: true,
        message: 'Google Sign-In OAuth credentials are configured and Google OAuth is reachable.',
      };
    }

    case 'geocoding': {
      const baseUrl =
        val('GEOCODER_BASE_URL') || 'https://nominatim.openstreetmap.org/search';
      const url = new URL(baseUrl);
      url.searchParams.set('q', 'Buenos Aires');
      url.searchParams.set('format', 'json');
      url.searchParams.set('limit', '1');
      const headers: Record<string, string> = {
        'User-Agent': val('GEOCODER_USER_AGENT') || 'Realtor/1.0 (self-hosted)',
      };
      const apiKey = val('GEOCODER_API_KEY');
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const res = await safeProbeFetch(url.toString(), { headers });
      if (!res.ok) {
        return { ok: false, message: `Geocoder endpoint returned HTTP ${res.status}.` };
      }
      return { ok: true, message: 'Connected to geocoding endpoint.' };
    }

    default:
      return { ok: false, message: `Unknown integration group: ${group}` };
  }
}

const ALL_PROBE_KEYS = [
  'LLM_BASE_URL',
  'LLM_API_KEY',
  'STORAGE_DRIVER',
  'STORAGE_DIR',
  'S3_ENDPOINT',
  'S3_BUCKET',
  'S3_REGION',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
  'S3_FORCE_PATH_STYLE',
  'EMAIL_PROVIDER',
  'RESEND_API_KEY',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_SECURE',
  'TELEGRAM_BOT_TOKEN',
  'WA_TRANSPORT',
  'WA_META_ACCESS_TOKEN',
  'WA_META_PHONE_NUMBER_ID',
  'EVOLUTION_API_URL',
  'EVOLUTION_API_KEY',
  'VIDEO_ENGINE',
  'VIDEO_API_KEY',
  'FAL_API_KEY',
  'GOOGLE_AI_API_KEY',
  'TTS_PROVIDER',
  'TTS_BASE_URL',
  'TTS_API_KEY',
  'ELEVENLABS_API_KEY',
  'GOOGLE_CALENDAR_CLIENT_ID',
  'GOOGLE_CALENDAR_CLIENT_SECRET',
  'AUTH_GOOGLE_ID',
  'AUTH_GOOGLE_SECRET',
  'GEOCODER_BASE_URL',
  'GEOCODER_API_KEY',
  'GEOCODER_USER_AGENT',
] as const;

/**
 * Mapping from endpoint/host keys to stored secret keys that MUST NOT be sent
 * if the operator overrode the endpoint/host to a value different from the
 * stored setting (prevents stored secret exfiltration to attacker-controlled hosts).
 */
const ENDPOINT_TO_SECRETS: Record<string, readonly string[]> = {
  LLM_BASE_URL: ['LLM_API_KEY'],
  S3_ENDPOINT: ['S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'],
  EVOLUTION_API_URL: ['EVOLUTION_API_KEY'],
  TTS_BASE_URL: ['TTS_API_KEY'],
  GEOCODER_BASE_URL: ['GEOCODER_API_KEY'],
  SMTP_HOST: ['SMTP_PASS'],
  SMTP_PORT: ['SMTP_PASS'],
};

const DISALLOWED_OVERRIDE_KEYS = new Set(['STORAGE_DIR']);

export function computeBlockedStoredSecrets(
  overrides: Record<string, string>,
  stored: Record<string, string | undefined>,
): Set<string> {
  const blocked = new Set<string>();
  for (const [endpointKey, secretKeys] of Object.entries(ENDPOINT_TO_SECRETS)) {
    const rawOverride = overrides[endpointKey];
    if (rawOverride === undefined || rawOverride.trim() === '') continue;
    const normalizedOverride = rawOverride.trim().replace(/\/+$/, '');
    const normalizedStored = (stored[endpointKey] ?? '').trim().replace(/\/+$/, '');
    if (normalizedOverride !== normalizedStored) {
      for (const secretKey of secretKeys) {
        blocked.add(secretKey);
      }
    }
  }
  return blocked;
}

export async function POST(
  req: Request,
  context: { params: Promise<{ group: string }> },
) {
  const guard = await adminGuard();
  if ('response' in guard) return guard.response;

  const { group } = await context.params;
  if (!SUPPORTED_GROUPS.has(group)) {
    return NextResponse.json(
      { error: 'unknown_integration_group', group },
      { status: 400 },
    );
  }

  let overrides: Record<string, string> = {};
  const contentLength = req.headers.get('content-length');
  if (contentLength !== '0') {
    const rawBody = await req.text().catch(() => '');
    if (rawBody.trim()) {
      try {
        const parsed = testBodySchema.safeParse(JSON.parse(rawBody));
        if (!parsed.success) {
          return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
        }
        overrides = parsed.data?.overrides ?? {};
      } catch {
        return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
      }
    }
  }

  const overrideKeys = Object.keys(overrides);
  if (overrideKeys.length > 0 && isSettingsLocked()) {
    return NextResponse.json(
      {
        error: 'settings_locked_by_env',
        message: 'Connection test overrides are disabled while SETTINGS_LOCK_ENV=true.',
      },
      { status: 403 },
    );
  }

  const disallowedOverrides = overrideKeys.filter((k) =>
    DISALLOWED_OVERRIDE_KEYS.has(k),
  );
  if (disallowedOverrides.length > 0) {
    return NextResponse.json(
      {
        error: 'override_not_allowed',
        message: `Overriding ${disallowedOverrides.join(', ')} is not permitted in connection tests.`,
        keys: disallowedOverrides,
      },
      { status: 400 },
    );
  }

  const stored = await getSettings(ALL_PROBE_KEYS);
  const blockedStoredSecrets = computeBlockedStoredSecrets(overrides, stored);

  const val = (key: string): string | undefined => {
    if (!DISALLOWED_OVERRIDE_KEYS.has(key)) {
      const override = overrides[key];
      if (
        override !== undefined &&
        override.trim() !== '' &&
        !isMaskedPlaceholder(override)
      ) {
        return override.trim();
      }
    }
    if (blockedStoredSecrets.has(key)) {
      return undefined;
    }
    const storedVal = stored[key as (typeof ALL_PROBE_KEYS)[number]];
    return storedVal?.trim() ? storedVal.trim() : undefined;
  };

  const startedAt = Date.now();
  try {
    const outcome = await runGroupProbe(group, val);
    const result: ProbeResult = {
      group,
      latencyMs: Date.now() - startedAt,
      ...outcome,
    };
    return NextResponse.json(result, { status: outcome.ok ? 200 : 422 });
  } catch (err) {
    if (err instanceof IntegrationSsrfError) {
      return NextResponse.json(
        {
          ok: false,
          group,
          latencyMs: Date.now() - startedAt,
          error: 'ssrf_blocked',
          message: err.message,
        },
        { status: 400 },
      );
    }
    return NextResponse.json(
      {
        ok: false,
        group,
        latencyMs: Date.now() - startedAt,
        message: err instanceof Error ? err.message : 'Connection test failed.',
      },
      { status: 502 },
    );
  }
}
