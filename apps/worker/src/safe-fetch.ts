import { isIP, type LookupFunction } from 'node:net';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { Agent, fetch as undiciFetch, type Dispatcher } from 'undici';

// SSRF guard for the worker's photo downloader. Scraped listing photos come
// from arbitrary <img src> on third-party pages (mercadolibre/argenprop/
// properati capture whatever the page contains), so a malicious or compromised
// listing could point a URL at an internal address — the cloud metadata
// endpoint (169.254.169.254), a loopback admin port, or an RFC1918 service.
// We refuse non-http(s) URLs and any URL whose RESOLVED host is a
// private/loopback/link-local/metadata address.
//
// Two layers of defence:
//   1. assertPublicHttpUrl — pre-flight validation: literal hosts are checked
//      directly; names are resolved (all A/AAAA records) and every record must
//      be public. Redirect targets are re-validated per hop (safeImageFetch).
//   2. A connection-time guard — safeImageFetch fetches through an undici
//      dispatcher whose connect lookup re-checks the address actually being
//      dialled. This is what closes the validate→connect TOCTOU window: a
//      low-TTL "DNS rebinding" host that answers public during validation and
//      private at connect time is rejected when the socket is opened, because
//      the connector pins the connection to a validated IP.
//
// Guarantee, stated precisely: every IP the worker actually CONNECTS to (per
// hop) is verified public at the moment of connection, and SNI/Host stay the
// original hostname (TLS to public CDNs is unaffected). Residual limitation:
// pinning happens via the connector's lookup rather than dialling a literal IP,
// so the validated address and the dialled address are the same value but are
// resolved at connect time, not byte-for-byte carried from the pre-flight
// lookup; the guard re-runs isPrivateIp on whatever the connector resolves, so
// a private result is still refused. We do NOT claim immunity to kernel-level
// or out-of-process network interposition.

export class SsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfError';
  }
}

/** Parse "a.b.c.d" → 32-bit int, or null if not a dotted-quad IPv4. */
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
    inRangeV4(n, '127.0.0.0', 8) || // loopback
    inRangeV4(n, '169.254.0.0', 16) || // link-local incl. IMDS
    inRangeV4(n, '172.16.0.0', 12) || // RFC1918
    inRangeV4(n, '192.168.0.0', 16) || // RFC1918
    inRangeV4(n, '100.64.0.0', 10) || // CGNAT (shared address space)
    inRangeV4(n, '192.0.0.0', 24) || // IETF protocol assignments
    inRangeV4(n, '198.18.0.0', 15) || // benchmarking
    inRangeV4(n, '224.0.0.0', 3) // multicast + reserved + broadcast
  );
}

/**
 * Given the IPv6 hextets (after `::` expansion) preceding an embedded IPv4,
 * return the embedded 32-bit IPv4 value. The IPv4 may have been written as a
 * dotted tail (already folded into the last two hextets by the caller) or as
 * two hex hextets. `hi`/`lo` are the final two 16-bit hextets.
 */
function v4FromHextets(hi: number, lo: number): number {
  return (((hi << 16) >>> 0) + lo) >>> 0;
}

/**
 * Parse a (possibly compressed) IPv6 literal into its 8 16-bit hextets.
 * Handles a trailing dotted IPv4 (e.g. ::ffff:127.0.0.1) by folding it into the
 * last two hextets. Returns null if it isn't a syntactically valid IPv6 form we
 * recognise. Input is assumed lowercase and bracket-free.
 */
function ipv6ToHextets(ip: string): number[] | null {
  let s = ip;

  // Fold a trailing dotted-quad IPv4 into two hex hextets.
  const dotted = s.match(/(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const v4 = ipv4ToInt(dotted[2]!);
    if (v4 === null) return null;
    const hi = (v4 >>> 16) & 0xffff;
    const lo = v4 & 0xffff;
    s = `${dotted[1]}${hi.toString(16)}:${lo.toString(16)}`;
  }

  const halves = s.split('::');
  if (halves.length > 2) return null; // more than one "::" is invalid

  const parseGroup = (g: string): number[] | null => {
    if (g === '') return [];
    const out: number[] = [];
    for (const part of g.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
      out.push(parseInt(part, 16));
    }
    return out;
  };

  if (halves.length === 2) {
    const head = parseGroup(halves[0]!);
    const tail = parseGroup(halves[1]!);
    if (head === null || tail === null) return null;
    const fill = 8 - head.length - tail.length;
    if (fill < 0) return null;
    return [...head, ...Array<number>(fill).fill(0), ...tail];
  }

  const groups = parseGroup(s);
  if (groups === null || groups.length !== 8) return null;
  return groups;
}

/**
 * True for any address that must never be the target of an outbound photo
 * fetch: loopback, link-local (incl. the 169.254.169.254 cloud metadata IMDS),
 * RFC1918 private, unspecified, and IPv6 loopback/ULA/unspecified. Also decodes
 * IPv4-mapped (::ffff:0:0/96, in ANY representation) and NAT64 (64:ff9b::/96)
 * addresses and re-checks the embedded IPv4 — so an IPv6 literal can't smuggle
 * a private IPv4 past the guard.
 */
export function isPrivateIp(ip: string): boolean {
  const kind = isIP(ip);

  if (kind === 4) {
    const n = ipv4ToInt(ip);
    if (n === null) return true; // unparseable → treat as unsafe
    return isPrivateV4Int(n);
  }

  if (kind === 6) {
    const lower = ip.toLowerCase();
    const hextets = ipv6ToHextets(lower);

    if (hextets) {
      // IPv4-mapped IPv6: ::ffff:0:0/96 → hextets [0,0,0,0,0,ffff,hi,lo].
      const isMapped =
        hextets[0] === 0 &&
        hextets[1] === 0 &&
        hextets[2] === 0 &&
        hextets[3] === 0 &&
        hextets[4] === 0 &&
        hextets[5] === 0xffff;
      // NAT64 well-known prefix 64:ff9b::/96 → [0x64,0xff9b,0,0,0,0,hi,lo].
      const isNat64 =
        hextets[0] === 0x64 &&
        hextets[1] === 0xff9b &&
        hextets[2] === 0 &&
        hextets[3] === 0 &&
        hextets[4] === 0 &&
        hextets[5] === 0;
      if (isMapped || isNat64) {
        const v4 = v4FromHextets(hextets[6]!, hextets[7]!);
        return isPrivateV4Int(v4);
      }
      // 6to4 2002::/16 carries its IPv4 in the second and third hextets.
      if (hextets[0] === 0x2002) {
        return isPrivateV4Int(v4FromHextets(hextets[1]!, hextets[2]!));
      }
      // ::, ::1 and the deprecated IPv4-compatible ::/96, in any spelling.
      if (hextets.slice(0, 6).every((h) => h === 0)) return true;
    }

    if (lower === '::1' || lower === '::') return true; // loopback / unspecified
    // fc00::/7 (unique local) → first byte 0xfc or 0xfd.
    if (/^f[cd]/.test(lower)) return true;
    // fe80::/10 (link-local) and fec0::/10 (deprecated site-local).
    if (/^fe[89a-f]/.test(lower)) return true;
    if (/^ff/.test(lower)) return true; // multicast
    return false;
  }

  // Not a valid IP literal — caller should resolve the host first. If this is
  // reached with a non-IP it's safest to treat it as unsafe.
  return true;
}

type ResolveHost = (host: string) => Promise<string[]>;

const defaultResolveHost: ResolveHost = async (host) => {
  const records = await lookup(host, { all: true });
  return records.map((r) => r.address);
};

/**
 * Throw SsrfError unless `urlStr` is an http(s) URL whose host resolves only to
 * public IPs. A literal-IP host is checked directly; a name is resolved (all
 * A/AAAA records) and every record must be public.
 */
export async function assertPublicHttpUrl(
  urlStr: string,
  resolveHost: ResolveHost = defaultResolveHost,
): Promise<void> {
  let url: URL;
  try {
    url = new URL(urlStr);
  } catch {
    throw new SsrfError(`invalid URL: ${urlStr}`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SsrfError(`disallowed protocol: ${url.protocol}`);
  }

  // Strip the IPv6 bracket form [::1] → ::1 before classifying.
  const host = url.hostname.replace(/^\[|\]$/g, '');

  // Literal IP host: classify directly (no DNS needed, can't be rebound).
  if (isIP(host)) {
    if (isPrivateIp(host)) {
      throw new SsrfError(`blocked private/literal IP host: ${host}`);
    }
    return;
  }

  // Hostname: resolve and require every resolved address to be public.
  let addrs: string[];
  try {
    addrs = await resolveHost(host);
  } catch {
    throw new SsrfError(`DNS resolution failed for host: ${host}`);
  }
  if (addrs.length === 0) {
    throw new SsrfError(`host did not resolve: ${host}`);
  }
  for (const addr of addrs) {
    if (isPrivateIp(addr)) {
      throw new SsrfError(`host ${host} resolves to private IP ${addr}`);
    }
  }
}

// The shape undici's connector / node's net.connect expect for a custom lookup.
// Aliased to node's LookupFunction so it's structurally assignable to undici's
// Agent `connect.lookup` option without a cast.
export type ConnectionLookup = LookupFunction;

/** Classifier for a single resolved address; default rejects private IPs. */
type AddressClassifier = (addr: string) => boolean;
const defaultIsAllowedAddress: AddressClassifier = (addr) => !isPrivateIp(addr);

/**
 * Wrap a dns.lookup-style resolver so that every address it would hand to the
 * connector is re-checked: any private/loopback/link-local/metadata result is
 * turned into a connection error. This is the connection-time half of the SSRF
 * guard — it runs at connect time (not validation time), closing the rebinding
 * window. SNI/Host are untouched because the hostname is still passed through.
 */
export function createValidatingLookup(
  base: ConnectionLookup = dnsLookup as unknown as ConnectionLookup,
  isAllowed: AddressClassifier = defaultIsAllowedAddress,
): ConnectionLookup {
  return (hostname, options, callback) => {
    // undici's connector calls us with { all: true } and expects an array of
    // { address, family }; node's net.connect uses the (err, address, family)
    // string form. We honour both: validate every candidate, then reply in the
    // shape the caller asked for (so a simple string-returning base resolver
    // still satisfies undici).
    base(hostname, options, (err, address, family) => {
      if (err) {
        callback(err, address, family);
        return;
      }

      const list: LookupAddress[] = Array.isArray(address)
        ? address
        : typeof address === 'string' && address
          ? [{ address, family: family ?? (isIP(address) || 4) }]
          : [];

      for (const a of list) {
        if (!isAllowed(a.address)) {
          const e = new SsrfError(
            `blocked connection to private IP ${a.address} for host ${hostname}`,
          ) as unknown as NodeJS.ErrnoException;
          e.code = 'ESSRFBLOCKED';
          callback(e, '' as unknown as string, undefined);
          return;
        }
      }

      if (options.all) {
        callback(null, list);
      } else {
        const first = list[0];
        callback(null, first ? first.address : (address as string), first?.family);
      }
    });
  };
}

export interface SafeImageFetchOpts {
  fetchImpl?: typeof fetch;
  resolveHost?: ResolveHost;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  maxRedirects?: number;
  /**
   * Override the dns.lookup used by the connection-pinning dispatcher. Defaults
   * to node's dns.lookup. Tests inject this to simulate rebinding.
   */
  connectionLookup?: ConnectionLookup;
  /**
   * Override the per-address allow check used at connect time. Defaults to
   * "not private". Tests use this to permit a loopback test server.
   */
  isAllowedAddress?: AddressClassifier;
}

/**
 * Fetch an image URL with SSRF protection. Two layers:
 *  - Pre-flight: validate protocol + resolved host (assertPublicHttpUrl), and
 *    re-validate every redirect Location (redirects are followed manually so the
 *    runtime can't auto-follow past the guard).
 *  - Connect-time: route the request through an undici dispatcher whose lookup
 *    re-checks the address actually being dialled, pinning the connection to a
 *    validated public IP while leaving SNI/Host as the original hostname.
 * Returns the final 2xx/non-redirect Response.
 */
export async function safeImageFetch(
  urlStr: string,
  opts: SafeImageFetchOpts = {},
): Promise<Response> {
  const fetchImpl = opts.fetchImpl ?? (undiciFetch as unknown as typeof fetch);
  const resolveHost = opts.resolveHost ?? defaultResolveHost;
  const maxRedirects = opts.maxRedirects ?? 5;

  const validatingLookup = createValidatingLookup(
    opts.connectionLookup,
    opts.isAllowedAddress,
  );
  // Pin the connection: undici resolves the host through our validating lookup,
  // so the IP it connects to is one we've classified public. SNI/Host stay the
  // original hostname (we pass the name, not an IP), keeping TLS to https CDNs
  // intact. A custom fetchImpl (used by unit tests) ignores the dispatcher.
  const dispatcher = new Agent({ connect: { lookup: validatingLookup } });

  try {
    let current = urlStr;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      await assertPublicHttpUrl(current, resolveHost);

      let res: Response;
      try {
        res = await fetchImpl(current, {
          redirect: 'manual',
          signal: opts.signal,
          headers: opts.headers,
          // `dispatcher` is an undici extension to RequestInit honoured by
          // node's global fetch. Cast keeps TS's lib.dom RequestInit happy.
          dispatcher,
        } as RequestInit & { dispatcher: Dispatcher });
      } catch (err) {
        // The connect-time guard rejects via the dispatcher's lookup; undici
        // surfaces it as a TypeError("fetch failed") with our SsrfError cause.
        if (
          err instanceof SsrfError ||
          (err instanceof Error &&
            err.cause instanceof Error &&
            (err.cause.name === 'SsrfError' ||
              (err.cause as NodeJS.ErrnoException).code === 'ESSRFBLOCKED'))
        ) {
          throw new SsrfError(
            `blocked connection while fetching ${current}: ${
              (err as Error).cause instanceof Error
                ? ((err as Error).cause as Error).message
                : (err as Error).message
            }`,
          );
        }
        throw err;
      }

      // A redirect status: re-validate the Location and loop instead of letting
      // the runtime auto-follow it (which would skip our SSRF check).
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) return res; // malformed redirect — hand it back as-is
        current = new URL(location, current).toString();
        continue;
      }

      return res;
    }

    throw new SsrfError(`too many redirects (> ${maxRedirects}) for ${urlStr}`);
  } finally {
    // Best-effort cleanup of the per-call dispatcher.
    void dispatcher.close().catch(() => {});
  }
}
