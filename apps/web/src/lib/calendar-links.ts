/**
 * Browser-safe calendar link and RFC 5545 `.ics` helpers for public viewing
 * confirmations and manage-viewing pages.
 */

export interface CalendarEventInput {
  title: string;
  startAtIso: string;
  endAtIso: string;
  details?: string | null;
  location?: string | null;
  uid?: string | null;
  url?: string | null;
}

function formatUtcStamp(isoOrDate: string | Date): string {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid date for calendar link: ${String(isoOrDate)}`);
  }
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function icsEscape(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

/** Fold at 75 octets between code points: a split emoji is a lone surrogate,
 *  and encodeURIComponent throws on those. */
function foldIcsLine(line: string): string {
  const octets = (value: string) => new TextEncoder().encode(value).length;
  const parts: string[] = [];
  let current = '';
  let size = 0;
  for (const char of line) {
    const charSize = octets(char);
    if (size + charSize > 75) {
      parts.push(current);
      current = ' ';
      size = 1;
    }
    current += char;
    size += charSize;
  }
  parts.push(current);
  return parts.join('\r\n');
}

/**
 * Build a Google Calendar "Add Event" URL for a scheduled viewing.
 */
export function buildGoogleCalendarUrl(input: CalendarEventInput): string {
  const dates = `${formatUtcStamp(input.startAtIso)}/${formatUtcStamp(input.endAtIso)}`;
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: input.title,
    dates,
  });
  if (input.details?.trim()) {
    params.set('details', input.details.trim());
  }
  if (input.location?.trim()) {
    params.set('location', input.location.trim());
  }
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/**
 * Build an RFC 5545 VCALENDAR string for a scheduled viewing.
 */
export function buildIcsContent(
  input: CalendarEventInput & { dtstampIso?: string },
): string {
  const startStamp = formatUtcStamp(input.startAtIso);
  const endStamp = formatUtcStamp(input.endAtIso);
  const dtstamp = formatUtcStamp(input.dtstampIso ?? new Date());
  const uid = input.uid?.trim() || `viewing-${startStamp}@calendar`;

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Property Viewing//Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${icsEscape(uid)}`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART:${startStamp}`,
    `DTEND:${endStamp}`,
    `SUMMARY:${icsEscape(input.title)}`,
  ];

  if (input.details?.trim()) {
    lines.push(`DESCRIPTION:${icsEscape(input.details.trim())}`);
  }
  if (input.location?.trim()) {
    lines.push(`LOCATION:${icsEscape(input.location.trim())}`);
  }
  if (input.url?.trim()) {
    lines.push(`URL:${icsEscape(input.url.trim())}`);
  }

  lines.push('END:VEVENT', 'END:VCALENDAR');
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}

/**
 * Encode an `.ics` string (or event descriptor) into a downloadable `data:` URI.
 */
export function buildIcsDataUri(
  input: string | (CalendarEventInput & { dtstampIso?: string }),
): string {
  const content = typeof input === 'string' ? input : buildIcsContent(input);
  return `data:text/calendar;charset=utf-8,${encodeURIComponent(content)}`;
}
