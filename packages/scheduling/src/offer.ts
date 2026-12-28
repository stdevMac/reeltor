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
  const lines = top.map((s, i) => `${i + 1}. ${formatVisitTime(s.startUtc, opts)}`);
  return lines.join('\n');
}

export function formatVisitTime(
  time: Date,
  opts: { timezone: string; locale: string },
): string {
  return new Intl.DateTimeFormat(opts.locale, {
    timeZone: opts.timezone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(time);
}
