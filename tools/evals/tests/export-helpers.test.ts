import { describe, expect, it } from 'vitest';
import { createRedactor } from '../src/redact';
import { safeAiMeta } from '../src/export-helpers';

describe('safeAiMeta', () => {
  const r = createRedactor({ names: ['María González'] });

  it('strips transcript and unknown keys', () => {
    expect(
      safeAiMeta({ transcript: 'raw PII here', source: 'ai_assist', weird: 'x' }, r),
    ).toEqual({ source: 'ai_assist' });
  });

  it('redacts string values of allowed keys', () => {
    expect(safeAiMeta({ reason: 'buyer María González asked +54 9 11 5555-4444' }, r)).toEqual({
      reason: 'buyer BUYER_1 asked [PHONE]',
    });
  });

  it('returns undefined for null or fully-stripped meta', () => {
    expect(safeAiMeta(null, r)).toBeUndefined();
    expect(safeAiMeta({ transcript: 'x' }, r)).toBeUndefined();
  });
});
