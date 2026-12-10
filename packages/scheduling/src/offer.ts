import type { Slot } from './expand';

/**
 * Formats up to 3 available slots as a numbered list for WhatsApp.
 * Dates are rendered in the agent's timezone and locale.
 */
export function formatSlotOffer(
  slots: Slot[],
  opts: { timezone: string; locale: string },
): string {
  const top = slots.slice(0, 3);
  const fmt = (d: Date) =>
    new Intl.DateTimeFormat(opts.locale, {
      timeZone: opts.timezone,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d);
  const lines = top.map((s, i) => `${i + 1}. ${fmt(s.startUtc)}`);
  return lines.join('\n');
}

/**
 * Parses a buyer reply into a 0-based slot index, or null if it isn't a
 * clean numeric pick within the offered range.
 */
export function parseSlotChoice(text: string, offered: number): number | null {
  // Clean pick only: a bare 1–99 with optional "." / ")". "2 ambientes?" and
  // "3pm mejor" must not book a pending numbered offer.
  const m = text
    .trim()
    .match(
      /^(?:(?:el|la|la\s+opci[oó]n|opci[oó]n|option|nro|n[oº°]|#)\s*)?([1-9][0-9]?)\s*[.)]?\s*(?:por favor|please)?\s*$/i,
    );
  if (!m) return null;
  const n = Number(m[1]);
  if (n < 1 || n > offered) return null;
  return n - 1;
}
