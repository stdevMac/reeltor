import { afterEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { db } from './client';
import { adminAuditLog, jobOutbox } from './schema';
import {
  getViewingAgentDeliveryStatus,
  reconcileViewingAgentDelivery,
  ViewingAgentDeliveryConflictError,
} from './viewing-agent-delivery';

const createdIds: string[] = [];
const auditTargetIds: string[] = [];

async function databaseNow(): Promise<Date> {
  const rows = await db.execute<{ now: Date }>(
    sql`SELECT clock_timestamp() AS now`,
  );
  const value = rows[0]?.now;
  return value instanceof Date ? value : new Date(String(value));
}

async function seedInFlight(
  options: { leaseExpiresAt?: Date; kind?: string; dedupePrefix?: string } = {},
) {
  const viewingId = crypto.randomUUID();
  const claimToken = crypto.randomUUID();
  const now = await databaseNow();
  const [row] = await db.insert(jobOutbox).values({
    topic: 'viewing-notification',
    dedupeKey: `${options.dedupePrefix ?? 'viewing-request'}_${viewingId}`,
    status: 'published',
    availableAt: new Date(),
    payload: {
      notification: {
        kind: options.kind ?? 'agent_new_request',
        userId: crypto.randomUUID(),
        viewingId,
        buyerName: 'Private Buyer',
        agentPersonalJid: '5491100000001@s.whatsapp.net',
      },
      agentDelivery: {
        state: 'in_flight',
        viewingId,
        claimToken,
        attemptGeneration: 1,
        providerStarted: true,
        providerStartedAt: now.toISOString(),
        providerLeaseExpiresAt: (
          options.leaseExpiresAt ?? new Date(now.getTime() - 1_000)
        ).toISOString(),
      },
    },
  }).returning({ id: jobOutbox.id });
  createdIds.push(row!.id);
  return { outboxId: row!.id, viewingId, claimToken };
}

afterEach(async () => {
  for (const id of createdIds.splice(0)) {
    await db.delete(jobOutbox).where(eq(jobOutbox.id, id));
  }
  for (const id of auditTargetIds.splice(0)) {
    await db.delete(adminAuditLog).where(eq(adminAuditLog.targetId, id));
  }
});

describe('viewing agent delivery operator reconciliation', () => {
  it('returns a bounded redacted status with a hashed lease reference', async () => {
    const seeded = await seedInFlight();
    const status = await getViewingAgentDeliveryStatus(seeded.outboxId);

    expect(status).toMatchObject({
      state: 'in_flight',
      outboxId: seeded.outboxId,
      attemptGeneration: 1,
      providerStarted: true,
    });
    expect(status.leaseReference).toMatch(/^[a-f0-9]{64}$/);
    const serialized = JSON.stringify(status);
    expect(serialized).not.toContain(seeded.claimToken);
    expect(serialized).not.toContain('Private Buyer');
    expect(serialized).not.toContain('5491100000001');
  });

  it('does not expire an active lease when the application clock is fast', async () => {
    const now = await databaseNow();
    const seeded = await seedInFlight({
      leaseExpiresAt: new Date(now.getTime() + 60_000),
    });
    const status = await getViewingAgentDeliveryStatus(seeded.outboxId);
    if (!status.leaseReference) throw new Error('missing lease reference');

    await expect(reconcileViewingAgentDelivery({
      outboxId: seeded.outboxId,
      leaseReference: status.leaseReference,
      reason: 'Provider logs do not yet show a completed request.',
      outcome: { status: 'not_sent' },
    }, {
      now: () => new Date(now.getTime() + 24 * 60 * 60_000),
    })).rejects.toBeInstanceOf(ViewingAgentDeliveryConflictError);
  });

  it('expires a stale lease when the application clock is slow', async () => {
    const now = await databaseNow();
    const seeded = await seedInFlight({
      leaseExpiresAt: new Date(now.getTime() - 60_000),
    });
    const status = await getViewingAgentDeliveryStatus(seeded.outboxId);
    if (!status.leaseReference) throw new Error('missing lease reference');

    await expect(reconcileViewingAgentDelivery({
      outboxId: seeded.outboxId,
      leaseReference: status.leaseReference,
      reason: 'Provider logs confirm that no request was received.',
      outcome: { status: 'not_sent' },
    }, {
      now: () => new Date(now.getTime() - 24 * 60 * 60_000),
    })).resolves.toBe('applied');
  });

  it('reconciles agent reminders under their own dedupe key', async () => {
    const seeded = await seedInFlight({
      kind: 'agent_reminder',
      dedupePrefix: 'viewing-reminder',
    });
    const status = await getViewingAgentDeliveryStatus(seeded.outboxId);
    if (!status.leaseReference) throw new Error('missing lease reference');
    await expect(reconcileViewingAgentDelivery({
      outboxId: seeded.outboxId,
      leaseReference: status.leaseReference,
      reason: 'Provider logs confirm that no request was received.',
      outcome: { status: 'not_sent' },
    })).resolves.toBe('applied');
    const [row] = await db.select().from(jobOutbox)
      .where(eq(jobOutbox.id, seeded.outboxId));
    expect(row?.dedupeKey).toBe(`viewing-reminder_${seeded.viewingId}_reconcile_2`);
  });

  it('makes a confirmed no-call retryable once and rejects a conflicting outcome', async () => {
    const seeded = await seedInFlight();
    const status = await getViewingAgentDeliveryStatus(seeded.outboxId);
    if (!status.leaseReference) throw new Error('missing lease reference');

    await expect(reconcileViewingAgentDelivery({
      outboxId: seeded.outboxId,
      leaseReference: status.leaseReference,
      reason: 'Provider logs confirm that no request was received.',
      outcome: { status: 'not_sent' },
    })).resolves.toBe('applied');
    await expect(reconcileViewingAgentDelivery({
      outboxId: seeded.outboxId,
      leaseReference: status.leaseReference,
      reason: 'Provider logs confirm that no request was received.',
      outcome: { status: 'not_sent' },
    })).resolves.toBe('already_reconciled');

    const [row] = await db.select().from(jobOutbox)
      .where(eq(jobOutbox.id, seeded.outboxId));
    expect(row).toMatchObject({
      status: 'pending',
      dedupeKey: `viewing-request_${seeded.viewingId}_reconcile_2`,
    });
    expect(row?.payload).toMatchObject({
      agentDelivery: {
        state: 'failed',
        errorCode: 'provider_not_called',
        reconciliationOutcome: 'not_sent',
      },
    });

    await expect(reconcileViewingAgentDelivery({
      outboxId: seeded.outboxId,
      leaseReference: status.leaseReference,
      reason: 'Provider later supplied conflicting delivery evidence.',
      outcome: { status: 'accepted', providerMessageId: 'wamid.conflict' },
    })).rejects.toBeInstanceOf(ViewingAgentDeliveryConflictError);
  });

  it('records confirmed provider acceptance idempotently and rejects no-call conflict', async () => {
    const seeded = await seedInFlight();
    auditTargetIds.push(seeded.outboxId);
    const status = await getViewingAgentDeliveryStatus(seeded.outboxId);
    if (!status.leaseReference) throw new Error('missing lease reference');
    const input = {
      outboxId: seeded.outboxId,
      leaseReference: status.leaseReference,
      reason: 'Provider search found the accepted message receipt.',
      outcome: { status: 'accepted' as const, providerMessageId: 'wamid.confirmed' },
      completionAudit: {
        actorUserId: null,
        actorEmail: 'operator@example.com',
        outcome: 'confirmed_sent' as const,
      },
    };
    await expect(reconcileViewingAgentDelivery(input)).resolves.toBe('applied');
    await expect(reconcileViewingAgentDelivery(input)).resolves.toBe('already_reconciled');
    await expect(reconcileViewingAgentDelivery({
      ...input,
      reason: 'Provider evidence cannot support a no-call result now.',
      outcome: { status: 'not_sent' },
      completionAudit: {
        actorUserId: null,
        actorEmail: 'operator@example.com',
        outcome: 'confirmed_not_sent',
      },
    })).rejects.toBeInstanceOf(ViewingAgentDeliveryConflictError);
    const audits = await db.select().from(adminAuditLog)
      .where(eq(adminAuditLog.targetId, seeded.outboxId));
    expect(audits).toHaveLength(1);
    expect(audits[0]?.metadata).toMatchObject({
      outcome: 'confirmed_sent',
      providerMessageReference: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(JSON.stringify(audits[0]?.metadata)).not.toContain('wamid.confirmed');
  });

  it('rolls back reconciliation when completion audit fails, then commits both once on retry', async () => {
    const seeded = await seedInFlight();
    auditTargetIds.push(seeded.outboxId);
    const status = await getViewingAgentDeliveryStatus(seeded.outboxId);
    if (!status.leaseReference) throw new Error('missing lease reference');
    const input = {
      outboxId: seeded.outboxId,
      leaseReference: status.leaseReference,
      reason: 'Provider logs confirm that no request was received.',
      outcome: { status: 'not_sent' as const },
      completionAudit: {
        actorUserId: null,
        actorEmail: 'operator@example.com',
        outcome: 'confirmed_not_sent' as const,
      },
    };

    await expect(reconcileViewingAgentDelivery(input, {
      recordCompletionAudit: async () => {
        throw new Error('injected audit outage');
      },
    })).rejects.toThrow('injected audit outage');
    const [afterFailure] = await db.select().from(jobOutbox)
      .where(eq(jobOutbox.id, seeded.outboxId));
    expect(afterFailure).toMatchObject({
      dedupeKey: `viewing-request_${seeded.viewingId}`,
      status: 'published',
    });
    expect(afterFailure?.payload).toMatchObject({
      agentDelivery: { state: 'in_flight' },
    });

    await expect(reconcileViewingAgentDelivery(input)).resolves.toBe('applied');
    const [settled] = await db.select().from(jobOutbox)
      .where(eq(jobOutbox.id, seeded.outboxId));
    expect(settled?.dedupeKey).toBe(
      `viewing-request_${seeded.viewingId}_reconcile_2`,
    );
    const audits = await db.select().from(adminAuditLog)
      .where(eq(adminAuditLog.targetId, seeded.outboxId));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: 'viewing_agent_delivery.reconciled',
      metadata: {
        outcome: 'confirmed_not_sent',
        leaseReference: status.leaseReference,
        attemptGeneration: 1,
      },
    });
  });

  it('repairs a missing completion audit on an idempotent legacy retry', async () => {
    const seeded = await seedInFlight();
    auditTargetIds.push(seeded.outboxId);
    const status = await getViewingAgentDeliveryStatus(seeded.outboxId);
    if (!status.leaseReference) throw new Error('missing lease reference');
    const base = {
      outboxId: seeded.outboxId,
      leaseReference: status.leaseReference,
      reason: 'Provider logs confirm that no request was received.',
      outcome: { status: 'not_sent' as const },
    };
    await expect(reconcileViewingAgentDelivery(base)).resolves.toBe('applied');
    await expect(reconcileViewingAgentDelivery({
      ...base,
      completionAudit: {
        actorUserId: null,
        actorEmail: 'operator@example.com',
        outcome: 'confirmed_not_sent' as const,
      },
    })).resolves.toBe('already_reconciled');

    const audits = await db.select().from(adminAuditLog)
      .where(eq(adminAuditLog.targetId, seeded.outboxId));
    expect(audits).toHaveLength(1);
    expect(audits[0]?.metadata).toMatchObject({
      leaseReference: status.leaseReference,
      attemptGeneration: 1,
    });
  });
});
