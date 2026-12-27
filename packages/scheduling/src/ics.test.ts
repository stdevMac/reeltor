import { describe, expect, it } from 'vitest';
import { buildViewingIcs, icsEscape, foldIcsLine } from './ics';

const base = {
  uid: 'viewing-v1@reeltor',
  startUtc: new Date('2026-07-30T18:00:00Z'),
  endUtc: new Date('2026-07-30T18:30:00Z'),
  summary: 'Viewing: Palermo 1200',
  description: 'Buyer: Ana',
  location: 'Palermo 1200',
  organizerEmail: 'carla@example.com',
  sequence: 0,
  method: 'REQUEST' as const,
  dtstampUtc: new Date('2026-07-24T10:00:00Z'),
};

describe('buildViewingIcs', () => {
  it('emits a single VEVENT with UTC stamps and CRLF line endings', () => {
    const ics = buildViewingIcs(base);
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics).toContain('METHOD:REQUEST');
    expect(ics).toContain('UID:viewing-v1@reeltor');
    expect(ics).toContain('DTSTART:20260730T180000Z');
    expect(ics).toContain('DTEND:20260730T183000Z');
    expect(ics).toContain('DTSTAMP:20260724T100000Z');
    expect(ics).toContain('SEQUENCE:0');
    expect(ics.trimEnd().endsWith('END:VCALENDAR')).toBe(true);
    expect(ics.split('\r\n').every((l) => !l.endsWith('\n'))).toBe(true);
  });

  it('escapes commas, semicolons, backslashes and newlines per RFC 5545', () => {
    expect(icsEscape('a,b;c\\d\ne')).toBe('a\\,b\\;c\\\\d\\ne');
  });

  it('folds lines longer than 75 octets with a leading space', () => {
    const folded = foldIcsLine(`SUMMARY:${'x'.repeat(200)}`);
    const lines = folded.split('\r\n');
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.slice(1).every((l) => l.startsWith(' '))).toBe(true);
    expect(lines[0]!.length).toBeLessThanOrEqual(75);
  });

  it('can emit TENTATIVE for a pending hold', () => {
    const ics = buildViewingIcs({ ...base, status: 'TENTATIVE' });
    expect(ics).toContain('STATUS:TENTATIVE');
    expect(ics).not.toContain('STATUS:CONFIRMED');
  });

  it('produces a CANCEL with a bumped sequence and STATUS:CANCELLED', () => {
    const ics = buildViewingIcs({ ...base, method: 'CANCEL', sequence: 1 });
    expect(ics).toContain('METHOD:CANCEL');
    expect(ics).toContain('STATUS:CANCELLED');
    expect(ics).toContain('SEQUENCE:1');
  });
});

describe('ics edge cases', () => {
  it('folds by UTF-8 octets without splitting an emoji', () => {
    const line = `SUMMARY:${'á🏡'.repeat(40)}`;
    const folded = foldIcsLine(line);
    const lines = folded.split('\r\n');
    for (const l of lines) {
      expect(Buffer.byteLength(l, 'utf8')).toBeLessThanOrEqual(75);
      expect(Buffer.from(l, 'utf8').toString('utf8')).toBe(l);
    }
    expect(lines.map((l, i) => (i === 0 ? l : l.slice(1))).join('')).toBe(line);
  });

  it('escapes a lone carriage return so it cannot start a new property', () => {
    expect(icsEscape('a\rb')).toBe('a\\nb');
  });

  it('writes URL as a URI, without TEXT escaping', () => {
    const url = 'https://example.com/i?ids=1,2;x=3';
    const ics = buildViewingIcs({ ...base, url });
    expect(ics.replace(/\r\n /g, '')).toContain(`URL:${url}\r\n`);
  });
});
