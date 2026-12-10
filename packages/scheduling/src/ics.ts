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
    .replace(/\r?\n/g, '\\n');
}

/** RFC 5545 3.1 content-line folding at 75 octets, continuation lines start with a space. */
export function foldIcsLine(line: string): string {
  if (line.length <= 75) return line;
  const parts: string[] = [line.slice(0, 75)];
  let rest = line.slice(75);
  while (rest.length > 74) {
    parts.push(` ${rest.slice(0, 74)}`);
    rest = rest.slice(74);
  }
  if (rest.length > 0) parts.push(` ${rest}`);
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
  if (event.url) lines.push(`URL:${icsEscape(event.url)}`);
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
