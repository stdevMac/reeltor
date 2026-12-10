import { randomUUID } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { db, users } from '@reeltor/db';
import { getOrCreateSchedulingSettings, setAvailabilityWindows, getAvailabilityWindows } from './settings';

async function newUser() {
  const rows = await db.insert(users).values({ email: `s-${randomUUID()}@t.io` }).returning();
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return rows[0]!.id;
}

describe('settings service', () => {
  it('creates defaults on first read, returns same row after', async () => {
    const userId = await newUser();
    const a = await getOrCreateSchedulingSettings(userId);
    expect(a.slotLengthMin).toBe(30);
    const b = await getOrCreateSchedulingSettings(userId);
    expect(b.userId).toBe(a.userId);
  });
  it('replaces availability windows wholesale', async () => {
    const userId = await newUser();
    await setAvailabilityWindows(userId, [
      { weekday: 1, startMinute: 1020, endMinute: 1140 },
      { weekday: 3, startMinute: 600, endMinute: 720 },
    ]);
    await setAvailabilityWindows(userId, [{ weekday: 1, startMinute: 1020, endMinute: 1080 }]);
    const windows = await getAvailabilityWindows(userId);
    expect(windows).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(windows[0]!.endMinute).toBe(1080);
  });
});
