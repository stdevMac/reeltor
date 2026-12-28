import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { ViewingNotificationOutboxPayload } from '../src/outbox-publisher.js';
import { resolveViewingCompositeTestDatabaseUrl } from './viewing-composite-test-database-url.js';

// Hard fence before any DB client import or mutation. This destructive suite
// has no shared reeltor_test fallback.
process.env.DATABASE_URL = resolveViewingCompositeTestDatabaseUrl();

type DbModule = typeof import('@reeltor/db');
type PublisherModule = typeof import('../src/outbox-publisher.js');

let dbm: DbModule;
let createBullMqPublishers: PublisherModule['createBullMqPublishers'];
let runOutboxBatch: PublisherModule['runOutboxBatch'];

const createdIds: string[] = [];

beforeAll(async () => {
  const globals = globalThis as {
    __reeltorDb__?: unknown;
    __reeltorPgClient__?: { end?: () => Promise<void> };
  };
  await globals.__reeltorPgClient__?.end?.().catch(() => {});
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  vi.resetModules();
  dbm = await import('@reeltor/db');
  ({ createBullMqPublishers, runOutboxBatch } = await import(
    '../src/outbox-publisher.js'
  ));
  // This suite is required to run only against its dedicated disposable DB.
  // Start from an empty outbox so the batch cannot claim another suite's row.
  await dbm.db.delete(dbm.jobOutbox);
}, 30_000);

afterEach(async () => {
  for (const id of createdIds.splice(0)) {
    await dbm.db.delete(dbm.jobOutbox).where(eq(dbm.jobOutbox.id, id));
  }
});

describe('viewing notification composite reconciliation', () => {
  it('retries only WA after email succeeded and the ambiguous WA send is confirmed not sent', async () => {
    const viewingId = crypto.randomUUID();
    const originalKey = `viewing-request_${viewingId}`;
    const [seeded] = await dbm.db.insert(dbm.jobOutbox).values({
      topic: 'viewing-notification',
      dedupeKey: originalKey,
      status: 'pending',
      availableAt: new Date('2026-07-22T12:00:00.000Z'),
      payload: {
        notification: {
          kind: 'agent_new_request',
          userId: crypto.randomUUID(),
          viewingId,
          buyerName: 'Ana',
          startAtIso: '2026-08-08T17:00:00.000Z',
          listingLabel: '123 Main',
          agentPersonalJid: '5491100000001@s.whatsapp.net',
          inboxUrl: 'https://example.com/en/app/inbox',
          agentTimezone: 'UTC',
          locale: 'en',
        },
        email: {
          to: 'agent@example.com',
          agentDisplayName: 'Maya',
          agentLocale: 'en',
          buyerName: 'Ana',
          whenText: 'Sat, 8 Aug, 17:00',
          listingLabel: '123 Main',
          inboxHref: 'https://example.com/en/app/inbox',
        },
        emailDelivery: { state: 'pending', idempotencyKey: originalKey },
      },
    }).returning({ id: dbm.jobOutbox.id });
    createdIds.push(seeded!.id);

    const publishViewingNotification = vi.fn(
      async (_data: ViewingNotificationOutboxPayload, _jobId: string) => {},
    );
    const sendViewingRequestEmail = vi.fn(async () => {});
    const publishers = createBullMqPublishers({
      addScrapeListing: vi.fn(),
      addImportPhotos: vi.fn(),
      addExpandImportBatch: vi.fn(),
      addClassifyPhoto: vi.fn(),
      publishWaOutbound: vi.fn(),
      publishThreadResume: vi.fn(async () => {}),
      sendAssistantSupportEmail: vi.fn(),
      publishViewingNotification,
      sendViewingRequestEmail,
      markViewingRequestEmailDelivered: dbm.markViewingRequestEmailDelivered,
      addViewingReminder: vi.fn(),
      cancelViewingReminder: vi.fn(),
      addProcessVideo: vi.fn(),
      addVideoTerminalSettlement: vi.fn(),
      addCalendarEventSync: vi.fn(),
    });

    await runOutboxBatch({
      workerId: 'viewing-composite-test',
      now: new Date('2026-07-22T12:00:01.000Z'),
      limit: 1,
      publishers,
      log: vi.fn(),
    });
    expect(publishViewingNotification).toHaveBeenCalledTimes(1);
    expect(sendViewingRequestEmail).toHaveBeenCalledTimes(1);

    const [afterEmail] = await dbm.db.select({ payload: dbm.jobOutbox.payload })
      .from(dbm.jobOutbox).where(eq(dbm.jobOutbox.id, seeded!.id));
    const claimToken = crypto.randomUUID();
    await dbm.db.update(dbm.jobOutbox).set({
      payload: {
        ...(afterEmail!.payload as Record<string, unknown>),
        agentDelivery: {
          state: 'in_flight',
          viewingId,
          claimToken,
          attemptGeneration: 1,
          providerStarted: true,
          providerStartedAt: '2000-01-01T00:00:00.000Z',
          providerLeaseExpiresAt: '2000-01-01T00:05:00.000Z',
        },
      },
    }).where(eq(dbm.jobOutbox.id, seeded!.id));
    const status = await dbm.getViewingAgentDeliveryStatus(seeded!.id);
    if (!status.leaseReference) throw new Error('missing reconciliation lease');

    // Reconcile must use an injected clock. Without it, availableAt is set from
    // PostgreSQL wall time; the second batch's fixed `now` then falls behind
    // wall clock (after 2026-07-23T12:00:01Z) and never reclaims the row.
    const reconciledAt = new Date('2026-07-23T12:00:00.000Z');
    await dbm.reconcileViewingAgentDelivery({
      outboxId: seeded!.id,
      leaseReference: status.leaseReference,
      reason: 'Provider logs confirm that no request was received.',
      outcome: { status: 'not_sent' },
    }, { now: () => reconciledAt });
    await runOutboxBatch({
      workerId: 'viewing-composite-test',
      now: new Date('2026-07-23T12:00:01.000Z'),
      limit: 1,
      publishers,
      log: vi.fn(),
    });

    expect(publishViewingNotification).toHaveBeenCalledTimes(2);
    expect(publishViewingNotification.mock.calls.map((call) => call[1])).toEqual([
      originalKey,
      `viewing-request_${viewingId}_reconcile_2`,
    ]);
    expect(sendViewingRequestEmail).toHaveBeenCalledTimes(1);
    const [settled] = await dbm.db.select().from(dbm.jobOutbox)
      .where(eq(dbm.jobOutbox.id, seeded!.id));
    expect(settled).toMatchObject({ status: 'published' });
    expect(settled?.payload).toMatchObject({
      emailDelivery: { state: 'accepted', idempotencyKey: originalKey },
      agentDelivery: { state: 'failed', reconciliationOutcome: 'not_sent' },
    });
  });
});
