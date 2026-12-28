import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { Agent } from 'undici';
import { withSystemChromiumExecutable } from '../chromium-launch';
import { isChallengePage } from './challenge';

export interface UnlockOpts {
  country: string;
  languages: string[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  // Test seam: override DNS resolution for the SSRF pre-flight guard.
  resolveHost?: (host: string) => Promise<string[]>;
  /**
   * Test seam for the last cascade rung. Production leaves this undefined and
   * gets fetchViaStealthPlaywright (which dynamically imports playwright, so a
   * unit test must never be allowed to reach it).
   */
  browserImpl?: (url: string, opts: UnlockOpts) => Promise<string>;
  /**
   * Minimum HTML byte/char length for Rung 0 direct HTTP fetch to be accepted
   * as usable content (defaults to 512). Prevents empty SPA stubs or short
   * WAF responses from short-circuiting the fallback cascade.
   */
  minDirectHtmlLength?: number;
  /** Skip Rung 0 direct HTTP fetch (for callers that already know a portal requires JS/proxy). */
  skipDirectHttp?: boolean;
}

/**
 * Hard body cap for every scrape-cascade rung (M9). Photo downloads use 20 MiB;
 * HTML is far smaller — 10 MiB is generous for a listing page and still keeps
 * an unauth proof session from OOM-ing the worker with a multi-GB body.
 */
export const SCRAPE_MAX_BYTES = 10 * 1024 * 1024;

// ── SSRF guard for the scrape cascade (L25 / H3b) ───────────────────────────
// assertPublicScrapeUrl runs at the TOP of fetchUnlockedHtml (before Firecrawl /
// ScrapingBee / browser), so provider keys in prod no longer skip the guard.
// The browser rung re-checks every hop via executeBrowserRouteHop (redirect:
// manual / maxRedirects 0 — browser re-enters the interceptor). canHandle()
// host-pins the user-supplied import URL to a known portal, but a redirect on
// that pinned domain (open-redirect / compromised page) could point at an
// internal address — each hop is refused if non-http(s) or private/loopback/
// link-local/metadata.

export class ScrapeSsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScrapeSsrfError';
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

function inRangeV4(ip: number, cidrBase: string, bits: number): boolean {
  const base = ipv4ToInt(cidrBase);
  if (base === null) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ip & mask) === (base & mask);
}

function isPrivateV4Int(n: number): boolean {
  return (
    inRangeV4(n, '0.0.0.0', 8) || // "this" network incl. 0.0.0.0
    inRangeV4(n, '10.0.0.0', 8) || // RFC1918
    inRangeV4(n, '100.64.0.0', 10) || // CGNAT shared address space
    inRangeV4(n, '127.0.0.0', 8) || // loopback
    inRangeV4(n, '169.254.0.0', 16) || // link-local incl. cloud metadata IMDS
    inRangeV4(n, '172.16.0.0', 12) || // RFC1918
    inRangeV4(n, '192.168.0.0', 16) || // RFC1918
    inRangeV4(n, '224.0.0.0', 4) || // multicast (224.0.0.0 - 239.255.255.255)
    inRangeV4(n, '240.0.0.0', 4) // reserved / Class E / broadcast
  );
}

/**
 * Canonically parse any valid IPv6 literal (compressed, expanded, leading-zero,
 * or dotted-IPv4 tail) into exactly 8 × 16-bit unsigned groups (128 bits).
 * Returns null for malformed literals or zone-scoped addresses (containing `%`).
 */
export function parseIpv6Groups(raw: string): number[] | null {
  if (!raw || raw.includes('%')) return null;
  let addr = raw.toLowerCase();

  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:169.254.169.254 or 64:ff9b::10.0.0.1)
  // into two 16-bit hex groups before splitting on ':'.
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

function isPrivateV6Groups(g: number[]): boolean {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [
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

  // ::/96 — unspecified (::), loopback (::1), and deprecated IPv4-compatible IPv6
  if (zero0to5) return true;

  // ::ffff:0:0/96 — IPv4-mapped IPv6 (both dotted ::ffff:a.b.c.d and hex ::ffff:HHHH:HHHH)
  if (zero0to4 && g5 === 0xffff) {
    const v4 = ((g6 << 16) | g7) >>> 0;
    return isPrivateV4Int(v4);
  }

  // ::ffff:0:0:0/96 — IPv4-translated IPv6 (RFC 2765)
  if (zero0to3 && g4 === 0xffff && g5 === 0) {
    const v4 = ((g6 << 16) | g7) >>> 0;
    return isPrivateV4Int(v4);
  }

  // 64:ff9b::/96 (NAT64 well-known) and 64:ff9b:1::/48 (NAT64 local-use)
  if (g0 === 0x0064 && g1 === 0xff9b) {
    if (g2 === 0x0001) return true;
    if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      const v4 = ((g6 << 16) | g7) >>> 0;
      return isPrivateV4Int(v4);
    }
  }

  // 100::/64 — discard-only address block (RFC 6666)
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;

  // 2002::/16 — 6to4 embeds an IPv4 address in g1:g2
  if (g0 === 0x2002) {
    const v4 = ((g1 << 16) | g2) >>> 0;
    if (isPrivateV4Int(v4)) return true;
  }

  // 2001::/32 — Teredo tunneling (obfuscated IPv4 in g6:g7)
  if (g0 === 0x2001 && g1 === 0x0000) return true;

  // fc00::/7 — unique-local addresses (ULA)
  if ((g0 & 0xfe00) === 0xfc00) return true;

  // fe80::/10 — link-local unicast
  if ((g0 & 0xffc0) === 0xfe80) return true;

  // fec0::/10 — deprecated site-local
  if ((g0 & 0xffc0) === 0xfec0) return true;

  // ff00::/8 — multicast
  if ((g0 & 0xff00) === 0xff00) return true;

  return false;
}

/**
 * True for any address that must never be the target of a worker-side scrape
 * fetch: loopback, link-local (incl. 169.254.169.254 IMDS), RFC1918 private,
 * CGNAT, multicast, reserved, unspecified, IPv6 loopback/ULA/link-local/multicast,
 * NAT64, `::/96`, and hex or dotted IPv4-mapped IPv6 carrying a private IPv4.
 * A non-IP literal is treated as unsafe (callers resolve first).
 */
export function isPrivateScrapeHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').trim().toLowerCase();
  if (!h || h.includes('%')) return true;
  const kind = isIP(h);
  if (kind === 4) {
    const n = ipv4ToInt(h);
    return n === null ? true : isPrivateV4Int(n);
  }
  if (kind === 6) {
    const groups = parseIpv6Groups(h);
    if (!groups) return true; // fail closed on unparseable IPv6
    return isPrivateV6Groups(groups);
  }
  return true; // not a valid IP literal → unsafe to dial directly
}

/**
 * Create a single-use undici `Agent` that pins DNS lookups for `expectedHost`
 * to the already-validated public IP `pinnedIp`, closing the DNS-rebinding
 * TOCTOU window between `assertPublicScrapeUrl` and socket connect while
 * preserving TLS SNI and the `Host` header.
 */
function createPinnedDispatcher(expectedHost: string, pinnedIp: string): Agent {
  const family = isIP(pinnedIp) === 6 ? 6 : 4;
  const expectedLower = expectedHost.replace(/^\[|\]$/g, '').toLowerCase();
  return new Agent({
    connect: {
      lookup(hostname, options, callback) {
        type LookupCb = (
          err: NodeJS.ErrnoException | null,
          address: string | Array<{ address: string; family: number }>,
          family?: number,
        ) => void;
        const cb = (typeof options === 'function' ? options : callback) as LookupCb;
        const opts = typeof options === 'object' && options !== null ? options : {};
        const norm = hostname.replace(/^\[|\]$/g, '').toLowerCase();
        if (norm !== expectedLower) {
          cb(
            new ScrapeSsrfError(
              `web-unlocker: unexpected lookup for ${hostname} (expected ${expectedHost})`,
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
      },
    },
  });
}

const defaultResolveHost = async (host: string): Promise<string[]> => {
  const records = await lookup(host, { all: true });
  return records.map((r) => r.address);
};

/**
 * Build chromium's `--host-resolver-rules` argument that MAPs the validated
 * scrape host to the exact public IP resolved at pre-flight. This freezes the
 * browser's name resolution for that host so it cannot rebind to a private
 * address at connect time. Shared as a helper by BayutScraper's own chromium
 * launch and by fetchViaStealthPlaywright (Bayut does not call the unlocker
 * browser rung). Returns a single-element arg array (or empty if the host is
 * unexpectedly blank, so we never emit a malformed rule).
 */
export function buildHostResolverRulesArg(host: string, ip: string): string[] {
  if (!host || !ip) return [];
  return [`--host-resolver-rules=MAP ${host} ${ip}`];
}

/**
 * Throw unless `urlStr` is an http(s) URL whose host is/resolves to only public
 * IPs. A literal-IP host is classified directly; a name is resolved (all
 * A/AAAA) and every record must be public. Use before any worker-side page.goto.
 *
 * Returns the validated public IP the host resolved to (the literal itself for
 * an IP host, else the first resolved address). Callers pin chromium to this
 * exact IP via `--host-resolver-rules "MAP <host> <ip>"` so the browser's own
 * network layer cannot re-resolve the name to a private address between this
 * pre-flight check and connect time (the DNS-rebinding window). Resolution
 * happens ONCE here; the returned IP is the single source of truth.
 */
export async function assertPublicScrapeUrl(
  urlStr: string,
  resolveHost: (host: string) => Promise<string[]> = defaultResolveHost,
): Promise<string> {
  let url: URL;
  try {
    url = new URL(urlStr);
  } catch {
    throw new ScrapeSsrfError(`web-unlocker: invalid URL: ${urlStr}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ScrapeSsrfError(`web-unlocker: disallowed protocol: ${url.protocol}`);
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) {
    if (isPrivateScrapeHost(host)) {
      throw new ScrapeSsrfError(`web-unlocker: blocked private/literal IP host: ${host}`);
    }
    return host;
  }
  let addrs: string[];
  try {
    addrs = await resolveHost(host);
  } catch {
    throw new ScrapeSsrfError(`web-unlocker: DNS resolution failed for host: ${host}`);
  }
  if (addrs.length === 0) {
    throw new ScrapeSsrfError(`web-unlocker: host did not resolve: ${host}`);
  }
  for (const addr of addrs) {
    if (isPrivateScrapeHost(addr)) {
      throw new ScrapeSsrfError(`web-unlocker: host ${host} resolves to private IP ${addr}`);
    }
  }
  // First validated public address — the IP chromium gets pinned to.
  return addrs[0]!;
}

/**
 * Connect-time guard for redirect hops / sub-requests the browser follows
 * automatically. Unlike the up-front literal-IP check in the `ctx.route`
 * handler, this RESOLVES a hostname (a redirect can point at a brand-new name
 * that itself resolves to a private/loopback/metadata address — an SSRF the
 * literal check misses). Returns `true` only when the request is http(s) AND
 * every resolved address is public; any failure/private result returns `false`
 * so the caller aborts the request. Never throws.
 */
export async function isPublicRequestHost(
  requestUrl: string,
  resolveHost: (host: string) => Promise<string[]> = defaultResolveHost,
): Promise<boolean> {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return false;
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) {
    return !isPrivateScrapeHost(host);
  }
  let addrs: string[];
  try {
    addrs = await resolveHost(host);
  } catch {
    return false;
  }
  if (addrs.length === 0) return false;
  return addrs.every((addr) => !isPrivateScrapeHost(addr));
}

export function buildFirecrawlRequest(
  targetUrl: string,
  opts: Pick<UnlockOpts, 'country' | 'languages'>,
): {
  endpoint: string;
  body: Record<string, unknown>;
} {
  return {
    endpoint: 'https://api.firecrawl.dev/v2/scrape',
    body: {
      url: targetUrl,
      formats: ['rawHtml'],
      onlyMainContent: false,
      proxy: 'stealth',
      location: { country: opts.country, languages: opts.languages },
    },
  };
}

export function buildScrapingBeeUrl(
  targetUrl: string,
  apiKey: string,
  opts: Pick<UnlockOpts, 'country' | 'languages'>,
): string {
  const u = new URL('https://app.scrapingbee.com/api/v1/');
  u.searchParams.set('api_key', apiKey);
  u.searchParams.set('url', targetUrl);
  u.searchParams.set('render_js', 'true');
  u.searchParams.set('stealth_proxy', 'true');
  u.searchParams.set('country_code', opts.country.toLowerCase());
  return u.toString();
}

async function withAbort(timeoutMs: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return { controller, done: () => clearTimeout(timer) };
}

/**
 * Stream a Response body with a hard byte cap (M9). Mirrors download-image's
 * readBodyBounded pattern: Content-Length early-reject, then stream until cap
 * (reject mid-stream — never buffer an unbounded body then size-check).
 * Implemented here (not imported) because download-image's helper is private
 * and packages that scrape HTML must never call unbounded res.text()/json().
 */
export async function readScrapeBodyBoundedBytes(
  res: Response,
  maxBytes: number = SCRAPE_MAX_BYTES,
): Promise<Buffer> {
  // Defensive: unit mocks sometimes omit headers/body and only implement json/text.
  const declared = res.headers?.get?.('content-length') ?? null;
  if (declared != null && declared !== '') {
    const n = Number(declared);
    if (Number.isFinite(n) && n > maxBytes) {
      try {
        await res.body?.cancel();
      } catch {
        /* ignore */
      }
      throw new Error(
        `web-unlocker: response exceeds max ${maxBytes} bytes (Content-Length ${n})`,
      );
    }
  }

  if (!res.body) {
    // Some test mocks omit a streamable body; fall back to text/json with a cap.
    if (typeof res.text === 'function') {
      const t = await res.text();
      const buf = Buffer.from(t, 'utf8');
      if (buf.byteLength > maxBytes) {
        throw new Error(`web-unlocker: response exceeds max ${maxBytes} bytes`);
      }
      return buf;
    }
    if (typeof (res as { json?: () => Promise<unknown> }).json === 'function') {
      const t = JSON.stringify(await (res as { json: () => Promise<unknown> }).json());
      const buf = Buffer.from(t, 'utf8');
      if (buf.byteLength > maxBytes) {
        throw new Error(`web-unlocker: response exceeds max ${maxBytes} bytes`);
      }
      return buf;
    }
    throw new Error('web-unlocker: response has no body');
  }

  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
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
        throw new Error(`web-unlocker: response exceeds max ${maxBytes} bytes`);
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
  return Buffer.concat(chunks, total);
}

/** Older broker sites still serve ISO-8859-1; read as UTF-8, their accents are lost. */
function decodePage(bytes: Buffer, contentType: string): string {
  const head = bytes.subarray(0, 2048).toString('latin1');
  const charset =
    contentType.match(/charset\s*=\s*["']?([\w-]+)/i)?.[1] ??
    (head.trimStart().startsWith('<')
      ? head.match(/<meta[^>]{0,200}?charset\s*=\s*["']?([\w-]+)/i)?.[1]
      : undefined) ??
    'utf-8';
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return bytes.toString('utf8');
  }
}

export async function readScrapeBodyBounded(
  res: Response,
  maxBytes: number = SCRAPE_MAX_BYTES,
): Promise<string> {
  const bytes = await readScrapeBodyBoundedBytes(res, maxBytes);
  return decodePage(bytes, res.headers?.get?.('content-type') ?? '');
}

export type BrowserRouteHopResult =
  | { action: 'abort'; reason: 'ssrf' | 'too_large' | 'failed' }
  | { action: 'fulfill'; status: number; headers: Record<string, string>; body: Buffer };

export type BrowserRouteHopOpts = {
  resolveHost?: (host: string) => Promise<string[]>;
  fetchImpl?: typeof fetch;
  method?: string;
  headers?: Record<string, string>;
  postData?: string | Buffer | null;
  maxBytes?: number;
};

/**
 * One hop of the browser-rung route interceptor (H3b + M9).
 *
 * - SSRF: `isPublicRequestHost` before any dial (private/metadata/DNS-to-private).
 * - Redirects: `redirect: 'manual'` so this hop never auto-follows. The caller
 *   fulfills the 3xx and the browser issues the next request, which re-enters
 *   this function and re-runs the SSRF check (equivalent to
 *   `route.fetch({ maxRedirects: 0 })` then fulfill — without APIRequestContext
 *   swallowing intermediate hops).
 * - Size: Content-Length early reject + mid-stream cap via
 *   `readScrapeBodyBoundedBytes` (no unbounded full-body buffer then check).
 */
export async function executeBrowserRouteHop(
  requestUrl: string,
  opts: BrowserRouteHopOpts = {},
): Promise<BrowserRouteHopResult> {
  let pinnedIp: string;
  try {
    pinnedIp = await assertPublicScrapeUrl(requestUrl, opts.resolveHost);
  } catch {
    return { action: 'abort', reason: 'ssrf' };
  }

  const fetchImpl = opts.fetchImpl ?? fetch;
  const maxBytes = opts.maxBytes ?? SCRAPE_MAX_BYTES;
  const method = (opts.method ?? 'GET').toUpperCase();
  const expectedHost = new URL(requestUrl).hostname.replace(/^\[|\]$/g, '');
  const dispatcher =
    fetchImpl === fetch ? createPinnedDispatcher(expectedHost, pinnedIp) : undefined;

  try {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    // URL is the authority; strip hop-by-hop request headers that confuse fetch.
    delete headers['host'];
    delete headers['Host'];
    delete headers['content-length'];
    delete headers['Content-Length'];

    const init: RequestInit & { dispatcher?: Agent } = {
      method,
      headers,
      // Never auto-follow: browser must re-enter the interceptor for each hop.
      redirect: 'manual',
      ...(dispatcher ? { dispatcher } : {}),
    };
    if (opts.postData != null && method !== 'GET' && method !== 'HEAD') {
      init.body = opts.postData as BodyInit;
    }

    const res = await fetchImpl(requestUrl, init);

    const outHeaders: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      outHeaders[key] = value;
    });
    // Streamed/decoded body may not match original encoding; drop so fulfill is consistent.
    delete outHeaders['content-encoding'];
    delete outHeaders['content-length'];

    let body: Buffer;
    try {
      body = await readScrapeBodyBoundedBytes(res, maxBytes);
    } catch (err) {
      if (err instanceof Error && /exceeds max/i.test(err.message)) {
        return { action: 'abort', reason: 'too_large' };
      }
      return { action: 'abort', reason: 'failed' };
    }

    if (body.byteLength > 0) {
      outHeaders['content-length'] = String(body.byteLength);
    }
    return {
      action: 'fulfill',
      status: res.status,
      headers: outHeaders,
      body,
    };
  } catch {
    return { action: 'abort', reason: 'failed' };
  } finally {
    await dispatcher?.destroy().catch(() => {});
  }
}

export async function fetchViaFirecrawl(
  targetUrl: string,
  apiKey: string,
  opts: UnlockOpts,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? 150_000;
  const { endpoint, body } = buildFirecrawlRequest(targetUrl, opts);
  const { controller, done } = await withAbort(timeoutMs);
  // The deadline covers the body too: headers can arrive while the body stalls.
  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const b = await readScrapeBodyBounded(res).catch(() => '');
      throw new Error(
        `web-unlocker: Firecrawl returned ${res.status}${b ? ` — ${b.slice(0, 200)}` : ''}`,
      );
    }
    const raw = await readScrapeBodyBounded(res);
    let json: {
      success?: boolean;
      error?: string;
      data?: { rawHtml?: string; html?: string };
    };
    try {
      json = JSON.parse(raw) as typeof json;
    } catch {
      throw new Error('web-unlocker: Firecrawl returned non-JSON body');
    }
    if (!json.success) {
      throw new Error(`web-unlocker: Firecrawl scrape failed${json.error ? ` — ${json.error}` : ''}`);
    }
    const html = json.data?.rawHtml ?? json.data?.html;
    if (!html) {
      throw new Error('web-unlocker: Firecrawl returned no HTML');
    }
    if (Buffer.byteLength(html, 'utf8') > SCRAPE_MAX_BYTES) {
      throw new Error(`web-unlocker: response exceeds max ${SCRAPE_MAX_BYTES} bytes`);
    }
    return html;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`web-unlocker: Firecrawl timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    done();
  }
}

export async function fetchViaScrapingBee(
  targetUrl: string,
  apiKey: string,
  opts: UnlockOpts,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const timeoutMs = opts.timeoutMs ?? 150_000;
  const { controller, done } = await withAbort(timeoutMs);
  // The deadline covers the body too: headers can arrive while the body stalls.
  try {
    const res = await fetchImpl(buildScrapingBeeUrl(targetUrl, apiKey, opts), {
      signal: controller.signal,
    });
    if (!res.ok) {
      const b = await readScrapeBodyBounded(res).catch(() => '');
      throw new Error(
        `web-unlocker: ScrapingBee returned ${res.status}${b ? ` — ${b.slice(0, 200)}` : ''}`,
      );
    }
    return await readScrapeBodyBounded(res);
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`web-unlocker: ScrapingBee timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    done();
  }
}

async function fetchViaStealthPlaywright(url: string, opts: UnlockOpts): Promise<string> {
  // SSRF pre-flight already ran in fetchUnlockedHtml (H3b). Re-run here so the
  // browser rung still gets a pinned public IP for --host-resolver-rules (anti
  // DNS-rebind) even if a future caller bypasses the cascade entry. BayutScraper
  // has its OWN chromium path and does NOT call this function — it shares only
  // buildHostResolverRulesArg / assertPublicScrapeUrl helpers.
  const pinnedIp = await assertPublicScrapeUrl(url, opts.resolveHost);
  const pinnedHost = new URL(url).hostname.replace(/^\[|\]$/g, '');

  let chromium: typeof import('playwright')['chromium'];
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    throw new Error(
      'Headless browser (Playwright/Chromium) is not installed in this worker image. Use "Paste Listing Text" to import this listing at $0, or build the worker with `--target runner-chromium`.',
    );
  }
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  try {
    browser = await chromium.launch(withSystemChromiumExecutable({
      headless: true,
      args: [
        '--disable-blink-features=AutomationControlled',
        '--no-sandbox',
        // Pin the validated host to the exact public IP resolved at pre-flight so
        // the browser's network layer cannot re-resolve the name to a private
        // address between validation and connect (DNS-rebinding window).
        ...buildHostResolverRulesArg(pinnedHost, pinnedIp),
      ],
    }));
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (
      /executable.{0,500}(?:doesn't|does not)\s+exist|executable.{0,500}not found|browser.{0,500}not found|download new browsers|playwright install|ENOENT/i.test(
        detail,
      )
    ) {
      throw new Error(
        'Headless Chromium is unavailable in this environment. Use "Paste Listing Text" to import this listing at $0, or build the worker with `--target runner-chromium`.',
      );
    }
    throw err;
  }
  try {
    const ctx = await browser.newContext({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      locale: opts.languages[0] ?? 'en-US',
      viewport: { width: 1440, height: 900 },
      extraHTTPHeaders: { 'Accept-Language': opts.languages.join(',') },
    });
    // Second layer: every request (including each redirect hop) re-enters this
    // handler. We intentionally do NOT use route.fetch() with default
    // maxRedirects (20): APIRequestContext would auto-follow and skip
    // isPublicRequestHost on intermediate/final targets (public portal
    // open-redirect → 169.254.169.254 / 10.x). Instead executeBrowserRouteHop
    // dials with redirect:'manual' (same effect as route.fetch({ maxRedirects: 0 })
    // then fulfill), stream-caps the body mid-read, and fulfills so the browser
    // issues the next hop through this same handler.
    //
    // M9: Content-Length early reject + mid-stream SCRAPE_MAX_BYTES cap via
    // readScrapeBodyBoundedBytes — never buffer an unbounded body then check.
    //
    // KNOWN RESIDUAL (M4, accepted): the connect-time IP pin via
    // --host-resolver-rules covers only the initial `pinnedHost`. Cross-host
    // hops are SSRF-checked by name resolution here, but Node fetch (not
    // chromium) performs the dial for intercepted requests — so the pin is
    // mainly relevant if a request slips past the interceptor. Low
    // exploitability: needs attacker-controlled fast-flipping DNS AND a
    // redirect to that host from an already host-pinned known portal.
    await ctx.route('**/*', async (route) => {
      try {
        const req = route.request();
        const result = await executeBrowserRouteHop(req.url(), {
          resolveHost: opts.resolveHost,
          fetchImpl: opts.fetchImpl,
          method: req.method(),
          headers: req.headers(),
          postData: req.postDataBuffer(),
        });
        if (result.action === 'abort') {
          await route.abort(
            result.reason === 'failed' ? 'failed' : 'blockedbyclient',
          );
          return;
        }
        await route.fulfill({
          status: result.status,
          headers: result.headers,
          body: result.body,
        });
      } catch {
        await route.abort('failed');
      }
    });
    await ctx.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3] });
    });
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await page.waitForTimeout(2_000);
    const html = await page.content();
    if (Buffer.byteLength(html, 'utf8') > SCRAPE_MAX_BYTES) {
      throw new Error(`web-unlocker: response exceeds max ${SCRAPE_MAX_BYTES} bytes`);
    }
    return html;
  } finally {
    await browser.close();
  }
}

/**
 * Ordered unlock cascade. Every configured provider is TRIED, in cost order,
 * and we only fail when all of them fail. The previous implementation SELECTED
 * one provider by env precedence, so a single Firecrawl 5xx failed the whole
 * import even with ScrapingBee configured and chromium available in the worker
 * image. Errors are aggregated so the failure classifier (failure-code.ts) can
 * still see the individual provider messages.
 *
 * H3b: SSRF pre-flight runs BEFORE any provider is dialed, so a private-IP or
 * DNS-to-private URL never burns Firecrawl/ScrapingBee budget and the
 * ScrapeSsrfError hard-stop is live on the production path.
 */
export const MIN_DIRECT_HTML_LENGTH = 512;
const DIRECT_MAX_REDIRECTS = 5;

function looksLikeDirectBotChallenge(html: string): boolean {
  if (isChallengePage(html)) return true;
  if (/just a moment\.\.\./i.test(html) && /cloudflare/i.test(html)) return true;
  if (/geo\.captcha-delivery\.com|datadome/i.test(html) && html.length < 25_000) {
    return true;
  }
  return false;
}

/**
 * Rung 0 ($0, zero Chromium, zero API keys): direct SSRF-safe HTTP fetch with
 * browser-like headers, manual per-hop redirect SSRF validation, bounded body
 * streaming, challenge detection, and minimum HTML content check.
 */
export async function fetchViaDirectHttp(
  targetUrl: string,
  opts: UnlockOpts,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const timeoutMs = Math.min(opts.timeoutMs ?? 20_000, 30_000);
  const minLen = opts.minDirectHtmlLength ?? MIN_DIRECT_HTML_LENGTH;
  const acceptLang =
    opts.languages.length > 0 ? opts.languages.join(',') : 'en-US,en;q=0.9';

  let currentUrl = targetUrl;
  for (let hop = 0; hop <= DIRECT_MAX_REDIRECTS; hop++) {
    const pinnedIp = await assertPublicScrapeUrl(currentUrl, opts.resolveHost);
    const expectedHost = new URL(currentUrl).hostname.replace(/^\[|\]$/g, '');
    const dispatcher =
      fetchImpl === fetch ? createPinnedDispatcher(expectedHost, pinnedIp) : undefined;
    const { controller, done } = await withAbort(timeoutMs);
    let html: string;
    // destroy(), never close(): close() waits for the unread body of a redirect
    // or error response, which hangs the import. The deadline spans the body.
    try {
      const init: RequestInit & { dispatcher?: Agent } = {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'Accept-Language': acceptLang,
          'Upgrade-Insecure-Requests': '1',
          'Sec-Fetch-Dest': 'document',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Site': 'none',
        },
        signal: controller.signal,
        ...(dispatcher ? { dispatcher } : {}),
      };
      const res = await fetchImpl(currentUrl, init);

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers?.get?.('location');
        if (!location) {
          throw new Error(`web-unlocker: direct HTTP redirect ${res.status} without Location`);
        }
        if (hop === DIRECT_MAX_REDIRECTS) {
          throw new Error('web-unlocker: direct HTTP exceeded max redirects');
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      if (!res.ok) {
        throw new Error(`web-unlocker: direct HTTP returned ${res.status}`);
      }

      html = await readScrapeBodyBounded(res, SCRAPE_MAX_BYTES);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error(`web-unlocker: direct HTTP timed out after ${timeoutMs}ms`);
      }
      throw err;
    } finally {
      done();
      await dispatcher?.destroy().catch(() => {});
    }
    if (looksLikeDirectBotChallenge(html)) {
      throw new Error('web-unlocker: direct HTTP hit anti-bot challenge');
    }
    if (html.trim().length < minLen) {
      throw new Error(
        `web-unlocker: direct HTTP returned insufficient HTML (${html.trim().length} < ${minLen} chars)`,
      );
    }
    return html;
  }

  throw new Error('web-unlocker: direct HTTP failed');
}

export async function fetchUnlockedHtml(
  url: string,
  opts: UnlockOpts,
): Promise<string> {
  // Hoisted SSRF guard (H3b): runs before ANY rung dials the network.
  await assertPublicScrapeUrl(url, opts.resolveHost);

  const providers: Array<{ name: string; run: () => Promise<string> }> = [];

  // Rung 0: $0 direct SSRF-safe HTTP fetch (works for most portals with zero Chromium/keys).
  if (!opts.skipDirectHttp) {
    providers.push({
      name: 'direct',
      run: () => fetchViaDirectHttp(url, opts, opts.fetchImpl),
    });
  }

  const fc = process.env.FIRECRAWL_API_KEY;
  if (fc) {
    providers.push({
      name: 'firecrawl',
      run: () => fetchViaFirecrawl(url, fc, opts, opts.fetchImpl),
    });
  }
  const sb = process.env.SCRAPINGBEE_API_KEY;
  if (sb) {
    providers.push({
      name: 'scrapingbee',
      run: () => fetchViaScrapingBee(url, sb, opts, opts.fetchImpl),
    });
  }
  providers.push({
    name: 'browser',
    run: () => (opts.browserImpl ?? fetchViaStealthPlaywright)(url, opts),
  });

  const failures: string[] = [];
  for (const provider of providers) {
    try {
      const html = await provider.run();
      if (html && html.trim().length > 0) {
        if (failures.length > 0) {
          console.warn(
            `[web-unlocker] recovered on ${provider.name} after ${failures.length} failure(s)`,
          );
        }
        return html;
      }
      failures.push(`${provider.name}: empty response`);
    } catch (err) {
      if (err instanceof Error && err.name === 'ScrapeSsrfError') throw err;
      failures.push(
        `${provider.name}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  throw new Error(`web-unlocker: all providers failed — ${failures.join(' | ')}`);
}
