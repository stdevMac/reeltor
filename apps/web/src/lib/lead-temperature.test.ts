import { describe, expect, it } from 'vitest';
import {
  HOT_THRESHOLD_MS,
  WARM_THRESHOLD_MS,
  leadTemperature,
} from './lead-temperature';

describe('leadTemperature boundaries', () => {
  const now = new Date('2026-07-15T12:00:00Z');

  it('is hot exactly at the 48h threshold', () => {
    expect(leadTemperature(new Date(now.getTime() - HOT_THRESHOLD_MS), now)).toBe('hot');
  });

  it('is warm 1ms past the 48h threshold', () => {
    expect(leadTemperature(new Date(now.getTime() - HOT_THRESHOLD_MS - 1), now)).toBe('warm');
  });

  it('is warm exactly at the 14d threshold and cold 1ms past it', () => {
    expect(leadTemperature(new Date(now.getTime() - WARM_THRESHOLD_MS), now)).toBe('warm');
    expect(leadTemperature(new Date(now.getTime() - WARM_THRESHOLD_MS - 1), now)).toBe('cold');
  });

  it('null and invalid inputs are cold', () => {
    expect(leadTemperature(null, now)).toBe('cold');
    expect(leadTemperature('not-a-date', now)).toBe('cold');
  });

  it('HOT_THRESHOLD_MS is 48h; the dashboard hot-leads counter imports this constant', () => {
    expect(HOT_THRESHOLD_MS).toBe(48 * 60 * 60 * 1000);
  });
});
