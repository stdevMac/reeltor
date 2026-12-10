import { z } from 'zod';

/**
 * Unicode format characters (zero-width space/joiner, word joiner, soft hyphen,
 * bidi marks, BOM). A copy from a portal page or a WhatsApp message carries
 * them silently, and they are NOT whitespace, so `trim` leaves them in place.
 * One in front of the scheme is enough to make the string look scheme-less to
 * the test below; the prepend then yields `https://<ZWSP>https://…`, which
 * parses, passes `.url()`, and has the host `https`. No listing URL legitimately
 * contains one, so they are dropped everywhere rather than only at the edges.
 */
const FORMAT_CHARS = /\p{Cf}/gu;

/**
 * Prepend https:// ONLY when the input carries no scheme at all. A string that
 * already names a scheme (ftp:, javascript:, data:) must stay intact so the
 * refine below still rejects it — prepending would smuggle it past as
 * `https://ftp://…`. A `://` test is NOT enough: `javascript:alert(1)` has no
 * `//` and would be treated as scheme-less.
 */
export function normalizeInterviewListingUrl(raw: string): string {
  const s = raw.replace(FORMAT_CHARS, '').trim();
  if (s === '') return s;
  return /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
}

/**
 * A listing portal always lives on a dotted host. Requiring one is what stops a
 * mistyped scheme (`https//www.zonaprop…`, no colon) from being normalized into
 * `https://https//www.zonaprop…` and stored as a valid-looking URL whose host is
 * literally `https`. That value is worse than a rejection: it passes `.url()`,
 * gets written to onboarding_listing_url, and then dies in the importer, which
 * consumes the one-shot import claim before discovering the host matches no
 * scraper — so the agent's post-payment auto-import vanishes with no error.
 * An IPv6 literal is the only real dotless host; `new URL` keeps its brackets.
 */
function hasDottedHost(value: string): boolean {
  try {
    const { hostname } = new URL(value);
    return hostname.includes('.') || hostname.startsWith('[');
  } catch {
    return false;
  }
}

/**
 * Bound length + http(s) only: a multi-MB paste or javascript: URI must not
 * pass .url() alone (Zod accepts some non-http schemes). The cap is applied to
 * the NORMALIZED value because that is what gets stored.
 */
const httpUrlSchema = z
  .string()
  .max(2048)
  .url()
  .refine((u) => /^https?:\/\//i.test(u))
  .refine(hasDottedHost);

/**
 * The single rule both sides of the listing step validate against — the client
 * imports it too, so a paste the browser accepts can never fail on the server
 * four steps later. Every failure carries one code so `runInterview` can name
 * the offending field instead of falling through to the generic error; the
 * union that used to wrap the optional/empty cases reported `invalid_union`
 * and swallowed the message.
 */
export const interviewListingUrlSchema = z
  .string()
  .optional()
  .transform((raw) => (raw === undefined ? undefined : normalizeInterviewListingUrl(raw)))
  .refine(
    (value) => value === undefined || value === '' || httpUrlSchema.safeParse(value).success,
    { message: 'invalid_listing_url' },
  );
