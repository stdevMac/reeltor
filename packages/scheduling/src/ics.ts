/**
 * Minimal RFC 5545 writer. Hand-rolled rather than pulled from npm: we emit one
 * VEVENT shape, the spec surface we touch is small, and this keeps the worker
 * image free of another dependency.
 *
 * Everything is emitted in UTC (`...Z`), so no VTIMEZONE component is needed
 * and no calendar client has to agree with us about a tzdb version. Wall-clock
 * correctness lives upstream in expandWeeklyWindows.
 */

/** RFC 5545 3.3.11 TEXT escaping. Backslash first or it double-escapes. */
export function icsEscape(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** URL is a URI value, not TEXT: backslash-escaping would corrupt the link. */
function icsUri(value: string): string {
  return value.replace(/[\r\n]/g, '');
}

/**
 * RFC 5545 3.1 content-line folding at 75 octets, continuation lines start with
 * a space. Counts UTF-8 bytes and breaks between code points, so an accented
 * address stays within the limit and an emoji is never cut in half.
 */
export function foldIcsLine(line: string): string {
  if (Buffer.byteLength(line, 'utf8') <= 75) return line;
  const parts: string[] = [];
  let current = '';
  let octets = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char, 'utf8');
    if (octets + size > 75) {
      parts.push(current);
      current = ' ';
      octets = 1;
    }
    current += char;
    octets += size;
  }
  parts.push(current);
  return parts.join('\r\n');
}

function stamp(d: Date): string {
  return `${d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}`;
}

export interface IcsEvent {
  uid: string;
  startUtc: Date;
  endUtc: Date;
  summary: string;
  description?: string;
  location?: string;
  organizerEmail?: string | null;
  /** Bump on every material change so clients replace rather than duplicate. */
  sequence: number;
  method: 'REQUEST' | 'CANCEL';
  /**
   * Pending holds must be TENTATIVE. A REQUEST with CONFIRMED puts a booked
   * event on the agent's calendar before they approve.
   */
  status?: 'CONFIRMED' | 'TENTATIVE' | 'CANCELLED';
  dtstampUtc?: Date;
  url?: string;
}

export function buildViewingIcs(event: IcsEvent): string {
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Realtor//Viewings//EN',
    'CALSCALE:GREGORIAN',
    `METHOD:${event.method}`,
    'BEGIN:VEVENT',
    `UID:${icsEscape(event.uid)}`,
    `DTSTAMP:${stamp(event.dtstampUtc ?? new Date())}`,
    `DTSTART:${stamp(event.startUtc)}`,
    `DTEND:${stamp(event.endUtc)}`,
    `SEQUENCE:${event.sequence}`,
    `SUMMARY:${icsEscape(event.summary)}`,
  ];
  if (event.description) lines.push(`DESCRIPTION:${icsEscape(event.description)}`);
  if (event.location) lines.push(`LOCATION:${icsEscape(event.location)}`);
  if (event.url) lines.push(`URL:${icsUri(event.url)}`);
  if (event.organizerEmail) {
    lines.push(`ORGANIZER:mailto:${event.organizerEmail}`);
  }
  const status =
    event.status ??
    (event.method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED');
  lines.push(`STATUS:${status}`);
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}

/** Stable UID so an update replaces the same calendar entry. */
export function viewingIcsUid(viewingId: string): string {
  return `viewing-${viewingId}@reeltor`;
}

/** A whole calendar of events for the per-agent subscription feed. */
export function buildAgentFeedIcs(
  events: Omit<IcsEvent, 'method' | 'sequence'>[],
  opts: { name: string },
): string {
  const head = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Realtor//Viewings//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsEscape(opts.name)}`,
    // Ask subscribers to poll hourly; most clients honour this loosely.
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ];
  const body = events.flatMap((e) => {
    const single = buildViewingIcs({ ...e, method: 'REQUEST', sequence: 0 });
    const inner = single.split('\r\n');
    const start = inner.indexOf('BEGIN:VEVENT');
    const end = inner.indexOf('END:VEVENT');
    return inner.slice(start, end + 1);
  });
  return `${[...head, ...body, 'END:VCALENDAR'].join('\r\n')}\r\n`;
}
