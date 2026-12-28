import { afterEach, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import {
  createOrganization,
  db,
  organizations,
  orgMembers,
  users,
  viewings,
  type WorkspaceScope,
} from '@reeltor/db';
import { agendaWindow, groupByLocalDay, loadAgenda } from '@/lib/agenda';

describe('agendaWindow', () => {
  it('starts the week on Monday in the agent timezone', () => {
    const w = agendaWindow({
      anchor: new Date('2026-07-30T12:00:00Z'), // Thursday
      timezone: 'America/Argentina/Buenos_Aires',
      days: 7,
    });
    expect(w.start.toISOString()).toBe('2026-07-27T03:00:00.000Z'); // Mon 00:00 UTC-3
    expect(w.end.toISOString()).toBe('2026-08-03T03:00:00.000Z');
    expect(w.dayStartsIso).toHaveLength(7);
  });

  it('honours a DST boundary instead of adding 7 exact days', () => {
    const w = agendaWindow({
      anchor: new Date('2026-03-09T12:00:00Z'),
      timezone: 'America/New_York',
      days: 7,
    });
    // Mon 2026-03-09 00:00 EDT === 04:00Z; the following Monday is also EDT.
    expect(w.start.toISOString()).toBe('2026-03-09T04:00:00.000Z');
    expect(w.end.toISOString()).toBe('2026-03-16T04:00:00.000Z');
  });

  it('supports a single-day window', () => {
    const w = agendaWindow({
      anchor: new Date('2026-07-30T12:00:00Z'),
      timezone: 'UTC',
      days: 1,
    });
    expect(w.dayStartsIso).toEqual(['2026-07-30T00:00:00.000Z']);
  });
});

describe('groupByLocalDay', () => {
  it('buckets viewings into the agent local day, not the UTC day', () => {
    const grouped = groupByLocalDay(
      [
        { id: 'a', startAt: new Date('2026-07-31T02:00:00Z') }, // 30 Jul 23:00 in AR
        { id: 'b', startAt: new Date('2026-07-31T15:00:00Z') },
      ],
      'America/Argentina/Buenos_Aires',
    );
    expect(Object.keys(grouped)).toEqual(['2026-07-30', '2026-07-31']);
    expect(grouped['2026-07-30']!.map((v) => v.id)).toEqual(['a']);
  });
});

// DB-backed: pushes the confirmed-only filter into loadAgenda's SQL
// where-clause instead of a caller LIMIT-ing first and JS-filtering after.
// The bug this guards: a workspace whose earliest N rows in the window are
// all pending/cancelled used to report an empty agenda even though confirmed
// viewings existed further down, because the LIMIT truncated the result set
// BEFORE the confirmed filter ever ran.
describe('loadAgenda status filtering (SQL-side, DB-backed)', () => {
  const seededUserIds: string[] = [];

  afterEach(async () => {
    if (seededUserIds.length > 0) {
      await db.delete(viewings).where(inArray(viewings.userId, seededUserIds));
      await db.delete(users).where(inArray(users.id, seededUserIds));
      seededUserIds.length = 0;
    }
  });

  async function seedUser(): Promise<string> {
    const [u] = await db
      .insert(users)
      .values({ email: `${crypto.randomUUID()}@agenda-loader.test` })
      .returning();
    if (!u) throw new Error('seed failed');
    seededUserIds.push(u.id);
    return u.id;
  }

  it('surfaces a confirmed row even when 25 non-confirmed rows sort ahead of it in the window', async () => {
    const userId = await seedUser();
    const base = Date.now() + 24 * 60 * 60_000;
    // 25 pending holds, each an hour apart so none overlaps another under
    // viewings_no_overlap (EXCLUDE on user_id + tstzrange, scoped to
    // pending/confirmed rows) — all sorting BEFORE the confirmed viewing.
    const pendingRows = Array.from({ length: 25 }, (_, i) => {
      const startAt = new Date(base + i * 60 * 60_000);
      return {
        userId,
        buyerJid: `pending-${i}@s.whatsapp.net`,
        startAt,
        endAt: new Date(startAt.getTime() + 30 * 60_000),
        source: 'whatsapp_ai' as const,
        status: 'pending' as const,
      };
    });
    await db.insert(viewings).values(pendingRows);
    const confirmedStart = new Date(base + 25 * 60 * 60_000);
    const [confirmed] = await db
      .insert(viewings)
      .values({
        userId,
        buyerJid: 'confirmed-buyer@s.whatsapp.net',
        startAt: confirmedStart,
        endAt: new Date(confirmedStart.getTime() + 30 * 60_000),
        source: 'whatsapp_ai',
        status: 'confirmed',
      })
      .returning();

    const scope: WorkspaceScope = { kind: 'personal', userId };
    const window = {
      start: new Date(base - 60_000),
      end: new Date(base + 30 * 60 * 60_000),
      dayStartsIso: [],
    };

    // Old (buggy) shape: SQL LIMIT 25 (all 25 soonest rows are the pending
    // ones) then a JS filter for status === 'confirmed' would discard every
    // row and report empty, even though a confirmed viewing exists in the
    // window. Pushing `status` into the SQL where-clause alongside the limit
    // fixes it: the limit now bounds confirmed rows directly.
    const rows = await loadAgenda(scope, window, {
      limit: 25,
      status: ['confirmed'],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(confirmed!.id);
    expect(rows[0]?.status).toBe('confirmed');
  });

  it('keeps the agenda page default (no status option) across all four displayed statuses', async () => {
    const userId = await seedUser();
    const base = Date.now() + 48 * 60 * 60_000;
    const statuses = ['pending', 'confirmed', 'completed', 'cancelled'] as const;
    await db.insert(viewings).values(
      statuses.map((status, i) => {
        const startAt = new Date(base + i * 60 * 60_000);
        return {
          userId,
          buyerJid: `${status}@s.whatsapp.net`,
          startAt,
          endAt: new Date(startAt.getTime() + 30 * 60_000),
          source: 'whatsapp_ai' as const,
          status,
        };
      }),
    );
    const scope: WorkspaceScope = { kind: 'personal', userId };
    const window = {
      start: new Date(base - 60_000),
      end: new Date(base + 10 * 60 * 60_000),
      dayStartsIso: [],
    };
    const rows = await loadAgenda(scope, window);
    expect(rows.map((r) => r.status).sort()).toEqual([...statuses].sort());
  });

  it("hides a teammate's buyers when the team shows them to the assigned agent only", async () => {
    const [managerId, agentId] = [await seedUser(), await seedUser()];
    const { org } = await createOrganization({ ownerUserId: managerId, name: 'Agenda team' });
    await db.insert(orgMembers).values({ orgId: org.id, userId: agentId, role: 'agent' });
    const startAt = new Date(Date.now() + 3_600_000);
    await db.insert(viewings).values({
      userId: agentId,
      orgId: org.id,
      buyerName: 'Ana',
      startAt,
      endAt: new Date(startAt.getTime() + 1_800_000),
      source: 'whatsapp_ai',
      status: 'confirmed',
    });
    const scope: WorkspaceScope = {
      kind: 'organization',
      orgId: org.id,
      actorUserId: managerId,
      role: 'manager',
    };
    const window = { start: new Date(), end: new Date(Date.now() + 86_400_000), dayStartsIso: [] };
    try {
      expect(await loadAgenda(scope, window)).toHaveLength(1);
      await db
        .update(organizations)
        .set({ clientVisibility: 'assigned' })
        .where(eq(organizations.id, org.id));
      expect(await loadAgenda(scope, window)).toEqual([]);
    } finally {
      await db.delete(viewings).where(eq(viewings.orgId, org.id));
      await db.delete(organizations).where(eq(organizations.id, org.id));
    }
  });
});
