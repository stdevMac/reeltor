import { describe, expect, it } from 'vitest';
import {
  ORG_NAME_MAX,
  clipBrandNameForRender,
} from '../src/brand-name';
import { unicodeCodePointLength } from '@reeltor/db/org-name';

/** Supplementary-plane emoji (1 code point, 2 UTF-16 code units). */
const EMOJI = '🎯';

describe('clipBrandNameForRender (pure sanitizer / clip projection)', () => {
  it('returns undefined for empty / whitespace', () => {
    expect(clipBrandNameForRender(undefined)).toBeUndefined();
    expect(clipBrandNameForRender(null)).toBeUndefined();
    expect(clipBrandNameForRender('')).toBeUndefined();
    expect(clipBrandNameForRender('   ')).toBeUndefined();
  });

  it('accepts exactly 80 code points and keeps emoji intact', () => {
    const eightyAscii = 'B'.repeat(80);
    expect(clipBrandNameForRender(eightyAscii)).toBe(eightyAscii);
    expect(unicodeCodePointLength(clipBrandNameForRender(eightyAscii)!)).toBe(
      ORG_NAME_MAX,
    );

    // 79 ASCII + emoji = 80 code points (would be 81 UTF-16 units).
    const at80 = 'A'.repeat(79) + EMOJI;
    expect(at80.length).toBeGreaterThan(80);
    const projected = clipBrandNameForRender(at80);
    expect(projected).toBe(at80);
    expect(unicodeCodePointLength(projected!)).toBe(80);
    expect(projected!.endsWith(EMOJI)).toBe(true);
  });

  it('clips 81+ code points to ≤80 without splitting surrogate pairs', () => {
    const oversize = 'A'.repeat(79) + EMOJI + 'X';
    expect(unicodeCodePointLength(oversize)).toBe(81);
    const projected = clipBrandNameForRender(oversize);
    expect(projected).toBe('A'.repeat(79) + EMOJI);
    expect(unicodeCodePointLength(projected!)).toBe(ORG_NAME_MAX);
    expect(projected!.endsWith(EMOJI)).toBe(true);

    // Naive UTF-16 slice would leave a lone surrogate on the 79+emoji boundary.
    const broken = ('A'.repeat(79) + EMOJI).slice(0, 80);
    expect(broken.endsWith(EMOJI)).toBe(false);
    expect(projected).not.toBe(broken);

    const longLegacy = 'L'.repeat(200);
    const clipped = clipBrandNameForRender(longLegacy);
    expect(clipped).toBe('L'.repeat(80));
    expect(unicodeCodePointLength(clipped!)).toBeLessThanOrEqual(ORG_NAME_MAX);
  });

  it('trims before measuring and clipping', () => {
    expect(clipBrandNameForRender(`  ${'B'.repeat(80)}  `)).toBe('B'.repeat(80));
    expect(clipBrandNameForRender(`  ${'B'.repeat(90)}  `)).toBe('B'.repeat(80));
  });

  it('strips control characters and unpaired surrogates for legacy rows', () => {
    expect(clipBrandNameForRender('A\u0000B')).toBe('AB');
    expect(clipBrandNameForRender('A\uD800B')).toBe('AB');
    expect(clipBrandNameForRender('\u0000')).toBeUndefined();
  });

  it('strips format spoofers then re-trims; keeps ZWJ family emoji', () => {
    expect(clipBrandNameForRender('\u200B AB \u200B')).toBe('AB');
    expect(clipBrandNameForRender('A\u00ADB')).toBe('AB');
    expect(clipBrandNameForRender('\u200B\uFEFF')).toBeUndefined();
    const family = '👨‍👩‍👧';
    expect(clipBrandNameForRender(family)).toBe(family);
  });

  it('NFC-normalizes before clip projection', () => {
    expect(clipBrandNameForRender('e\u0301X')).toBe('éX');
  });
});
