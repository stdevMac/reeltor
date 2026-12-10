import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './client';
import {
  markViewingRequestEmailDelivered,
  OutboxClaimLostError,
} from './job-outbox';
import { jobOutbox } from './schema';

const createdIds: string[] = [];

afterEach(async () => {
  for (const id of createdIds.splice(0)) {
    await db.delete(jobOutbox).where(eq(jobOutbox.id, id));
  }
});

async function seedPublishingRow() {
  const claimToken = crypto.randomUUID();
  const viewingId = crypto.randomUUID();
  const [row] = await db.insert(jobOutbox).values({
    topic: 'viewing-notification',
    dedupeKey: `viewing-request_${viewingId}`,
    status: 'publishing',
    claimToken,
    claimedBy: 'email-test',
    claimedAt: new Date(),
    availableAt: new Date(Date.now() + 30_000),
    payload: {
      notification: {
        kind: 'agent_new_request',
        viewingId,
        userId: crypto.randomUUID(),
      },
      email: { to: 'agent@example.com' },
      agentDelivery: {
        state: 'in_flight',
        claimToken: crypto.randomUUID(),
      },
    },
  }).returning({ id: jobOutbox.id });
  createdIds.push(row!.id);
  return { id: row!.id, claimToken, viewingId };
}

describe('viewing request email outbox substep', () => {
  it('claim-fences completion and preserves concurrent agent delivery state', async () => {
    const seeded = await seedPublishingRow();
    const acceptedAt = new Date('2026-07-22T12:00:00.000Z');

    await markViewingRequestEmailDelivered(
      seeded.id,
      seeded.claimToken,
      `viewing-request_${seeded.viewingId}`,
      acceptedAt,
    );

    const [row] = await db.select({ payload: jobOutbox.payload })
      .from(jobOutbox).where(eq(jobOutbox.id, seeded.id));
    expect(row?.payload).toMatchObject({
      emailDelivery: {
        state: 'accepted',
        idempotencyKey: `viewing-request_${seeded.viewingId}`,
        acceptedAt: acceptedAt.toISOString(),
      },
      agentDelivery: { state: 'in_flight' },
    });

    await expect(markViewingRequestEmailDelivered(
      seeded.id,
      crypto.randomUUID(),
      `viewing-request_${seeded.viewingId}`,
      acceptedAt,
    )).rejects.toBeInstanceOf(OutboxClaimLostError);
  });
});
