import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { db } from './client';
import {
  recordAdminAction,
  type AdminActionInput,
} from './admin-audit';
import { insertOutbox } from './job-outbox';
import { adminAuditLog, listingPhotos, listings } from './schema';

const ROOM_TAGS = [
  'general',
  'kitchen',
  'bathroom',
  'bedroom',
  'living',
  'dining',
  'balcony',
  'hallway',
  'exterior',
  'pool',
  'garage',
  'laundry',
  'closet',
  'office',
] as const;
type RoomTag = (typeof ROOM_TAGS)[number];

function tokenReference(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export class PhotoClassificationReconciliationConflictError extends Error {
  constructor(readonly photoId: string) {
    super(`photo classification reconciliation conflicts: ${photoId}`);
    this.name = 'PhotoClassificationReconciliationConflictError';
  }
}

export async function getPhotoClassificationOperatorStatus(photoId: string) {
  const [row] = await db
    .select({
      photoId: listingPhotos.id,
      listingId: listingPhotos.listingId,
      generation: listingPhotos.classificationGeneration,
      state: listingPhotos.classificationProviderState,
      attemptToken: listingPhotos.classificationProviderAttemptToken,
      providerStartedAt: listingPhotos.classificationProviderStartedAt,
      providerResult: listingPhotos.classificationProviderResult,
      errorCode: listingPhotos.classificationError,
      reconciliationOutcome:
        listingPhotos.classificationProviderReconciliationOutcome,
      reconciledAttemptReference:
        listingPhotos.classificationProviderReconciledAttemptReference,
      reconciledAt: listingPhotos.classificationProviderReconciledAt,
    })
    .from(listingPhotos)
    .where(eq(listingPhotos.id, photoId))
    .limit(1);
  if (!row) return { state: 'not_found' as const, photoId };
  return {
    state: row.state,
    photoId: row.photoId,
    listingId: row.listingId,
    generation: row.generation,
    attemptReference: row.attemptToken
      ? tokenReference(row.attemptToken)
      : row.reconciledAttemptReference,
    providerStartedAt: row.providerStartedAt,
    providerResult: row.providerResult,
    errorCode: row.errorCode,
    reconciliationOutcome: row.reconciliationOutcome,
    reconciledAt: row.reconciledAt,
  };
}

export async function reconcilePhotoClassificationOperator(input: {
  photoId: string;
  attemptReference: string;
  reason: string;
  outcome:
    | { status: 'accepted'; roomTag: RoomTag }
    | { status: 'not_completed' };
  audit: {
    actorUserId: string | null;
    actorEmail: string;
  };
}, deps: {
  recordCompletionAudit?: (input: AdminActionInput) => Promise<void>;
} = {}): Promise<'applied' | 'already_reconciled'> {
  const reason = input.reason.trim();
  if (
    reason.length < 12 ||
    reason.length > 500 ||
    /[\x00-\x1f\x7f]/u.test(reason)
  ) {
    throw new Error('reconciliation reason must be 12-500 single-line characters');
  }
  if (
    input.outcome.status === 'accepted' &&
    !(ROOM_TAGS as readonly string[]).includes(input.outcome.roomTag)
  ) {
    throw new Error('accepted reconciliation requires a valid room tag');
  }

  return db.transaction(async (tx) => {
    const recordCompletionAudit =
      deps.recordCompletionAudit ?? recordAdminAction;
    const completionOutcome =
      input.outcome.status === 'accepted'
        ? 'confirmed_success'
        : 'confirmed_not_completed';
    const completionMetadata = {
      attemptReference: input.attemptReference,
      outcome: completionOutcome,
      ...(input.outcome.status === 'accepted'
        ? { roomTag: input.outcome.roomTag }
        : {}),
    };
    const ensureCompletionAudit = async (photoId: string): Promise<void> => {
      const [existing] = await tx
        .select({ id: adminAuditLog.id })
        .from(adminAuditLog)
        .where(
          and(
            eq(adminAuditLog.action, 'photo_classification.reconciled'),
            eq(adminAuditLog.targetType, 'listing_photo'),
            eq(adminAuditLog.targetId, photoId),
            sql`${adminAuditLog.metadata} ->> 'attemptReference' = ${input.attemptReference}`,
            sql`${adminAuditLog.metadata} ->> 'outcome' = ${completionOutcome}`,
          ),
        )
        .limit(1);
      if (existing) return;
      await recordCompletionAudit({
        actorUserId: input.audit.actorUserId,
        actorEmail: input.audit.actorEmail,
        action: 'photo_classification.reconciled',
        targetType: 'listing_photo',
        targetId: photoId,
        metadata: completionMetadata,
        tx,
      });
    };
    const [row] = await tx
      .select({
        photoId: listingPhotos.id,
        listingId: listingPhotos.listingId,
        userId: listings.userId,
        orgId: listings.orgId,
        generation: listingPhotos.classificationGeneration,
        state: listingPhotos.classificationProviderState,
        attemptToken: listingPhotos.classificationProviderAttemptToken,
        providerResult: listingPhotos.classificationProviderResult,
        claimExpired: sql<boolean>`
          ${listingPhotos.classificationClaimToken} IS NULL
          OR ${listingPhotos.classificationClaimExpiresAt} <= clock_timestamp()
        `,
        reconciliationOutcome:
          listingPhotos.classificationProviderReconciliationOutcome,
        reconciledAttemptReference:
          listingPhotos.classificationProviderReconciledAttemptReference,
      })
      .from(listingPhotos)
      .innerJoin(listings, eq(listings.id, listingPhotos.listingId))
      .where(eq(listingPhotos.id, input.photoId))
      .for('update')
      .limit(1);
    if (!row) {
      throw new PhotoClassificationReconciliationConflictError(input.photoId);
    }
    const currentReference = row.attemptToken
      ? tokenReference(row.attemptToken)
      : row.reconciledAttemptReference;
    const sameAccepted =
      row.reconciliationOutcome === 'accepted' &&
      input.outcome.status === 'accepted' &&
      row.providerResult === input.outcome.roomTag &&
      row.reconciledAttemptReference === input.attemptReference;
    const sameNotCompleted =
      row.reconciliationOutcome === 'not_completed' &&
      input.outcome.status === 'not_completed' &&
      row.reconciledAttemptReference === input.attemptReference;
    if (sameAccepted || sameNotCompleted) {
      await ensureCompletionAudit(row.photoId);
      return 'already_reconciled';
    }
    if (
      row.reconciliationOutcome !== null ||
      !currentReference ||
      currentReference !== input.attemptReference ||
      !(
        row.state === 'outcome_unknown' ||
        row.state === 'result_recorded' ||
        (row.state === 'in_flight' && row.claimExpired)
      )
    ) {
      throw new PhotoClassificationReconciliationConflictError(input.photoId);
    }
    if (
      row.state === 'result_recorded' &&
      (input.outcome.status !== 'accepted' ||
        row.providerResult !== input.outcome.roomTag)
    ) {
      // A durable result is authoritative evidence. It may only be finalized
      // as recorded; operator reconciliation must never erase it or pay again.
      throw new PhotoClassificationReconciliationConflictError(input.photoId);
    }

    const now = new Date();
    if (input.outcome.status === 'accepted') {
      await tx
        .update(listingPhotos)
        .set({
          roomTag: input.outcome.roomTag,
          classificationStatus: 'classified',
          classificationError: null,
          classificationClaimToken: null,
          classificationClaimProtocolVersion: null,
          classificationClaimExpiresAt: null,
          classificationProviderState: 'succeeded',
          classificationProviderResult: input.outcome.roomTag,
          classificationProviderReconciliationOutcome: 'accepted',
          classificationProviderReconciliationReason: reason,
          classificationProviderReconciledAttemptReference:
            input.attemptReference,
          classificationProviderReconciledAt: now,
          classifiedAt: now,
        })
        .where(eq(listingPhotos.id, row.photoId));
      await ensureCompletionAudit(row.photoId);
      return 'applied';
    }

    const nextGeneration = row.generation + 1;
    await tx
      .update(listingPhotos)
      .set({
        classificationStatus: 'pending',
        classificationGeneration: nextGeneration,
        classificationError: null,
        classificationClaimToken: null,
        classificationClaimProtocolVersion: null,
        classificationClaimExpiresAt: null,
        classificationProviderState: 'not_started',
        classificationProviderAttemptToken: null,
        classificationProviderStartedAt: null,
        classificationProviderResult: null,
        classificationProviderReconciliationOutcome: 'not_completed',
        classificationProviderReconciliationReason: reason,
        classificationProviderReconciledAttemptReference:
          input.attemptReference,
        classificationProviderReconciledAt: now,
        classifiedAt: null,
      })
      .where(eq(listingPhotos.id, row.photoId));
    await insertOutbox(tx, {
      topic: 'classify-photo',
      dedupeKey: `classify-photo_${row.photoId}_g${nextGeneration}`,
      payload: {
        photoId: row.photoId,
        userId: row.userId,
        orgId: row.orgId,
        listingId: row.listingId,
        classificationGeneration: nextGeneration,
      },
    });
    await ensureCompletionAudit(row.photoId);
    return 'applied';
  });
}
