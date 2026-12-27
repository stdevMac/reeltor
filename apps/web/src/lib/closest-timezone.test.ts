import { describe, expect, it } from 'vitest';
import { ALLOWED_TIMEZONES } from '@reeltor/listings';
import { closestTimezone } from './closest-timezone';

describe('closestTimezone', () => {
  it.each([
    ['America/Chicago', 'America/Chicago'],
    ['America/Buenos_Aires', 'America/Argentina/Buenos_Aires'],
    ['America/Detroit', 'America/New_York'],
    ['Europe/Lisbon', 'Atlantic/Canary'],
  ])('maps %s to %s', (zone, expected) => {
    expect(closestTimezone(zone, ALLOWED_TIMEZONES)).toBe(expected);
  });

  it('gives up on unknown zones and clocks nobody in the list shares', () => {
    expect(closestTimezone('Not/AZone', ALLOWED_TIMEZONES)).toBeNull();
    expect(closestTimezone('Asia/Kathmandu', ALLOWED_TIMEZONES)).toBeNull();
  });
});
