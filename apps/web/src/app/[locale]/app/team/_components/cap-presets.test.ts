import { describe, expect, it } from 'vitest';
import { CAP_PRESETS, PRESET_ORDER, presetForCaps } from './cap-presets';

describe('CAP_PRESETS', () => {
  it('starter defines default starter caps', () => {
    expect(CAP_PRESETS.starter).toEqual({
      video: 2,
      message: 800,
      touchup: 25,
    });
  });

  it('standard defines default standard caps', () => {
    expect(CAP_PRESETS.standard).toEqual({
      video: 8,
      message: 3000,
      touchup: 80,
    });
  });

  it('unlimited is all null (no caps)', () => {
    expect(CAP_PRESETS.unlimited).toEqual({
      video: null,
      message: null,
      touchup: null,
    });
  });
});

describe('presetForCaps', () => {
  it('round-trips every preset back to its key', () => {
    for (const key of PRESET_ORDER) {
      expect(presetForCaps(CAP_PRESETS[key])).toBe(key);
    }
  });

  it('maps the all-null triple to unlimited', () => {
    expect(presetForCaps({ video: null, message: null, touchup: null })).toBe(
      'unlimited',
    );
  });

  it('returns custom when the caps match no preset', () => {
    expect(presetForCaps({ video: 3, message: 3, touchup: 3 })).toBe('custom');
    expect(
      presetForCaps({
        video: CAP_PRESETS.starter.video,
        message: CAP_PRESETS.starter.message,
        touchup: 99,
      }),
    ).toBe('custom');
  });
});
