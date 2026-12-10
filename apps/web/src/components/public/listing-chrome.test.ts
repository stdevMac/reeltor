import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LISTING_EYEBROW } from './listing-chrome';

describe('LISTING_EYEBROW', () => {
  it('matches the public listing sans label and never uses mono', () => {
    expect(LISTING_EYEBROW).toBe(
      'text-[11.5px] font-medium uppercase tracking-[0.1em] text-neutral-400',
    );
    expect(LISTING_EYEBROW).not.toContain('font-mono');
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
