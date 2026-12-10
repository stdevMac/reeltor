/**
 * Provider-agnostic calendar seam.
 *
 * Google is the first implementation. Outlook (Microsoft Graph) and CalDAV are
 * expected to follow, and the only thing either needs is a new file exporting a
 * CalendarProvider plus one entry in CALENDAR_PROVIDERS. Nothing outside this
 * folder may import a provider module directly: call getCalendarProvider(id).
 */

export interface BusyInterval {
  startUtc: Date;
  endUtc: Date;
}

export interface CalendarTokens {
  accessToken: string;
  refreshToken: string | null;
  /** Absolute expiry; callers refresh when this is within a minute of now. */
  expiresAt: Date | null;
}

export interface CalendarEventInput {
  externalEventId: string | null;
  summary: string;
  description?: string;
  location?: string;
  startUtc: Date;
  endUtc: Date;
  /** Our stable id, written into the provider so a re-sync can recognise it. */
  sourceId: string;
}

export interface CalendarProvider {
  readonly id: string;
  /** OAuth scopes this provider needs for busy-read plus event-write. */
  readonly scopes: string[];
  /** Exchange an authorization code for tokens. */
  exchangeCode(args: {
    code: string;
    redirectUri: string;
  }): Promise<CalendarTokens & { accountEmail: string | null }>;
  /** Refresh an expired access token. Returns null when the grant is revoked. */
  refresh(refreshToken: string): Promise<CalendarTokens | null>;
  /** Busy intervals in [from, to). MUST NOT return event titles or attendees. */
  listBusy(args: {
    tokens: CalendarTokens;
    calendarId: string;
    fromUtc: Date;
    toUtc: Date;
  }): Promise<BusyInterval[]>;
  /** Create or update one event; returns the provider event id. */
  upsertEvent(args: {
    tokens: CalendarTokens;
    calendarId: string;
    event: CalendarEventInput;
  }): Promise<string>;
  /** Delete an event. A missing event is NOT an error. */
  deleteEvent(args: {
    tokens: CalendarTokens;
    calendarId: string;
    externalEventId: string;
  }): Promise<void>;
}

const REGISTRY = new Map<string, CalendarProvider>();

export function registerCalendarProvider(p: CalendarProvider): void {
  REGISTRY.set(p.id, p);
}

export function getCalendarProvider(id: string): CalendarProvider | undefined {
  return REGISTRY.get(id);
}

export function isCalendarProviderId(id: string): boolean {
  return REGISTRY.has(id);
}

/** Snapshot of registered providers, for UI listing. */
export const CALENDAR_PROVIDERS: { id: string }[] = [];

export function refreshProviderCatalog(): void {
  CALENDAR_PROVIDERS.length = 0;
  for (const id of REGISTRY.keys()) CALENDAR_PROVIDERS.push({ id });
}

/**
 * Normalize provider busy output: sort, drop empty/inverted intervals, and
 * merge anything overlapping or touching. filterOpenSlots does a linear scan
 * per slot, so a merged list keeps that cheap and makes the result stable.
 */
export function mergeBusyIntervals(intervals: BusyInterval[]): BusyInterval[] {
  const valid = intervals
    .filter((i) => i.endUtc.getTime() > i.startUtc.getTime())
    .sort((a, b) => a.startUtc.getTime() - b.startUtc.getTime());
  const out: BusyInterval[] = [];
  for (const i of valid) {
    const last = out[out.length - 1];
    if (last && i.startUtc.getTime() <= last.endUtc.getTime()) {
      if (i.endUtc.getTime() > last.endUtc.getTime()) last.endUtc = i.endUtc;
      continue;
    }
    out.push({ startUtc: i.startUtc, endUtc: i.endUtc });
  }
  return out;
}
