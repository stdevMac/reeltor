import { describe, expect, it } from 'vitest';
import {
  BUSINESS_HOURS_DAY_KEYS,
  DEFAULT_BUSINESS_HOURS,
  isWithinBusinessHours,
  parseBusinessHours,
} from './business-hours';

describe('parseBusinessHours', () => {
  it('parses a valid JSON map keyed by lowercase weekday', () => {
    const raw = JSON.stringify({ mon: { start: '09:00', end: '18:00' } });
    expect(parseBusinessHours(raw)).toEqual({ mon: { start: '09:00', end: '18:00' } });
  });
  it('returns null for null/blank/garbage/invalid-time input', () => {
    expect(parseBusinessHours(null)).toBeNull();
    expect(parseBusinessHours('')).toBeNull();
    expect(parseBusinessHours('not json')).toBeNull();
    expect(parseBusinessHours(JSON.stringify({ mon: { start: '9', end: '18:00' } }))).toBeNull();
    expect(parseBusinessHours(JSON.stringify({ mon: { start: '25:00', end: '18:00' } }))).toBeNull();
  });

  it('parses free-text hours agents type into the settings field', () => {
    expect(parseBusinessHours('Lun-Vie 9-18')).toEqual({
      mon: { start: '09:00', end: '18:00' },
      tue: { start: '09:00', end: '18:00' },
      wed: { start: '09:00', end: '18:00' },
      thu: { start: '09:00', end: '18:00' },
      fri: { start: '09:00', end: '18:00' },
    });
    expect(parseBusinessHours('Lun a Vie, 10:00–18:00')).toEqual({
      mon: { start: '10:00', end: '18:00' },
      tue: { start: '10:00', end: '18:00' },
      wed: { start: '10:00', end: '18:00' },
      thu: { start: '10:00', end: '18:00' },
      fri: { start: '10:00', end: '18:00' },
    });
    expect(parseBusinessHours('Mon-Fri 09:00-18:00')?.mon).toEqual({
      start: '09:00',
      end: '18:00',
    });
    expect(parseBusinessHours('Seg-Sex 9h-18h')?.fri).toEqual({
      start: '09:00',
      end: '18:00',
    });
  });
  it('returns null for the whole object when a KNOWN day has a malformed window', () => {
    // Distinct from the unknown-key drop: a bad window on a recognized day
    // rejects the entire value (no partial results).
    expect(parseBusinessHours(JSON.stringify({ mon: 'closed' }))).toBeNull();
    expect(parseBusinessHours(JSON.stringify({ mon: null }))).toBeNull();
    expect(parseBusinessHours(JSON.stringify({ mon: { start: '09:00' } }))).toBeNull();
  });
  it('returns null for an empty object (no valid day survives)', () => {
    expect(parseBusinessHours(JSON.stringify({}))).toBeNull();
  });
  it('drops unknown weekday keys but keeps the valid ones', () => {
    const raw = JSON.stringify({
      mon: { start: '09:00', end: '18:00' },
      funday: { start: '00:00', end: '23:59' },
    });
    expect(parseBusinessHours(raw)).toEqual({ mon: { start: '09:00', end: '18:00' } });
  });
  it('exposes the seven canonical day keys in order', () => {
    expect(BUSINESS_HOURS_DAY_KEYS).toEqual(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
  });
});

describe('isWithinBusinessHours', () => {
  const BA = 'America/Argentina/Buenos_Aires'; // UTC-3, no DST
  const hours = { mon: { start: '09:00', end: '18:00' } };

  it('is true inside the configured window in the agent tz', () => {
    // 2026-07-27 is a Monday. 15:00Z == 12:00 BA.
    expect(isWithinBusinessHours(new Date('2026-07-27T15:00:00Z'), hours, BA)).toBe(true);
  });

  it('is false before opening and on an unconfigured weekday', () => {
    expect(isWithinBusinessHours(new Date('2026-07-27T10:00:00Z'), hours, BA)).toBe(false); // 07:00 BA
    expect(isWithinBusinessHours(new Date('2026-07-28T15:00:00Z'), hours, BA)).toBe(false); // Tue
  });

  it('treats unconfigured hours or tz as always open', () => {
    expect(isWithinBusinessHours(new Date('2026-07-27T03:00:00Z'), null, BA)).toBe(true);
    expect(isWithinBusinessHours(new Date('2026-07-27T03:00:00Z'), hours, null)).toBe(true);
  });

  it('ships a market-agnostic weekday default for agents who never configured hours', () => {
    expect(Object.keys(DEFAULT_BUSINESS_HOURS)).toEqual(['mon', 'tue', 'wed', 'thu', 'fri']);
    expect(DEFAULT_BUSINESS_HOURS.mon).toEqual({ start: '09:00', end: '18:00' });
  });
});
