import { randomUUID } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import {
  agentProfile,
  agentCalendarConnections,
  availabilityWindows,
  calendarBusyBlocks,
  createOrganization,
  db,
  schedulingSettings,
  users,
  viewings,
} from '@reeltor/db';
import { computeOpenSlots } from './compute-open-slots';
import { setOverrides } from './overrides';

async function seedAgent(args: {
  timezone: string;
  windows?: { weekday: number; startMinute: number; endMinute: number }[];
  bookingsEnabled?: boolean;
  settings?: { bufferMin?: number };
}): Promise<{ id: string }> {
  const rows = await db
    .insert(users)
    .values({ email: `a-${randomUUID()}@t.io` })
    .returning();
  const u = rows[0]!;
  await db
    .insert(agentProfile)
    .values({
      userId: u.id,
      slug: `slug-${u.id.slice(0, 8)}`,
      displayName: 'A',
      timezone: args.timezone,
    });
  await db.insert(schedulingSettings).values({
    userId: u.id,
    slotLengthMin: 30,
    bufferMin: args.settings?.bufferMin ?? 0,
    minNoticeHours: 0,
    horizonDays: 7,
    bookingsEnabledDefault: args.bookingsEnabled ?? true,
  });
  if (args.windows?.length) {
    await db.insert(availabilityWindows).values(
      args.windows.map((w) => ({ userId: u.id, ...w })),
    );
  }
  return { id: u.id };
}

async function seedCalendarConnection(
  userId: string,
  opts: { readBusyEnabled: boolean },
) {
  const [row] = await db
    .insert(agentCalendarConnections)
    .values({
      userId,
      provider: 'google',
      externalCalendarId: 'primary',
      readBusyEnabled: opts.readBusyEnabled,
      writeEventsEnabled: true,
    })
    .returning({ id: agentCalendarConnections.id });
  return row!;
}

async function seedBusyBlock(
  connectionId: string,
  userId: string,
  startIso: string,
  endIso: string,
) {
  await db.insert(calendarBusyBlocks).values({
    connectionId,
    userId,
    startAt: new Date(startIso),
    endAt: new Date(endIso),
  });
}

describe('computeOpenSlots (db)', () => {
  it('returns slots from the agent windows in their timezone', async () => {
    const userId = (await seedAgent({ timezone: 'UTC' })).id;
    await db
      .insert(availabilityWindows)
      .values({ userId, weekday: 1, startMinute: 1020, endMinute: 1080 });
    const slots = await computeOpenSlots(userId, {
      days: 1,
      now: new Date('2026-06-08T00:00:00Z'),
    });
    expect(slots.map((s) => s.startUtc.toISOString())).toEqual([
      '2026-06-08T17:00:00.000Z',
      '2026-06-08T17:30:00.000Z',
    ]);
  });

  // L32: when the agent has turned bookings OFF (bookingsEnabledDefault=false)
  // the public slots/viewings surfaces must offer NOTHING — otherwise the
  // setting is decorative. The gate lives in computeOpenSlots so every consumer
  // (the /slots GET, the public viewings POST validation) honours it uniformly.
  it('returns no slots when bookings are disabled', async () => {
    const userId = (await seedAgent({ timezone: 'UTC', bookingsEnabled: false })).id;
    await db
      .insert(availabilityWindows)
      .values({ userId, weekday: 1, startMinute: 1020, endMinute: 1080 });
    const slots = await computeOpenSlots(userId, {
      days: 1,
      now: new Date('2026-06-08T00:00:00Z'),
    });
    expect(slots).toEqual([]);
  });

  it('keeps conflicts global per human across Personal and Team scope', async () => {
    const userId = (await seedAgent({ timezone: 'UTC' })).id;
    await db.insert(availabilityWindows).values({
      userId,
      weekday: 1,
      startMinute: 1020,
      endMinute: 1080,
    });
    await db.insert(viewings).values({
      userId,
      orgId: null,
      status: 'confirmed',
      source: 'public_page',
      startAt: new Date('2026-06-08T17:00:00.000Z'),
      endAt: new Date('2026-06-08T17:30:00.000Z'),
    });
    const { org } = await createOrganization({
      ownerUserId: userId,
      name: `Calendar Team ${userId.slice(0, 8)}`,
    });

    const slots = await computeOpenSlots(userId, {
      workspaceOrgId: org.id,
      days: 1,
      now: new Date('2026-06-08T00:00:00Z'),
    });

    expect(slots.map((slot) => slot.startUtc.toISOString())).toEqual([
      '2026-06-08T17:30:00.000Z',
    ]);
  });
});


describe('computeOpenSlots overrides and external busy', () => {
  it('removes every slot on a fully blocked day', async () => {
    const u = await seedAgent({
      timezone: 'UTC',
      windows: [
        { weekday: 3, startMinute: 540, endMinute: 660 },
        { weekday: 4, startMinute: 540, endMinute: 660 },
      ],
    });
    await setOverrides(u.id, [
      {
        localDate: '2026-07-30',
        kind: 'block',
        startMinute: null,
        endMinute: null,
        label: 'Vacaciones',
      },
    ]);
    const slots = await computeOpenSlots(u.id, {
      now: new Date('2026-07-29T00:00:00Z'),
      days: 3,
    });
    expect(
      slots.filter((s) => s.startUtc.toISOString().startsWith('2026-07-30')),
    ).toHaveLength(0);
    expect(slots.length).toBeGreaterThan(0);
  });

  it('removes only the blocked hours on a partially blocked day', async () => {
    const u = await seedAgent({
      timezone: 'UTC',
      windows: [{ weekday: 4, startMinute: 540, endMinute: 720 }],
    });
    await setOverrides(u.id, [
      {
        localDate: '2026-07-30',
        kind: 'block',
        startMinute: 540,
        endMinute: 600,
        label: null,
      },
    ]);
    const slots = await computeOpenSlots(u.id, {
      now: new Date('2026-07-29T00:00:00Z'),
      days: 3,
    });
    const onDay = slots.filter((s) =>
      s.startUtc.toISOString().startsWith('2026-07-30'),
    );
    expect(onDay.every((s) => s.startUtc.getUTCHours() >= 10)).toBe(true);
  });

  it('an open override on the same date wins over the block', async () => {
    const u = await seedAgent({
      timezone: 'UTC',
      windows: [{ weekday: 4, startMinute: 540, endMinute: 660 }],
    });
    await setOverrides(u.id, [
      {
        localDate: '2026-07-30',
        kind: 'block',
        startMinute: null,
        endMinute: null,
        label: 'Feriado',
      },
      {
        localDate: '2026-07-30',
        kind: 'open',
        startMinute: null,
        endMinute: null,
        label: null,
      },
    ]);
    const slots = await computeOpenSlots(u.id, {
      now: new Date('2026-07-29T00:00:00Z'),
      days: 3,
    });
    expect(
      slots.filter((s) => s.startUtc.toISOString().startsWith('2026-07-30'))
        .length,
    ).toBeGreaterThan(0);
  });

  it('removes slots that collide with an external busy block', async () => {
    const u = await seedAgent({
      timezone: 'UTC',
      windows: [{ weekday: 4, startMinute: 540, endMinute: 720 }],
    });
    const conn = await seedCalendarConnection(u.id, { readBusyEnabled: true });
    await seedBusyBlock(
      conn.id,
      u.id,
      '2026-07-30T09:00:00Z',
      '2026-07-30T10:00:00Z',
    );
    const slots = await computeOpenSlots(u.id, {
      now: new Date('2026-07-29T00:00:00Z'),
      days: 3,
    });
    const onDay = slots.filter((s) =>
      s.startUtc.toISOString().startsWith('2026-07-30'),
    );
    expect(onDay.every((s) => s.startUtc.getUTCHours() >= 10)).toBe(true);
  });

  it('ignores busy blocks when the agent turned busy-read off', async () => {
    const u = await seedAgent({
      timezone: 'UTC',
      windows: [{ weekday: 4, startMinute: 540, endMinute: 720 }],
    });
    const conn = await seedCalendarConnection(u.id, { readBusyEnabled: false });
    await seedBusyBlock(
      conn.id,
      u.id,
      '2026-07-30T09:00:00Z',
      '2026-07-30T10:00:00Z',
    );
    const slots = await computeOpenSlots(u.id, {
      now: new Date('2026-07-29T00:00:00Z'),
      days: 3,
    });
    expect(
      slots.some((s) => s.startUtc.toISOString() === '2026-07-30T09:00:00.000Z'),
    ).toBe(true);
  });

  it('applies the travel buffer to external busy blocks too', async () => {
    const u = await seedAgent({
      timezone: 'UTC',
      windows: [{ weekday: 4, startMinute: 540, endMinute: 720 }],
      settings: { bufferMin: 30 },
    });
    const conn = await seedCalendarConnection(u.id, { readBusyEnabled: true });
    await seedBusyBlock(
      conn.id,
      u.id,
      '2026-07-30T09:00:00Z',
      '2026-07-30T10:00:00Z',
    );
    const slots = await computeOpenSlots(u.id, {
      now: new Date('2026-07-29T00:00:00Z'),
      days: 3,
    });
    expect(
      slots.some((s) => s.startUtc.toISOString() === '2026-07-30T10:00:00.000Z'),
    ).toBe(false);
  });
});

describe('computeOpenSlots travel buffer after a finished viewing', () => {
  it('does not offer a slot inside the buffer of a viewing that just ended', async () => {
    const u = await seedAgent({
      timezone: 'UTC',
      windows: [{ weekday: 1, startMinute: 1020, endMinute: 1140 }],
      settings: { bufferMin: 30 },
    });
    await db.insert(viewings).values({
      userId: u.id,
      orgId: null,
      status: 'confirmed',
      source: 'public_page',
      startAt: new Date('2026-06-08T16:25:00.000Z'),
      endAt: new Date('2026-06-08T16:55:00.000Z'),
    });
    const slots = await computeOpenSlots(u.id, {
      days: 1,
      now: new Date('2026-06-08T16:58:00Z'),
    });
    expect(slots.map((s) => s.startUtc.toISOString())).toEqual([
      '2026-06-08T18:00:00.000Z',
    ]);
  });
});
