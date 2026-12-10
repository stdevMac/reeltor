import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(resolve(__dirname, 'listing-events.ts'), 'utf8');

describe('getListingAnalytics timezone', () => {
  it('buckets daily views with a bound IANA zone, not hardcoded UTC', () => {
    expect(src).not.toMatch(/at time zone 'UTC'/);
    expect(src).toMatch(/at time zone \$\{zone\}/);
    expect(src).toContain('sparklineDateKeys');
    expect(src).toContain('resolvedTimeZone');
  });
});
