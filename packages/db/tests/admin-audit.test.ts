import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../src/client';
import { adminAuditLog } from '../src/schema';
import { recordAdminAction, queryAuditLog } from '../src/admin-audit';

describe('recordAdminAction', () => {
  beforeEach(async () => {
    await db.delete(adminAuditLog);
  });

  it('writes one row with actor + target + metadata', async () => {
    await recordAdminAction({
      actorUserId: null,
      actorEmail: 'op@example.com',
      action: 'credits.grant',
      targetType: 'user',
      targetId: 'user-123',
      metadata: { kind: 'video', delta: 3 },
    });
    const rows = await db.select().from(adminAuditLog);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actorEmail).toBe('op@example.com');
    expect(rows[0]!.action).toBe('credits.grant');
    expect(rows[0]!.targetId).toBe('user-123');
    expect(rows[0]!.metadata).toEqual({ kind: 'video', delta: 3 });
  });
});

describe('queryAuditLog (L11 — read path)', () => {
  beforeEach(async () => {
    await db.delete(adminAuditLog);
  });

  async function seed(action: string, targetId: string) {
    await recordAdminAction({
      actorUserId: null,
      actorEmail: 'op@example.com',
      action,
      targetType: 'user',
      targetId,
    });
  }

  it('returns rows most-recent first', async () => {
    await seed('credits.adjust', 'u1');
    await seed('sub.cancel', 'u2');
    const rows = await queryAuditLog();
    expect(rows.length).toBe(2);
    // Newest first: sub.cancel was inserted last.
    expect(rows[0]!.action).toBe('sub.cancel');
    expect(rows[1]!.action).toBe('credits.adjust');
  });

  it('filters by targetId and respects limit', async () => {
    await seed('credits.adjust', 'u1');
    await seed('sub.comp', 'u1');
    await seed('sub.cancel', 'u2');
    const forU1 = await queryAuditLog({ targetId: 'u1' });
    expect(forU1.every((r) => r.targetId === 'u1')).toBe(true);
    expect(forU1.length).toBe(2);

    const limited = await queryAuditLog({ limit: 1 });
    expect(limited.length).toBe(1);
  });

  it('filters by action', async () => {
    await seed('credits.adjust', 'u1');
    await seed('sub.comp', 'u1');
    const rows = await queryAuditLog({ action: 'credits.adjust' });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.action).toBe('credits.adjust');
  });
});
