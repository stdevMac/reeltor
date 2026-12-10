import { describe, expect, it } from 'vitest';
import { parseStringArray } from '../src/lib/parse-string-array';

// parseStringArray is the guard that keeps a crafted/malformed `amenities`
// payload from throwing a SyntaxError inside the listings action's catch block
// (which assumes a ZodError) — see _actions.ts. It must NEVER throw and must
// always return a clean string[].
describe('parseStringArray', () => {
  it('parses a valid JSON string array', () => {
    expect(parseStringArray('["pool","gym"]')).toEqual(['pool', 'gym']);
  });

  it('returns [] for null / undefined / empty string', () => {
    expect(parseStringArray(null)).toEqual([]);
    expect(parseStringArray(undefined)).toEqual([]);
    expect(parseStringArray('')).toEqual([]);
  });

  it('returns [] for malformed JSON instead of throwing', () => {
    expect(() => parseStringArray('not json')).not.toThrow();
    expect(parseStringArray('not json')).toEqual([]);
    expect(parseStringArray('{')).toEqual([]);
    expect(parseStringArray('[1, 2,')).toEqual([]);
  });

  it('returns [] when the parsed JSON is not an array', () => {
    expect(parseStringArray('{"a":1}')).toEqual([]);
    expect(parseStringArray('"pool"')).toEqual([]);
    expect(parseStringArray('42')).toEqual([]);
    expect(parseStringArray('null')).toEqual([]);
  });

  it('drops non-string entries from a mixed array', () => {
    expect(parseStringArray('["pool",1,null,"gym",true]')).toEqual([
      'pool',
      'gym',
    ]);
  });
});
