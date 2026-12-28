// HOT / WARM / COLD classification driven by the last-message timestamp on a
// lead. Drives the temperature pill on /app/leads. Pulled into its own
// module so the boundary math (2d / 14d) is testable in isolation.

export type LeadTemperature = 'hot' | 'warm' | 'cold';

export const HOT_THRESHOLD_MS = 2 * 24 * 60 * 60 * 1000;
export const WARM_THRESHOLD_MS = 14 * 24 * 60 * 60 * 1000;

export function leadTemperature(
  lastMessageAt: Date | string | null | undefined,
  now: Date = new Date(),
): LeadTemperature {
  if (!lastMessageAt) return 'cold';
  const ts =
    typeof lastMessageAt === 'string'
      ? new Date(lastMessageAt).getTime()
      : lastMessageAt.getTime();
  if (!Number.isFinite(ts)) return 'cold';
  const ageMs = now.getTime() - ts;
  if (ageMs <= HOT_THRESHOLD_MS) return 'hot';
  if (ageMs <= WARM_THRESHOLD_MS) return 'warm';
  return 'cold';
}

// Compact, human-relative "time-ago" formatter using Intl.RelativeTimeFormat.
// Returns a short string like "2h ago" / "hace 3 d" / "há 5 d". Locale is
// the caller's responsibility — same locale the page renders in.
export function timeAgo(
  lastMessageAt: Date | string | null | undefined,
  locale: string,
  now: Date = new Date(),
): string | null {
  if (!lastMessageAt) return null;
  const ts =
    typeof lastMessageAt === 'string'
      ? new Date(lastMessageAt).getTime()
      : lastMessageAt.getTime();
  if (!Number.isFinite(ts)) return null;
  const diffMs = ts - now.getTime();
  const rtf = new Intl.RelativeTimeFormat(locale, {
    numeric: 'auto',
    style: 'short',
  });
  const absMs = Math.abs(diffMs);
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (absMs < hour) {
    return rtf.format(Math.round(diffMs / minute), 'minute');
  }
  if (absMs < day) {
    return rtf.format(Math.round(diffMs / hour), 'hour');
  }
  if (absMs < 30 * day) {
    return rtf.format(Math.round(diffMs / day), 'day');
  }
  return rtf.format(Math.round(diffMs / (30 * day)), 'month');
}

// Minimal phone formatter for display when a lead has no name. Strips the
// `whatsapp` JID suffix and prepends a `+` so it reads as an international
// number. Returns null when the input doesn't look like a JID.
export function formatPrefsPhone(phone: unknown): string | null {
  if (typeof phone !== 'string') return null;
  const digits = phone.replace(/\D/g, '');
  if (!/^\d{6,15}$/.test(digits)) return null;
  return '+' + digits;
}

export function formatBuyerPhone(buyerJid: string): string | null {
  if (buyerJid.startsWith('web:')) return null;
  if (/@bsuid\.(kapso|meta)$/.test(buyerJid)) return null;
  const local = buyerJid.split('@')[0] ?? '';
  const withoutDevice = local.split(':')[0] ?? '';
  const digits = withoutDevice.replace(/\D/g, '');
  if (!/^\d{6,15}$/.test(digits)) return null;
  return '+' + digits;
}

// Pick the best human label for a buyer in an inbox row / activity card.
// Resolution order (UX-REVIEW-2026-05-23 M4):
//   1. `buyerName` if the buyer gave one — public contact form captures
//      this on /u/<slug>; WhatsApp ingest fills it from the WA contact
//      card. Always preferred over any computed label.
//   2. International phone (`+5491166778899`) for WhatsApp JIDs — derived
//      from the digits before `@s.whatsapp.net`.
//   3. `waFallback` ("WhatsApp contact") for Meta BSUID JIDs without a name
//      (`@bsuid.kapso`) — never "Web visitor".
//   4. `webFallback` ("Web visitor") for `web:` JIDs without a name. The
//      raw seed identifier (`web:seed_buyer_priya`) is never user-facing.
//   5. webFallback for unnamed web: sessions AND any unrecognized JID
//      (@lid, leftover tokens). Never render a raw JID or `web:` id.
export function formatBuyerLabel({
  buyerJid,
  buyerName,
  webFallback,
  waFallback,
}: {
  buyerJid: string;
  buyerName?: string | null;
  webFallback: string;
  /** Label when the thread is BSUID-only (no phone / no name). */
  waFallback?: string;
}): string {
  const trimmed = buyerName?.trim();
  if (trimmed) return trimmed;
  const phone = formatBuyerPhone(buyerJid);
  if (phone) return phone;
  if (/@bsuid\.(kapso|meta)$/.test(buyerJid)) {
    return waFallback?.trim() || webFallback;
  }
  return webFallback;
}
