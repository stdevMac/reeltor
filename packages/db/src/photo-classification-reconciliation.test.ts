import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from './client';
import {
  adminAuditLog,
  jobOutbox,
  listingPhotos,
  listings,
  users,
} from './schema';

const OPERATOR_AUDIT = {
  actorUserId: '00000000-0000-4000-8000-000000000001',
  actorEmail: 'classification-operator@test.local',
};

type ReconciliationService = {
  getPhotoClassificationOperatorStatus?: (photoId: string) => Promise<{
    state: string;
    attemptReference: string | null;
    [key: string]: unknown;
  }>;
  reconcilePhotoClassificationOperator?: (input: {
    photoId: string;
    attemptReference: string;
    reason: string;
    outcome:
      | { status: 'accepted'; roomTag: 'kitchen' | 'bedroom' }
      | { status: 'not_completed' };
    audit: typeof OPERATOR_AUDIT;
  }, deps?: {
    recordCompletionAudit?: (input: Record<string, unknown>) => Promise<void>;
  }) => Promise<'applied' | 'already_reconciled'>;
};

const createdUserIds: string[] = [];
const createdPhotoIds: string[] = [];

async function service(): Promise<Required<ReconciliationService>> {
  const module = (await import('./index')) as ReconciliationService;
  expect(module.getPhotoClassificationOperatorStatus).toBeTypeOf('function');
  expect(module.reconcilePhotoClassificationOperator).toBeTypeOf('function');
  if (
    !module.getPhotoClassificationOperatorStatus ||
    !module.reconcilePhotoClassificationOperator
  ) {
    throw new Error('photo classification reconciliation is unavailable');
  }
  return {
    getPhotoClassificationOperatorStatus:
      module.getPhotoClassificationOperatorStatus,
    reconcilePhotoClassificationOperator:
      module.reconcilePhotoClassificationOperator,
  };
}

async function seedUnknown() {
  const [user] = await db
    .insert(users)
    .values({ email: `classification-reconcile-${randomUUID()}@test.local` })
    .returning();
  if (!user) throw new Error('user seed failed');
  createdUserIds.push(user.id);
  const [listing] = await db
    .insert(listings)
    .values({
      userId: user.id,
      slug: `classification-reconcile-${randomUUID()}`,
      addressFull: '909 Operator Review Street',
    })
    .returning();
  if (!listing) throw new Error('listing seed failed');
  const attemptToken = randomUUID();
  const [photo] = await db
    .insert(listingPhotos)
    .values({
      listingId: listing.id,
      r2Key: `uploads/${user.id}/${randomUUID()}.jpg`,
      classificationStatus: 'failed',
      classificationError: 'classification_outcome_unknown',
      classificationProviderState: 'outcome_unknown',
      classificationProviderAttemptToken: attemptToken,
      classificationProviderStartedAt: new Date(),
    })
    .returning();
  if (!photo) throw new Error('photo seed failed');
  createdPhotoIds.push(photo.id);
  return { user, listing, photo, attemptToken };
}

async function seedRecorded() {
  const [user] = await db
    .insert(users)
    .values({ email: `classification-recorded-${randomUUID()}@test.local` })
    .returning();
  if (!user) throw new Error('user seed failed');
  createdUserIds.push(user.id);
  const [listing] = await db
    .insert(listings)
    .values({
      userId: user.id,
      slug: `classification-recorded-${randomUUID()}`,
      addressFull: '910 Durable Result Avenue',
    })
    .returning();
  if (!listing) throw new Error('listing seed failed');
  const attemptToken = randomUUID();
  const [photo] = await db
    .insert(listingPhotos)
    .values({
      listingId: listing.id,
      r2Key: `uploads/${user.id}/${randomUUID()}.jpg`,
      classificationProviderState: 'result_recorded',
      classificationProviderAttemptToken: attemptToken,
      classificationProviderStartedAt: new Date(),
      classificationProviderResult: 'kitchen',
    })
    .returning();
  if (!photo) throw new Error('photo seed failed');
  createdPhotoIds.push(photo.id);
  return { user, listing, photo, attemptToken };
}

afterEach(async () => {
  const photoIds = createdPhotoIds.splice(0);
  if (photoIds.length > 0) {
    await db
      .delete(adminAuditLog)
      .where(inArray(adminAuditLog.targetId, photoIds));
  }
  const userIds = createdUserIds.splice(0);
  if (userIds.length === 0) return;
  const listingRows = await db
    .select({ id: listings.id })
    .from(listings)
    .where(inArray(listings.userId, userIds));
  const listingIds = listingRows.map((row) => row.id);
  if (listingIds.length > 0) {
    await db.delete(listingPhotos).where(inArray(listingPhotos.listingId, listingIds));
    await db.delete(jobOutbox).where(eq(jobOutbox.topic, 'classify-photo'));
    await db.delete(listings).where(inArray(listings.id, listingIds));
  }
  await db.delete(users).where(inArray(users.id, userIds));
});

describe('photo classification operator reconciliation', () => {
  it('returns redacted status and accepts an exact provider result without replay', async () => {
    const seeded = await seedUnknown();
    const api = await service();
    const status = await api.getPhotoClassificationOperatorStatus(
      seeded.photo.id,
    );
    expect(status).toMatchObject({
      state: 'outcome_unknown',
      attemptReference: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    const serialized = JSON.stringify(status);
    expect(serialized).not.toContain(seeded.attemptToken);
    expect(serialized).not.toContain(seeded.photo.r2Key);

    await expect(
      api.reconcilePhotoClassificationOperator({
        photoId: seeded.photo.id,
        attemptReference: status.attemptReference!,
        reason: 'OpenRouter evidence confirms a kitchen classification.',
        outcome: { status: 'accepted', roomTag: 'kitchen' },
        audit: OPERATOR_AUDIT,
      }),
    ).resolves.toBe('applied');

    const [photo] = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.id, seeded.photo.id));
    expect(photo).toMatchObject({
      classificationStatus: 'classified',
      classificationProviderState: 'succeeded',
      classificationProviderResult: 'kitchen',
      roomTag: 'kitchen',
      classificationError: null,
      classificationProviderReconciliationOutcome: 'accepted',
    });
  });

  it('advances generation once only when provider evidence confirms no completion', async () => {
    const seeded = await seedUnknown();
    const api = await service();
    const status = await api.getPhotoClassificationOperatorStatus(
      seeded.photo.id,
    );
    if (!status.attemptReference) throw new Error('missing attempt reference');
    const input = {
      photoId: seeded.photo.id,
      attemptReference: status.attemptReference,
      reason: 'Provider logs confirm the request never completed.',
      outcome: { status: 'not_completed' as const },
      audit: OPERATOR_AUDIT,
    };
    await expect(
      api.reconcilePhotoClassificationOperator(input),
    ).resolves.toBe('applied');

    const [photo] = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.id, seeded.photo.id));
    expect(photo).toMatchObject({
      classificationStatus: 'pending',
      classificationGeneration: 2,
      classificationProviderState: 'not_started',
      classificationProviderAttemptToken: null,
      classificationProviderReconciliationOutcome: 'not_completed',
    });
    const [event] = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.dedupeKey, `classify-photo_${seeded.photo.id}_g2`));
    expect(event?.payload).toMatchObject({
      photoId: seeded.photo.id,
      userId: seeded.user.id,
      orgId: null,
      listingId: seeded.listing.id,
      classificationGeneration: 2,
    });

    await expect(
      api.reconcilePhotoClassificationOperator(input),
    ).resolves.toBe('already_reconciled');
  });

  it('never discards or requeues a durable result_recorded provider outcome', async () => {
    const seeded = await seedRecorded();
    const api = await service();
    const status = await api.getPhotoClassificationOperatorStatus(
      seeded.photo.id,
    );
    if (!status.attemptReference) throw new Error('missing attempt reference');

    await expect(
      api.reconcilePhotoClassificationOperator({
        photoId: seeded.photo.id,
        attemptReference: status.attemptReference,
        reason: 'Provider logs incorrectly claim no completion occurred.',
        outcome: { status: 'not_completed' },
        audit: OPERATOR_AUDIT,
      }),
    ).rejects.toMatchObject({
      name: 'PhotoClassificationReconciliationConflictError',
    });
    await expect(
      api.reconcilePhotoClassificationOperator({
        photoId: seeded.photo.id,
        attemptReference: status.attemptReference,
        reason: 'Provider evidence names a conflicting room classification.',
        outcome: { status: 'accepted', roomTag: 'bedroom' },
        audit: OPERATOR_AUDIT,
      }),
    ).rejects.toMatchObject({
      name: 'PhotoClassificationReconciliationConflictError',
    });

    const [unchanged] = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.id, seeded.photo.id));
    expect(unchanged).toMatchObject({
      classificationStatus: 'pending',
      classificationGeneration: 1,
      classificationProviderState: 'result_recorded',
      classificationProviderAttemptToken: seeded.attemptToken,
      classificationProviderResult: 'kitchen',
    });
    expect(
      await db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.dedupeKey, `classify-photo_${seeded.photo.id}_g2`)),
    ).toHaveLength(0);

    await expect(
      api.reconcilePhotoClassificationOperator({
        photoId: seeded.photo.id,
        attemptReference: status.attemptReference,
        reason: 'Durable provider result confirms the kitchen classification.',
        outcome: { status: 'accepted', roomTag: 'kitchen' },
        audit: OPERATOR_AUDIT,
      }),
    ).resolves.toBe('applied');
  });

  it('rolls back reconciliation and outbox when completion audit fails, then records one atomic completion', async () => {
    const seeded = await seedUnknown();
    const api = await service();
    const status = await api.getPhotoClassificationOperatorStatus(
      seeded.photo.id,
    );
    if (!status.attemptReference) throw new Error('missing attempt reference');
    const input = {
      photoId: seeded.photo.id,
      attemptReference: status.attemptReference,
      reason: 'Provider logs confirm the request never completed.',
      outcome: { status: 'not_completed' as const },
      audit: OPERATOR_AUDIT,
    };

    await expect(
      api.reconcilePhotoClassificationOperator(input, {
        recordCompletionAudit: async () => {
          throw new Error('simulated audit persistence failure');
        },
      }),
    ).rejects.toThrow('simulated audit persistence failure');

    const [rolledBack] = await db
      .select()
      .from(listingPhotos)
      .where(eq(listingPhotos.id, seeded.photo.id));
    expect(rolledBack).toMatchObject({
      classificationStatus: 'failed',
      classificationGeneration: 1,
      classificationProviderState: 'outcome_unknown',
      classificationProviderReconciliationOutcome: null,
    });
    expect(
      await db
        .select()
        .from(jobOutbox)
        .where(eq(jobOutbox.dedupeKey, `classify-photo_${seeded.photo.id}_g2`)),
    ).toHaveLength(0);

    await expect(api.reconcilePhotoClassificationOperator(input)).resolves.toBe(
      'applied',
    );
    await db
      .delete(adminAuditLog)
      .where(
        and(
          eq(adminAuditLog.targetId, seeded.photo.id),
          eq(adminAuditLog.action, 'photo_classification.reconciled'),
        ),
      );
    expect(
      await db
        .select()
        .from(adminAuditLog)
        .where(eq(adminAuditLog.targetId, seeded.photo.id)),
    ).toHaveLength(0);
    await expect(api.reconcilePhotoClassificationOperator(input)).resolves.toBe(
      'already_reconciled',
    );
    await expect(api.reconcilePhotoClassificationOperator(input)).resolves.toBe(
      'already_reconciled',
    );
    const audits = await db
      .select()
      .from(adminAuditLog)
      .where(
        and(
          eq(adminAuditLog.targetId, seeded.photo.id),
          eq(adminAuditLog.action, 'photo_classification.reconciled'),
        ),
      );
    expect(audits).toHaveLength(1);
  });
});
