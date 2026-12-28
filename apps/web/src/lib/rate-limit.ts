import { isIP } from 'node:net';
import IORedis from 'ioredis';
import { env } from '@/env';
import { waitForRedisReady } from '@/lib/redis-ready';

// Lightweight per-key rate limiter built on Redis INCR + EXPIRE.
//
// Why not a sliding window or token bucket?
//   - INCR is already O(1), atomic, and gives the request count for free.
//   - For abuse-protection (not fine-grained QoS) a fixed window is enough:
//     the worst case is 2× the limit across the window boundary, which is
//     still well under "denial of service" thresholds.
//   - We deliberately don't introduce upstash/ratelimit as a dep — the local
//     ioredis client is already on the critical path.
//
// Pass a stable `key` (e.g. "contact:<ip>:<slug>") and the limit/window.
// `true` means the request is allowed; `false` means it should be rejected.

let _client: IORedis | null = null;

function getClient(): IORedis {
  if (!_client) {
    // Rate-limiting must FAIL FAST, never block a request. If Redis is
    // unreachable (e.g. a local `pnpm dev` with no Redis, or an infra blip),
    // the command must ERROR promptly so checkRateLimit's catch can fail open.
    //
    // The previous `{ maxRetriesPerRequest: null }` did the opposite: with the
    // offline queue on, commands issued while disconnected sit queued FOREVER,
    // so the route hangs until the browser times out — surfacing to the user
    // as a generic request failure. These options make a disconnected client
    // reject immediately (enableOfflineQueue: false) and cap connect/command
    // latency, so "fail open" actually kicks in within ~1s.
    _client = new IORedis(env.REDIS_URL, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 1000,
      commandTimeout: 1000,
      retryStrategy: (times) => Math.min(times * 200, 5000),
    });
    // Without an 'error' listener ioredis prints "Unhandled error event" on
    // every reconnect attempt while Redis is down. We intentionally fail open
    // in checkRateLimit, so these are expected — swallow the noise.
    _client.on('error', () => {});
  }
  return _client;
}

export interface RateLimitResult {
  allowed: boolean;
  // Current count after this request (or the count without incrementing when
  // allowed=false). Useful for surfacing "you have X tries left" if we ever
  // want to add that copy.
  count: number;
  // Seconds until the window resets.
  retryAfter: number;
}

// Fail-open is the right default during a Redis outage — locking every user
// out is worse than briefly losing the limiter. But a BLANKET fail-open also
// removes the only ceiling on paid AI spend: a single attacker hammering one
// agent's listing-chat (each turn debits the agent's credits) could drain a
// whole balance in seconds while Redis is down, silently. So we keep failing
// open for normal traffic, but track per-KEY fail-open bursts in process
// memory and DENY a key that floods far past any human rate — abuse targets a
// single key, whereas a genuine outage spreads fail-opens across many keys, so
// legitimate users are unaffected. (Single-VPS deploy → one process → this
// in-memory map is authoritative.)
const FAIL_OPEN_BURST_WINDOW_MS = 60_000;
// 30 fail-opens against ONE key inside 60s is well above any real per-agent /
// per-IP cadence (listing-chat's own ceiling is 120/HOUR) yet trips fast on a
// flood. Above this we deny that key until its window decays.
// SEC-06: listing-chat / viewing-book use a lower burst (5) and fail closed.
const FAIL_OPEN_BURST_LIMIT = 30;
const FAIL_CLOSED_BURST_LIMIT = 5;
const FAIL_OPEN_WARN_THROTTLE_MS = 10_000;
// Safety valve so a long outage spraying unique keys can't grow the map without
// bound — fail-open hits are ephemeral, so clearing just resets the burst count.
const FAIL_OPEN_MAP_MAX_KEYS = 5_000;

const failOpenHits = new Map<string, number[]>();
let lastFailOpenWarnAt = 0;

/**
 * SEC-06: keys that debit credits, burn LLM COGS, or occupy calendar slots
 * fail closed on Redis outage (with a small process-local burst ceiling).
 * - listing-chat / viewing-book: agent credit + calendar
 * - concierge: public sales assistant COGS (OpenRouter)
 * - touchup / voice-process / classify / ops-assistant: paid AI COGS
 * - listing-video / videos-post / listing-video-preview: Veo spend path
 * - first-touch / wa-send: outbound WhatsApp credit / provider path
 * - video-events: public write path that can inflate view counts / DB rows
 */
export function isFailClosedRateLimitKey(key: string): boolean {
  return (
    key.startsWith('listing-chat') ||
    key.startsWith('viewing-book') ||
    key.startsWith('concierge') ||
    key.startsWith('touchup:') ||
    key.startsWith('voice-process:') ||
    key.startsWith('classify:') ||
    key.startsWith('ops-assistant:') ||
    key.startsWith('listing-video:') ||
    key.startsWith('listing-video-preview:') ||
    key.startsWith('videos-post:') ||
    key.startsWith('first-touch:') ||
    key.startsWith('wa-send:') ||
    key.startsWith('video-events:') ||
    // Auth endpoints must fail closed so a Redis outage cannot bypass brute-force protection.
    key.startsWith('auth:login:') ||
    key.startsWith('auth:register:') ||
    key.startsWith('auth:magic:') ||
    key.startsWith('auth:setup:') ||
    // Public proof/grader burn OpenRouter + scrape COGS with no credit ledger;
    // fail-open on Redis would let anonymous traffic burn provider budget.
    key.startsWith('proof-session:') ||
    key.startsWith('proof-chat:') ||
    key.startsWith('grader:')
  );
}

export async function checkRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  try {
    const redis = getClient();
    await waitForRedisReady(redis);
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, windowSeconds);
    }
    const ttl = await redis.ttl(key);
    // INCR and EXPIRE are separate commands: if the EXPIRE was lost, the counter
    // has no TTL and would block this key forever. Re-arm the window.
    if (ttl === -1) {
      await redis.expire(key, windowSeconds);
    }
    return {
      allowed: count <= limit,
      count,
      retryAfter: ttl > 0 ? ttl : windowSeconds,
    };
  } catch {
    return failOpen(key, windowSeconds);
  }
}

/**
 * BILL-04: acquire a short-lived exclusive lock via Redis SET NX EX.
 * Returns true if this caller holds the lock; false if another holder exists
 * or Redis is unavailable (fail closed for money paths that use this).
 */
export async function tryAcquireLock(
  key: string,
  ttlSeconds: number,
): Promise<boolean> {
  try {
    const redis = getClient();
    await waitForRedisReady(redis);
    const result = await redis.set(key, '1', 'EX', ttlSeconds, 'NX');
    return result === 'OK';
  } catch {
    // Fail closed for checkout concurrency: better a 429 than a double sub.
    console.warn('[rate-limit] Redis unavailable — lock acquire failed closed', {
      key,
    });
    return false;
  }
}

const localReplayClaims = new Map<string, number>();
const LOCAL_REPLAY_MAX_ENTRIES = 10_000;

/**
 * Atomically claim a single-use token (ALTCHA solution hash, upload intent token,
 * etc.) via Redis `SET key 1 EX ttlSeconds NX`.
 * - Returns `true` on the FIRST claim, `false` on any replay.
 * - Fails CLOSED in production if Redis is unavailable.
 * - In non-production (dev/test) falls back to a bounded in-memory TTL map when
 *   Redis is unreachable so replay rejection still works in hermetic tests.
 */
export async function claimSingleUseToken(
  key: string,
  ttlSeconds: number,
): Promise<boolean> {
  try {
    const redis = getClient();
    await waitForRedisReady(redis);
    const result = await redis.set(key, '1', 'EX', ttlSeconds, 'NX');
    return result === 'OK';
  } catch {
    if (process.env.NODE_ENV === 'production') {
      console.warn(
        '[rate-limit] Redis unavailable — single-use token claim failed closed',
        { key },
      );
      return false;
    }
    const now = Date.now();
    if (localReplayClaims.size > LOCAL_REPLAY_MAX_ENTRIES) {
      for (const [k, exp] of localReplayClaims.entries()) {
        if (exp <= now) localReplayClaims.delete(k);
      }
      if (localReplayClaims.size > LOCAL_REPLAY_MAX_ENTRIES) {
        localReplayClaims.clear();
      }
    }
    const existingExp = localReplayClaims.get(key);
    if (existingExp !== undefined && existingExp > now) {
      return false;
    }
    localReplayClaims.set(key, now + ttlSeconds * 1000);
    return true;
  }
}

export function __resetLocalReplayClaimsForTests(): void {
  localReplayClaims.clear();
}

function failOpen(key: string, windowSeconds: number): RateLimitResult {
  const now = Date.now();
  if (failOpenHits.size > FAIL_OPEN_MAP_MAX_KEYS) failOpenHits.clear();
  const hits = (failOpenHits.get(key) ?? []).filter(
    (t) => now - t < FAIL_OPEN_BURST_WINDOW_MS,
  );
  hits.push(now);
  failOpenHits.set(key, hits);

  const failClosed = isFailClosedRateLimitKey(key);
  const burstLimit = failClosed ? FAIL_CLOSED_BURST_LIMIT : FAIL_OPEN_BURST_LIMIT;

  // Make the fail-open visible (throttled so an outage doesn't flood logs) —
  // ops needs to correlate a credit-balance complaint with a Redis incident.
  if (now - lastFailOpenWarnAt > FAIL_OPEN_WARN_THROTTLE_MS) {
    lastFailOpenWarnAt = now;
    console.warn(
      failClosed
        ? '[rate-limit] Redis unavailable — fail-closed key (paid/public)'
        : '[rate-limit] Redis unavailable — failing open',
      {
        key,
        recentFailOpensForKey: hits.length,
        failClosed,
      },
    );
  }

  // SEC-06: listing-chat / viewing-book fail closed while Redis is down (or
  // after a tiny reconnect burst). Other keys keep fail-open + burst ceiling.
  if (failClosed || hits.length > burstLimit) {
    if (hits.length > burstLimit) {
      // One key flooding while the limiter is blind: deny it to protect paid
      // spend. Other keys still fail open, so a real outage doesn't lock users out.
      console.error('[rate-limit] fail-open burst ceiling hit — denying key', {
        key,
        recentFailOpensForKey: hits.length,
        failClosed,
      });
    }
    return { allowed: false, count: hits.length, retryAfter: windowSeconds };
  }

  return { allowed: true, count: 0, retryAfter: windowSeconds };
}

// Client-IP extraction for rate-limit keying — never trust this for
// authorization.
//
// PROXY CONTRACT: our prod reverse proxy is an external nginx that sets
//   proxy_set_header X-Real-IP        $remote_addr;            (clean — the
//                                                               peer's IP)
//   proxy_set_header X-Forwarded-For  $proxy_add_x_forwarded_for;  (APPENDS)
// Because XFF is *appended*, its LEFTMOST entry is whatever the client sent —
// fully attacker-controlled. Keying the limiter off `xff.split(',')[0]` let an
// attacker rotate that value per request and bypass every per-IP ceiling
// (listing-chat, viewing-book, video-events, funnel/track). So:
//   1. Prefer X-Real-IP — the edge MUST set it to the real peer ($remote_addr).
//   2. Fall back to the RIGHTMOST XFF entry (closest to our proxy, the least
//      client-controllable hop) when X-Real-IP is absent.
//   3. Fall back to 'unknown' (dev / no proxy) so the function never throws.
//
// SECURITY — PROD EDGE IS CADDY (host network mode), NOT nginx.
//
// Caddy (templates/Caddyfile.tftpl) sets:
//   - trusted_proxies = Cloudflare published ranges
//   - client_ip_headers = CF-Connecting-IP, X-Forwarded-For
//   - header_up X-Real-IP {client_ip}  (edge-owned; overwrites client spoof)
//   - header_up -X-Forwarded-For       (strip inbound XFF)
//
// Therefore X-Real-IP is the canonical edge-owned client address when present.
// CF-Connecting-IP is accepted only as a secondary signal for environments
// that terminate TLS at Cloudflare but have not yet rewritten X-Real-IP —
// never prefer a client-spoofable leftmost XFF entry.
//
// Direct origin requests (no trusted proxy) yield client_ip = remote peer, so
// a spoofed CF-Connecting-IP from a non-CF peer is ignored by Caddy and never
// lands in X-Real-IP. App-side we still prefer X-Real-IP over CF-Connecting-IP.
/**
 * One IPv6 customer owns a whole /64, so counting single addresses would give
 * them endless fresh limits. IPv4 stays as it is, also when written as IPv6.
 */
export function rateLimitAddress(ip: string): string {
  const address = ip.replace(/^\[|\]$/g, '').split('%')[0]!.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address);
  if (mapped) return mapped[1]!;
  if (isIP(address) !== 6) return ip;
  const [head = '', tail] = address.split('::');
  const groups = head ? head.split(':') : [];
  if (tail !== undefined) {
    const last = tail ? tail.split(':') : [];
    // A trailing dotted IPv4 part takes the place of two groups.
    const width = last.length + (last.at(-1)?.includes('.') ? 1 : 0);
    while (groups.length + width < 8) groups.push('0');
    groups.push(...last);
  }
  const prefix = groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16));
  return `${prefix.join(':')}::/64`;
}

export function clientIpFromHeaders(headers: Headers): string {
  return rateLimitAddress(readClientIp(headers));
}

function readClientIp(headers: Headers): string {
  const realIp = headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;

  // Secondary: CF-Connecting-IP when the edge did not rewrite X-Real-IP.
  // Only trustworthy if the immediate peer is Cloudflare (enforced at Caddy
  // trusted_proxies / SG). App cannot re-validate peer ranges here.
  const cfIp = headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp;

  const xff = headers.get('x-forwarded-for');
  if (xff) {
    const parts = xff
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    // Rightmost = closest to our proxy; leftmost is client-spoofable.
    const rightmost = parts[parts.length - 1];
    if (rightmost) return rightmost;
  }

  return 'unknown';
}
