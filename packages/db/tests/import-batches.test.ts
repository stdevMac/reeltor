import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/client';
import { jobOutbox, users } from '../src/schema';
import {
  ImportBatchWorkspaceAuthorizationError,
  createImportBatchWithExpandOutbox,
  listImportBatchItems,
  loadImportBatch,
  markImportBatchFailed,
} from '../src/import-batches';

const rnd = () => Math.random().toString(36).slice(2, 10);

async function seedUser(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed user failed');
  return u.id;
}

describe('createImportBatchWithExpandOutbox', () => {
  it('creates a pending batch and its expand outbox event in one transaction', async () => {
    const userId = await seedUser();
    const { id } = await createImportBatchWithExpandOutbox({
      userId,
      orgId: null,
      profileUrl: 'https://www.bayut.com/brokers/acme-1234',
      source: 'bayut',
    });

    const batch = await loadImportBatch(id, userId, null);
    expect(batch?.status).toBe('pending');
    expect(batch?.source).toBe('bayut');

    const [event] = await db
      .select({ topic: jobOutbox.topic, dedupeKey: jobOutbox.dedupeKey })
      .from(jobOutbox)
      .where(eq(jobOutbox.dedupeKey, `expand-import-batch_${id}`));
    expect(event?.topic).toBe('expand-import-batch');
    expect(await listImportBatchItems(id)).toEqual([]);
  });

  it('refuses a workspace the actor is not currently in', async () => {
    const userId = await seedUser();
    await expect(
      createImportBatchWithExpandOutbox({
        userId,
        orgId: '00000000-0000-0000-0000-000000000001',
        profileUrl: 'https://www.bayut.com/brokers/acme-1234',
        source: 'bayut',
      }),
    ).rejects.toBeInstanceOf(ImportBatchWorkspaceAuthorizationError);
  });

  it('hides a batch from a different user', async () => {
    const owner = await seedUser();
    const stranger = await seedUser();
    const { id } = await createImportBatchWithExpandOutbox({
      userId: owner,
      orgId: null,
      profileUrl: 'https://www.zonaprop.com.ar/inmobiliarias/acme',
      source: 'zonaprop',
    });
    expect(await loadImportBatch(id, stranger, null)).toBeNull();
  });

  it('records a terminal failure code the agent can be shown', async () => {
    const userId = await seedUser();
    const { id } = await createImportBatchWithExpandOutbox({
      userId,
      orgId: null,
      profileUrl: 'https://www.rightmove.co.uk/estate-agents/agent/acme',
      source: 'rightmove',
    });
    await markImportBatchFailed(id, 'blocked_by_portal');
    const batch = await loadImportBatch(id, userId, null);
    expect(batch?.status).toBe('failed');
    expect(batch?.failureCode).toBe('blocked_by_portal');
  });
});
