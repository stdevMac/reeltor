import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LISTING_CARD,
  LISTING_EYEBROW,
  LISTING_MEDIA_BADGE,
  LISTING_PANEL,
} from './listing-chrome';

describe('LISTING_EYEBROW', () => {
  it('uses clean sentence-case sans without uppercase or wide tracking', () => {
    expect(LISTING_EYEBROW).toBe(
      'text-xs font-medium tracking-normal text-neutral-400',
    );
    expect(LISTING_EYEBROW).not.toContain('font-mono');
    expect(LISTING_EYEBROW).not.toContain('uppercase');
    expect(LISTING_EYEBROW).not.toMatch(/tracking-\[0\./);
  });

  it('exports refined media badge and warm-stone surface tokens', () => {
    expect(LISTING_MEDIA_BADGE).toContain('rounded-md');
    expect(LISTING_MEDIA_BADGE).toContain('tabular-nums');
    expect(LISTING_CARD).toContain('rounded-2xl');
    expect(LISTING_CARD).toContain('bg-surface');
    expect(LISTING_PANEL).toContain('rounded-xl');
    expect(LISTING_PANEL).toContain('bg-surface-elevated');
  });

  it('is the public manage-viewing when/where field label', () => {
    const manage = readFileSync(
      resolve(__dirname, '../../app/[locale]/vi/[token]/ManageViewing.tsx'),
      'utf8',
    );
    expect(manage).toContain('LISTING_EYEBROW');
    expect(manage).not.toMatch(
      /<dt className="font-mono text-\[10\.5px\] uppercase tracking-\[0\.16em\]/,
    );
  });
});
