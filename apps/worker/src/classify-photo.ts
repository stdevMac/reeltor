/**
 * Worker-owned classify-photo job processor for outbox-published BullMQ jobs
 * (PIPE-01).
 */
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import {
  db,
  jobOutbox,
  listingPhotos,
  listings,
  organizations,
} from '@reeltor/db';
import {
  classifyPhoto,
  PhotoClassificationError,
  ROOM_TAGS,
  type RoomTag,
} from '@reeltor/media/classify-photo';
import {
  durableJobScopeMatches,
  durableJobScopePredicateWithOwnerTransition,
  reconcileDurableJobScope,
} from './durable-job-scope.js';

export type ClassifyPhotoJobData = {
  photoId: string;
  userId: string;
  orgId: string | null;
  listingId: string;
  classificationGeneration: number;
};

export type ClassifyPhotoResult =
  | { ok: true; tag: RoomTag }
  | { ok: false; error: string; skipped?: boolean };

export const PUBLIC_CLASSIFICATION_ERROR_CODES = [
  'classification_configuration_unavailable',
  'classification_provider_unavailable',
  'classification_invalid_response',
  'classification_outcome_unknown',
  'classification_claim_expired',
  'classification_internal_error',
] as const;
export type PublicClassificationErrorCode =
  (typeof PUBLIC_CLASSIFICATION_ERROR_CODES)[number];

export const CLASSIFICATION_CLAIM_LEASE_MINUTES = 5;
export const CLASSIFICATION_CLAIM_HEARTBEAT_MS = 60_000;

export type ClassifyPhotoProcessOptions = {
  isFinalAttempt?: boolean;
  heartbeatEveryMs?: number;
  onClaim?: (claimToken: string) => Promise<void>;
};

function isRoomTag(value: unknown): value is RoomTag {
  return (
    typeof value === 'string' &&
    (ROOM_TAGS as readonly string[]).includes(value)
  );
}

function normalizeClassificationError(
  err: unknown,
): PublicClassificationErrorCode {
  if (err instanceof PhotoClassificationError) {
    switch (err.code) {
      case 'missing_openrouter_key':
        return 'classification_configuration_unavailable';
      case 'openrouter_http_error':
        return 'classification_provider_unavailable';
      case 'openrouter_invalid_response':
        return 'classification_invalid_response';
      case 'openrouter_request_failed':
        return 'classification_outcome_unknown';
    }
  }
  return 'classification_internal_error';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseBaseJobData(data: unknown): Omit<
  ClassifyPhotoJobData,
  'classificationGeneration'
> | null {
  if (!isRecord(data)) return null;
  if (
    typeof data.photoId !== 'string' ||
    data.photoId.length === 0 ||
    typeof data.userId !== 'string' ||
    data.userId.length === 0 ||
    !(data.orgId === null ||
      (typeof data.orgId === 'string' && data.orgId.length > 0)) ||
    typeof data.listingId !== 'string' ||
    data.listingId.length === 0
  ) {
    return null;
  }
  return {
    photoId: data.photoId,
    userId: data.userId,
    orgId: data.orgId,
    listingId: data.listingId,
  };
}

/**
 * Rolling-deploy compatibility for jobs already persisted in Redis before
 * generation fencing shipped. Only the deterministic generation-one job id,
 * matching durable outbox identity, and matching generation-one photo can
 * authorize normalization. Any mismatch fails closed.
 */
export async function normalizeClassifyPhotoJobData(
  data: unknown,
  persistedJobId: string | undefined,
): Promise<ClassifyPhotoJobData | null> {
  const base = parseBaseJobData(data);
  if (!base || !isRecord(data)) return null;
  if (
    Number.isSafeInteger(data.classificationGeneration) &&
    (data.classificationGeneration as number) >= 1
  ) {
    return {
      ...base,
      classificationGeneration: data.classificationGeneration as number,
    };
  }
  if (data.classificationGeneration !== undefined) return null;

  const expectedJobId = `classify-photo_${base.photoId}`;
  if (persistedJobId !== expectedJobId) return null;
  const [authority] = await db
    .select({
      photoId: listingPhotos.id,
      listingId: listingPhotos.listingId,
      generation: listingPhotos.classificationGeneration,
      outboxPayload: jobOutbox.payload,
    })
    .from(listingPhotos)
    .innerJoin(
      jobOutbox,
      and(
        eq(jobOutbox.topic, 'classify-photo'),
        eq(jobOutbox.dedupeKey, expectedJobId),
      ),
    )
    .where(
      and(
        eq(listingPhotos.id, base.photoId),
        eq(listingPhotos.listingId, base.listingId),
        eq(listingPhotos.classificationGeneration, 1),
      ),
    )
    .limit(1);
  if (!authority || !isRecord(authority.outboxPayload)) return null;
  const payload = authority.outboxPayload;
  if (
    payload.photoId !== base.photoId ||
    payload.userId !== base.userId ||
    payload.orgId !== base.orgId ||
    payload.listingId !== base.listingId ||
    payload.classificationGeneration !== 1
  ) {
    return null;
  }
  return { ...base, classificationGeneration: 1 };
}

/**
 * Load the photo, run Gemini-vision classification, and update
 * classification_status / room_tag (or mark failed).
 */
export async function processClassifyPhoto(
  data: ClassifyPhotoJobData,
  options: ClassifyPhotoProcessOptions = {},
): Promise<ClassifyPhotoResult> {
  const { photoId, listingId } = data;

  const [photo] = await db
    .select({
      id: listingPhotos.id,
      listingId: listingPhotos.listingId,
      r2Key: listingPhotos.r2Key,
      roomTag: listingPhotos.roomTag,
      classificationStatus: listingPhotos.classificationStatus,
      classificationGeneration: listingPhotos.classificationGeneration,
      classificationClaimToken: listingPhotos.classificationClaimToken,
      classificationClaimExpiresAt:
        listingPhotos.classificationClaimExpiresAt,
      classificationProviderState:
        listingPhotos.classificationProviderState,
      classificationProviderResult:
        listingPhotos.classificationProviderResult,
      userId: listings.userId,
      orgId: listings.orgId,
      teamOwnerUserId: organizations.ownerUserId,
    })
    .from(listingPhotos)
    .innerJoin(listings, eq(listingPhotos.listingId, listings.id))
    .leftJoin(organizations, eq(organizations.id, listings.orgId))
    .where(
      and(
        eq(listingPhotos.id, photoId),
        eq(listingPhotos.listingId, listingId),
      ),
    )
    .limit(1);

  const effectiveScope = photo
    ? reconcileDurableJobScope(photo, data, photo.teamOwnerUserId)
    : null;

  if (
    !photo ||
    photo.listingId !== listingId ||
    !effectiveScope ||
    !durableJobScopeMatches(photo, effectiveScope)
  ) {
    console.warn(`[classify-photo] photo ${photoId} not found, skipping`);
    return { ok: false, error: 'photo_not_found', skipped: true };
  }
  const parentListing = db
    .select({ id: listings.id })
    .from(listings)
    .where(
      and(
        eq(listings.id, listingId),
        durableJobScopePredicateWithOwnerTransition(listings, data),
      ),
    );
  const photoFence = and(
    eq(listingPhotos.id, photoId),
    eq(listingPhotos.listingId, listingId),
    inArray(listingPhotos.listingId, parentListing),
  );

  // Already classified — idempotent no-op (retries / re-publish).
  if (photo.classificationStatus === 'classified') {
    console.log(
      `[classify-photo] photo ${photoId} already classified, skipping`,
    );
    if (!isRoomTag(photo.roomTag)) {
      return {
        ok: false,
        error: 'classification_invalid_response',
        skipped: true,
      };
    }
    return { ok: true, tag: photo.roomTag };
  }

  if (photo.classificationGeneration !== data.classificationGeneration) {
    return { ok: false, error: 'classification_generation_stale', skipped: true };
  }

  if (photo.classificationProviderState === 'result_recorded') {
    return finalizeRecordedClassification(data, photoFence);
  }
  if (photo.classificationProviderState === 'outcome_unknown') {
    return {
      ok: false,
      error: 'classification_outcome_unknown',
      skipped: true,
    };
  }
  if (photo.classificationProviderState === 'in_flight') {
    if (await quarantineExpiredProviderAttempt(data)) {
      return {
        ok: false,
        error: 'classification_outcome_unknown',
        skipped: true,
      };
    }
    return { ok: false, error: 'classification_claim_active' };
  }

  const claimToken = randomUUID();

  const [started] = await db
    .update(listingPhotos)
    .set({
      classificationStatus: 'pending',
      classificationError: null,
      classificationClaimToken: claimToken,
      classificationClaimProtocolVersion: 2,
      classificationClaimExpiresAt: sql`clock_timestamp() + (${CLASSIFICATION_CLAIM_LEASE_MINUTES} * INTERVAL '1 minute')`,
    })
    .where(
      and(
        photoFence,
        eq(
          listingPhotos.classificationGeneration,
          data.classificationGeneration,
        ),
        eq(listingPhotos.classificationStatus, 'pending'),
        eq(listingPhotos.classificationProviderState, 'not_started'),
        or(
          isNull(listingPhotos.classificationClaimToken),
          lte(
            listingPhotos.classificationClaimExpiresAt,
            sql`clock_timestamp()`,
          ),
        ),
      ),
    )
    .returning({ id: listingPhotos.id });
  if (!started) {
    return { ok: false, error: 'classification_claim_active' };
  }

  try {
    await options.onClaim?.(claimToken);
  } catch (err) {
    console.error('[classify-photo] failed to persist queue claim token', err);
    if (options.isFinalAttempt) {
      await settleClassifyPhotoTerminalFailure(data, claimToken, err);
    } else {
      await releaseClassificationClaim(data, claimToken);
    }
    throw new Error(normalizeClassificationError(err));
  }

  // Persisting the token to BullMQ may block beyond the DB lease. Revalidate
  // and renew exact token+generation ownership before any R2/provider work;
  // a manual gN+1 transition or another reclaim makes this attempt stale.
  if (!(await renewClassificationClaim(data, claimToken))) {
    return {
      ok: false,
      error: 'classification_claim_replaced',
      skipped: true,
    };
  }

  const stopHeartbeat = startClassificationClaimHeartbeat(
    data,
    claimToken,
    options.heartbeatEveryMs ?? CLASSIFICATION_CLAIM_HEARTBEAT_MS,
  );

  try {
    if (!(await markClassificationProviderStarted(data, claimToken))) {
      return {
        ok: false,
        error: 'classification_claim_replaced',
        skipped: true,
      };
    }
    const tag = await classifyPhoto({ r2Key: photo.r2Key });
    const [recorded] = await db
      .update(listingPhotos)
      .set({
        classificationProviderState: 'result_recorded',
        classificationProviderResult: tag,
      })
      .where(
        and(
          photoFence,
          eq(
            listingPhotos.classificationGeneration,
            data.classificationGeneration,
          ),
          eq(listingPhotos.classificationStatus, 'pending'),
          eq(listingPhotos.classificationClaimToken, claimToken),
          eq(listingPhotos.classificationProviderState, 'in_flight'),
          eq(listingPhotos.classificationProviderAttemptToken, claimToken),
        ),
      )
      .returning({ id: listingPhotos.id });
    if (!recorded) {
      await quarantineProviderAttempt(data, claimToken);
      return {
        ok: false,
        error: 'classification_outcome_unknown',
        skipped: true,
      };
    }
    return finalizeRecordedClassification(data, photoFence);
  } catch (err) {
    const error = normalizeClassificationError(err);
    console.error('[classify-photo] classification attempt failed', err);
    const providerState = await getClassificationProviderState(data);
    if (
      providerState === 'result_recorded' ||
      providerState === 'succeeded'
    ) {
      // The provider result is durable. Keep it fenced so the next process
      // boundary can finalize it without another paid request.
    } else if (
      providerState === 'in_flight' &&
      error === 'classification_configuration_unavailable'
    ) {
      // Missing local configuration is explicit proof that classifyPhoto
      // returned before issuing an HTTP request. It is the only safe
      // post-marker failure that may reset for a later retry.
      await resetKnownFailedProviderAttempt(
        data,
        claimToken,
        options.isFinalAttempt === true,
      );
      if (options.isFinalAttempt) {
        await settleClassifyPhotoTerminalFailure(data, claimToken, err);
      }
    } else if (providerState === 'in_flight') {
      // Once provider-start is durable, HTTP responses (including 408, 429,
      // and 5xx), transport errors, and local failures after a returned result
      // are all potentially paid. Never rewind them into replayable state.
      const quarantinedError =
        error === 'classification_invalid_response'
          ? error
          : 'classification_outcome_unknown';
      await quarantineProviderAttempt(data, claimToken, quarantinedError);
      return { ok: false, error: quarantinedError, skipped: true };
    } else if (options.isFinalAttempt) {
      await settleClassifyPhotoTerminalFailure(data, claimToken, err);
    } else {
      await releaseClassificationClaim(data, claimToken);
    }
    // BullMQ owns retry timing. Only the final attempt exposes `failed`;
    // earlier failures release this exact token for the next automatic try.
    throw new Error(error);
  } finally {
    await stopHeartbeat();
  }
}

async function markClassificationProviderStarted(
  data: ClassifyPhotoJobData,
  claimToken: string,
): Promise<boolean> {
  const [started] = await db
    .update(listingPhotos)
    .set({
      classificationProviderState: 'in_flight',
      classificationProviderAttemptToken: claimToken,
      classificationProviderStartedAt: sql`clock_timestamp()`,
      classificationProviderResult: null,
      classificationProviderReconciliationOutcome: null,
      classificationProviderReconciliationReason: null,
      classificationProviderReconciledAttemptReference: null,
      classificationProviderReconciledAt: null,
    })
    .where(
      and(
        eq(listingPhotos.id, data.photoId),
        eq(listingPhotos.listingId, data.listingId),
        eq(
          listingPhotos.classificationGeneration,
          data.classificationGeneration,
        ),
        eq(listingPhotos.classificationStatus, 'pending'),
        eq(listingPhotos.classificationClaimToken, claimToken),
        eq(listingPhotos.classificationProviderState, 'not_started'),
      ),
    )
    .returning({ id: listingPhotos.id });
  return Boolean(started);
}

async function getClassificationProviderState(
  data: ClassifyPhotoJobData,
): Promise<string | null> {
  const [row] = await db
    .select({ state: listingPhotos.classificationProviderState })
    .from(listingPhotos)
    .where(
      and(
        eq(listingPhotos.id, data.photoId),
        eq(listingPhotos.listingId, data.listingId),
        eq(
          listingPhotos.classificationGeneration,
          data.classificationGeneration,
        ),
      ),
    )
    .limit(1);
  return row?.state ?? null;
}

async function finalizeRecordedClassification(
  data: ClassifyPhotoJobData,
  photoFence: ReturnType<typeof and>,
): Promise<ClassifyPhotoResult> {
  const [classified] = await db
    .update(listingPhotos)
    .set({
      roomTag: sql`${listingPhotos.classificationProviderResult}`,
      classificationStatus: 'classified',
      classificationError: null,
      classificationClaimToken: null,
      classificationClaimProtocolVersion: null,
      classificationClaimExpiresAt: null,
      classificationProviderState: 'succeeded',
      classifiedAt: new Date(),
    })
    .where(
      and(
        photoFence,
        eq(
          listingPhotos.classificationGeneration,
          data.classificationGeneration,
        ),
        eq(listingPhotos.classificationStatus, 'pending'),
        eq(listingPhotos.classificationProviderState, 'result_recorded'),
        inArray(listingPhotos.classificationProviderResult, [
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
        ]),
      ),
    )
    .returning({ tag: listingPhotos.roomTag });
  if (!classified?.tag) {
    return { ok: false, error: 'photo_scope_changed', skipped: true };
  }
  return { ok: true, tag: classified.tag as RoomTag };
}

async function quarantineExpiredProviderAttempt(
  data: ClassifyPhotoJobData,
): Promise<boolean> {
  const [quarantined] = await db
    .update(listingPhotos)
    .set({
      classificationStatus: 'failed',
      classificationError: 'classification_outcome_unknown',
      classificationClaimToken: null,
      classificationClaimProtocolVersion: null,
      classificationClaimExpiresAt: null,
      classificationProviderState: 'outcome_unknown',
      classifiedAt: null,
    })
    .where(
      and(
        eq(listingPhotos.id, data.photoId),
        eq(listingPhotos.listingId, data.listingId),
        eq(
          listingPhotos.classificationGeneration,
          data.classificationGeneration,
        ),
        eq(listingPhotos.classificationStatus, 'pending'),
        eq(listingPhotos.classificationProviderState, 'in_flight'),
        or(
          isNull(listingPhotos.classificationClaimToken),
          lte(
            listingPhotos.classificationClaimExpiresAt,
            sql`clock_timestamp()`,
          ),
        ),
      ),
    )
    .returning({ id: listingPhotos.id });
  return Boolean(quarantined);
}

async function quarantineProviderAttempt(
  data: ClassifyPhotoJobData,
  claimToken: string,
  error: PublicClassificationErrorCode = 'classification_outcome_unknown',
): Promise<boolean> {
  const [quarantined] = await db
    .update(listingPhotos)
    .set({
      classificationStatus: 'failed',
      classificationError: error,
      classificationClaimToken: null,
      classificationClaimProtocolVersion: null,
      classificationClaimExpiresAt: null,
      classificationProviderState: 'outcome_unknown',
      classifiedAt: null,
    })
    .where(
      and(
        eq(listingPhotos.id, data.photoId),
        eq(listingPhotos.listingId, data.listingId),
        eq(
          listingPhotos.classificationGeneration,
          data.classificationGeneration,
        ),
        eq(listingPhotos.classificationStatus, 'pending'),
        eq(listingPhotos.classificationClaimToken, claimToken),
        eq(listingPhotos.classificationProviderState, 'in_flight'),
        eq(listingPhotos.classificationProviderAttemptToken, claimToken),
      ),
    )
    .returning({ id: listingPhotos.id });
  return Boolean(quarantined);
}

async function resetKnownFailedProviderAttempt(
  data: ClassifyPhotoJobData,
  claimToken: string,
  preserveClaim: boolean,
): Promise<void> {
  await db
    .update(listingPhotos)
    .set({
      classificationProviderState: 'not_started',
      classificationProviderAttemptToken: null,
      classificationProviderStartedAt: null,
      classificationProviderResult: null,
      ...(preserveClaim
        ? {}
        : {
            classificationClaimToken: null,
            classificationClaimProtocolVersion: null,
            classificationClaimExpiresAt: null,
          }),
    })
    .where(
      and(
        eq(listingPhotos.id, data.photoId),
        eq(listingPhotos.listingId, data.listingId),
        eq(
          listingPhotos.classificationGeneration,
          data.classificationGeneration,
        ),
        eq(listingPhotos.classificationStatus, 'pending'),
        eq(listingPhotos.classificationProviderState, 'in_flight'),
        eq(listingPhotos.classificationProviderAttemptToken, claimToken),
      ),
    );
}

async function renewClassificationClaim(
  data: ClassifyPhotoJobData,
  claimToken: string,
): Promise<boolean> {
  const [renewed] = await db
    .update(listingPhotos)
    .set({
      classificationClaimExpiresAt: sql`clock_timestamp() + (${CLASSIFICATION_CLAIM_LEASE_MINUTES} * INTERVAL '1 minute')`,
    })
    .where(
      and(
        eq(listingPhotos.id, data.photoId),
        eq(listingPhotos.listingId, data.listingId),
        eq(
          listingPhotos.classificationGeneration,
          data.classificationGeneration,
        ),
        eq(listingPhotos.classificationStatus, 'pending'),
        eq(listingPhotos.classificationClaimToken, claimToken),
        eq(listingPhotos.classificationClaimProtocolVersion, 2),
      ),
    )
    .returning({ id: listingPhotos.id });
  return Boolean(renewed);
}

function startClassificationClaimHeartbeat(
  data: ClassifyPhotoJobData,
  claimToken: string,
  everyMs: number,
): () => Promise<void> {
  let renewal: Promise<boolean> | null = null;
  const timer = setInterval(() => {
    if (renewal) return;
    renewal = renewClassificationClaim(data, claimToken)
      .catch(() => false)
      .finally(() => {
        renewal = null;
      });
  }, Math.max(1, everyMs));
  timer.unref?.();

  return async () => {
    clearInterval(timer);
    await renewal;
  };
}

async function releaseClassificationClaim(
  data: ClassifyPhotoJobData,
  claimToken: string,
): Promise<void> {
  await db
    .update(listingPhotos)
    .set({
      classificationClaimToken: null,
      classificationClaimProtocolVersion: null,
      classificationClaimExpiresAt: null,
    })
    .where(
      and(
        eq(listingPhotos.id, data.photoId),
        eq(listingPhotos.listingId, data.listingId),
        eq(
          listingPhotos.classificationGeneration,
          data.classificationGeneration,
        ),
        eq(listingPhotos.classificationStatus, 'pending'),
        eq(listingPhotos.classificationClaimToken, claimToken),
        eq(listingPhotos.classificationProviderState, 'not_started'),
      ),
    );
}

/** Set failed only after BullMQ has no automatic attempt left. */
export async function settleClassifyPhotoTerminalFailure(
  data: ClassifyPhotoJobData,
  claimToken: string,
  err: unknown,
): Promise<boolean> {
  const error = normalizeClassificationError(err);
  const [settled] = await db
    .update(listingPhotos)
    .set({
      classificationStatus: 'failed',
      classificationError: error,
      classificationClaimToken: null,
      classificationClaimProtocolVersion: null,
      classificationClaimExpiresAt: null,
      classifiedAt: null,
    })
    .where(
      and(
        eq(listingPhotos.id, data.photoId),
        eq(listingPhotos.listingId, data.listingId),
        eq(
          listingPhotos.classificationGeneration,
          data.classificationGeneration,
        ),
        eq(listingPhotos.classificationStatus, 'pending'),
        eq(listingPhotos.classificationClaimToken, claimToken),
        eq(listingPhotos.classificationProviderState, 'not_started'),
      ),
    )
    .returning({ id: listingPhotos.id });
  return Boolean(settled);
}
