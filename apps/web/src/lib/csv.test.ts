import { describe, it, expect } from 'vitest';
import { csvDate, escapeCsv, CSV_BOM } from './csv';

describe('escapeCsv', () => {
  it('returns empty string for null/undefined', () => {
    expect(escapeCsv(null)).toBe('');
    expect(escapeCsv(undefined)).toBe('');
  });

  it('passes normal values through unquoted', () => {
    expect(escapeCsv('Maria Gomez')).toBe('Maria Gomez');
    expect(escapeCsv('Palermo')).toBe('Palermo');
    expect(escapeCsv(42)).toBe('42');
  });

  it('quotes and escapes values containing commas, quotes, or newlines', () => {
    expect(escapeCsv('a,b')).toBe('"a,b"');
    expect(escapeCsv('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsv('line1\nline2')).toBe('"line1\nline2"');
  });

  // --- Formula / spreadsheet injection (CSV injection) ---
  // A cell whose first char is = + - @ TAB CR is interpreted as a formula by
  // Excel / Google Sheets. We neutralise it with a leading single quote and
  // always wrap the value in quotes.
  it('neutralises a leading = (HYPERLINK formula)', () => {
    const out = escapeCsv('=HYPERLINK("http://evil","click")');
    expect(out.startsWith(`"'=`)).toBe(true);
    expect(out).toBe(`"'=HYPERLINK(""http://evil"",""click"")"`);
  });

  it('neutralises a leading + (phone-number-as-formula)', () => {
    expect(escapeCsv('+1 555 0100')).toBe(`"'+1 555 0100"`);
  });

  it('neutralises a leading @', () => {
    expect(escapeCsv('@SUM(A1:A9)')).toBe(`"'@SUM(A1:A9)"`);
  });

  it('neutralises a leading -', () => {
    expect(escapeCsv('-2+3')).toBe(`"'-2+3"`);
  });

  it('neutralises a leading TAB and CR', () => {
    expect(escapeCsv('\t=cmd')).toBe(`"'\t=cmd"`);
    expect(escapeCsv('\r=cmd')).toBe(`"'\r=cmd"`);
  });

  it('does NOT prefix a quote for values where a dangerous char is not first', () => {
    expect(escapeCsv('a=b')).toBe('a=b');
    expect(escapeCsv('2-3')).toBe('2-3');
    expect(escapeCsv('foo@bar')).toBe('foo@bar');
  });

  it('exports a UTF-8 BOM constant', () => {
    expect(CSV_BOM).toBe('﻿');
  });
});

it('writes dates on the clock of the agent, in a form that sorts', () => {
  const at = new Date('2026-12-28T02:03:00Z');
  expect(csvDate(at, 'America/Argentina/Buenos_Aires')).toBe('2026-12-27 23:03');
  expect(csvDate(at, null)).toBe('2026-12-28 02:03');
  expect(csvDate(at, 'Nowhere/Land')).toBe('2026-12-28 02:03');
  expect(csvDate(null, 'UTC')).toBe('');
});
