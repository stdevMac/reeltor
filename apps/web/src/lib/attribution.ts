/**
 * First-touch channel attribution.
 *
 * Written by the middleware into an httpOnly cookie, read once at createUser
 * and persisted to signup_attribution. FIRST touch wins (unlike ref_code, which
 * is last-touch by design for referral fairness): the question this answers is
 * "which channel discovered this customer", and a later direct visit must not
 * erase the Instagram reel that produced them.
 *
 * Market-agnostic by construction: nothing here knows about a country, a
 * currency or a portal. It records whatever source string the link carried.
 */

export const ATTRIBUTION_COOKIE = 'rt_attr';
export const ATTRIBUTION_MAX_AGE_S = 60 * 60 * 24 * 90;

const MAX_FIELD = 64;
const MAX_PATH = 128;

export interface Attribution {
  source?: string;
  medium?: string;
  campaign?: string;
  content?: string;
  term?: string;
  referrerHost?: string;
  landingPath?: string;
  /** ISO instant of the first touch. */
  at: string;
}

function clean(value: string | null | undefined, max = MAX_FIELD): string | undefined {
  if (!value) return undefined;
  // Strip control chars, semicolons and quotes so the value is cookie-safe and
  // cannot be used to smuggle attributes.
  const stripped = value.replace(/[\u0000-\u001F\u007F;"'\\]/g, '').trim();
  if (!stripped) return undefined;
  return stripped.slice(0, max);
}

export function parseAttribution(url: URL, referrer: string | null): Attribution | null {
  const q = url.searchParams;
  const out: Attribution = { at: new Date().toISOString() };

  out.source = clean(q.get('utm_source'));
  out.medium = clean(q.get('utm_medium'));
  out.campaign = clean(q.get('utm_campaign'));
  out.content = clean(q.get('utm_content'));
  out.term = clean(q.get('utm_term'));

  // demo-cta-config.ts emits ?via=demo-web. Nothing read it until now.
  const via = clean(q.get('via'));
  if (via && !out.source) {
    out.source = via;
    out.medium ??= 'product';
  }

  // ?ref= is the referral program's code. captureRef still owns the reward
  // cookie; here it only classifies the channel.
  const ref = clean(q.get('ref'), 16);
  if (ref && !out.source) {
    out.source = ref;
    out.medium ??= 'referral';
  }

  if (referrer) {
    try {
      const host = new URL(referrer).hostname.toLowerCase();
      if (host && host !== url.hostname.toLowerCase()) {
        out.referrerHost = clean(host);
        out.medium ??= 'referral';
      }
    } catch {
      /* malformed referrer: ignore */
    }
  }

  const hasSignal =
    out.source || out.medium || out.campaign || out.content || out.term || out.referrerHost;
  if (!hasSignal) return null;

  out.landingPath = clean(url.pathname, MAX_PATH);
  return out;
}

export function serializeAttribution(a: Attribution): string {
  return Buffer.from(JSON.stringify(a), 'utf8').toString('base64url');
}

export function deserializeAttribution(raw: string | null | undefined): Attribution | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Attribution;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.at !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}
