import { describe, expect, it } from 'vitest';
import {
  buildGoogleCalendarUrl,
  buildIcsContent,
  buildIcsDataUri,
} from './calendar-links';

describe('calendar-links', () => {
  const sampleEvent = {
    title: 'Property viewing — Av. Libertador 1200',
    startAtIso: '2026-06-08T17:00:00.000Z',
    endAtIso: '2026-06-08T17:30:00.000Z',
    details: 'Confirmed with agent, bring ID.\nFloor 4, Unit B',
    location: 'Palermo, Buenos Aires',
    uid: 'viewing-123@calendar',
    url: 'https://example.com/en/p/palermo-loft',
  };

  it('builds a Google Calendar template URL with UTC timestamps', () => {
    const href = buildGoogleCalendarUrl(sampleEvent);
    const parsed = new URL(href);
    expect(parsed.origin + parsed.pathname).toBe(
      'https://calendar.google.com/calendar/render',
    );
    expect(parsed.searchParams.get('action')).toBe('TEMPLATE');
    expect(parsed.searchParams.get('text')).toBe(sampleEvent.title);
    expect(parsed.searchParams.get('dates')).toBe(
      '20260608T170000Z/20260608T173000Z',
    );
    expect(parsed.searchParams.get('details')).toBe(sampleEvent.details);
    expect(parsed.searchParams.get('location')).toBe(sampleEvent.location);
  });

  it('omits empty details and location from Google Calendar URL', () => {
    const href = buildGoogleCalendarUrl({
      title: 'Viewing',
      startAtIso: '2026-06-08T17:00:00Z',
      endAtIso: '2026-06-08T17:30:00Z',
      details: '   ',
      location: null,
    });
    const parsed = new URL(href);
    expect(parsed.searchParams.has('details')).toBe(false);
    expect(parsed.searchParams.has('location')).toBe(false);
  });

  it('builds RFC 5545 compliant ICS content with escaped text and CRLF endings', () => {
    const ics = buildIcsContent({
      ...sampleEvent,
      dtstampIso: '2026-06-01T12:00:00Z',
    });
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics.endsWith('\r\nEND:VCALENDAR\r\n')).toBe(true);
    expect(ics).toContain('UID:viewing-123@calendar\r\n');
    expect(ics).toContain('DTSTAMP:20260601T120000Z\r\n');
    expect(ics).toContain('DTSTART:20260608T170000Z\r\n');
    expect(ics).toContain('DTEND:20260608T173000Z\r\n');
    expect(ics).toContain('DESCRIPTION:Confirmed with agent\\, bring ID.\\nFloor 4\\, Unit B\r\n');
    expect(ics).toContain('LOCATION:Palermo\\, Buenos Aires\r\n');
  });

  it('encodes an ICS data URI from either raw ICS string or event input', () => {
    const ics = buildIcsContent({
      title: 'Viewing',
      startAtIso: '2026-06-08T17:00:00Z',
      endAtIso: '2026-06-08T17:30:00Z',
      dtstampIso: '2026-06-01T12:00:00Z',
    });
    const fromString = buildIcsDataUri(ics);
    const fromInput = buildIcsDataUri({
      title: 'Viewing',
      startAtIso: '2026-06-08T17:00:00Z',
      endAtIso: '2026-06-08T17:30:00Z',
      dtstampIso: '2026-06-01T12:00:00Z',
    });
    expect(fromString.startsWith('data:text/calendar;charset=utf-8,')).toBe(true);
    expect(fromInput).toBe(fromString);
    expect(decodeURIComponent(fromString.split(',')[1]!)).toBe(ics);
  });

  it('throws on invalid dates', () => {
    expect(() =>
      buildGoogleCalendarUrl({
        title: 'Viewing',
        startAtIso: 'not-a-date',
        endAtIso: '2026-06-08T17:30:00Z',
      }),
    ).toThrow();
  });

  it('folds long lines without splitting an emoji, so the data URI can be encoded', () => {
    // "SUMMARY:" is 8 chars; this puts the emoji's surrogate pair across column 75.
    const title = `${'a'.repeat(66)}\u{1F3E1} casa con jardín`;
    const input = {
      title,
      startAtIso: '2026-06-08T17:00:00Z',
      endAtIso: '2026-06-08T17:30:00Z',
    };
    const uri = buildIcsDataUri(input);
    const ics = decodeURIComponent(uri.split(',')[1]!);
    expect(ics.replace(/\r\n /g, '')).toContain(`SUMMARY:${title}`);
    for (const line of ics.split('\r\n')) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
  });
});
