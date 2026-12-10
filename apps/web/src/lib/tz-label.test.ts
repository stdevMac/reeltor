import { afterEach, describe, expect, it, vi } from 'vitest';
import { tzLabel } from './tz-label';

afterEach(() => vi.restoreAllMocks());

describe('tzLabel', () => {
  it('uses the requested date so daylight-saving offsets stay accurate', () => {
    const july = new Date('2026-07-12T12:00:00Z');
    expect(tzLabel('America/New_York', july)).toBe('New York (GMT-4)');
    expect(tzLabel('Europe/Madrid', july)).toBe('Madrid (GMT+2)');
  });

  it('falls back safely for invalid zones', () => {
    expect(tzLabel('Not/A_Zone', new Date('2026-07-12T12:00:00Z'))).toBe('A Zone');
    expect(tzLabel(null)).toBeNull();
  });

  it('normalizes the browser zero-offset spelling for deterministic hydration', () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts').mockReturnValue([
      { type: 'timeZoneName', value: 'GMT+0' },
    ]);

    expect(tzLabel('UTC', new Date('2026-07-12T12:00:00Z'))).toBe('UTC (GMT)');
  });
});
