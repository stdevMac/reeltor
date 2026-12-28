/**
 * Transactional outbox publisher.
 *
 * Domain rows + job_outbox events commit together. This loop claims ready
 * outbox rows (SKIP LOCKED), publishes them to BullMQ with jobId=dedupeKey,
 * and marks them published. Redis is a delivery mechanism — correctness lives
 * in PostgreSQL. Duplicate BullMQ jobIds are treated as already-published.
 */
import {
  claimOutbox,
  markOutboxFailed,
  markOutboxPublished,
  markOutboxTerminalFailed,
  OutboxClaimLostError,
  releaseOutboxClaims,
  type JobOutboxRow,
  type OutboxTopic,
} from '@reeltor/db';
import {
  isViewingNotification,
  type ViewingNotification,
} from '@reeltor/scheduling';
import type { ViewingRequestEmailPayload } from './viewing-request-email.js';

export const OUTBOX_POLL_MS = 2_000;
export const OUTBOX_BATCH_LIMIT = 50;

export type TopicPublisher = (row: JobOutboxRow) => Promise<void>;
export type OutboxPublisherMap = Record<OutboxTopic, TopicPublisher>;

export interface OutboxBatchDeps {
  workerId: string;
  publishers: OutboxPublisherMap;
  now?: Date;
  limit?: number;
  claim?: typeof claimOutbox;
  markPublished?: typeof markOutboxPublished;
  markFailed?: typeof markOutboxFailed;
  markTerminalFailed?: typeof markOutboxTerminalFailed;
  releaseClaims?: typeof releaseOutboxClaims;
  shouldStop?: () => boolean;
  log?: (msg: string, meta?: Record<string, unknown>) => void;
}

export interface OutboxBatchResult {
  claimed: number;
  published: number;
  failed: number;
  released: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function nonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

type ClaimedOutboxRow = JobOutboxRow & { claimToken: string };

function hasClaimToken(row: JobOutboxRow): row is ClaimedOutboxRow {
  return nonEmptyString(row.claimToken);
}

export function parseScrapeListingPayload(payload: unknown): {
  importId: string;
  userId: string;
  orgId: string | null;
  url: string;
} | null {
  if (!isRecord(payload)) return null;
  if (
    !nonEmptyString(payload.importId) ||
    !nonEmptyString(payload.userId) ||
    !(payload.orgId === null || nonEmptyString(payload.orgId)) ||
    !nonEmptyString(payload.url)
  ) {
    return null;
  }
  return {
    importId: payload.importId,
    userId: payload.userId,
    orgId: payload.orgId,
    url: payload.url,
  };
}

export function parseImportPhotosPayload(
  payload: unknown,
): { importId: string; userId: string; orgId: string | null } | null {
  if (!isRecord(payload)) return null;
  if (
    !nonEmptyString(payload.importId) ||
    !nonEmptyString(payload.userId) ||
    !(payload.orgId === null || nonEmptyString(payload.orgId))
  ) {
    return null;
  }
  return {
    importId: payload.importId,
    userId: payload.userId,
    orgId: payload.orgId,
  };
}

export function parseClassifyPhotoPayload(payload: unknown): {
  photoId: string;
  userId: string;
  orgId: string | null;
  listingId: string;
  classificationGeneration: number;
} | null {
  if (!isRecord(payload)) return null;
  if (
    !nonEmptyString(payload.photoId) ||
    !nonEmptyString(payload.userId) ||
    !(payload.orgId === null || nonEmptyString(payload.orgId)) ||
    !nonEmptyString(payload.listingId) ||
    !Number.isSafeInteger(payload.classificationGeneration) ||
    (payload.classificationGeneration as number) < 1
  ) {
    return null;
  }
  return {
    photoId: payload.photoId,
    userId: payload.userId,
    orgId: payload.orgId,
    listingId: payload.listingId,
    classificationGeneration: payload.classificationGeneration as number,
  };
}

export interface WaOutboundPayload {
  userId: string;
  orgId: string | null;
  command: {
    kind: 'first_touch' | 'agent_reply';
    buyerJid: string;
    text: string;
    conversationId: string;
    listingId: string | null;
    messageId?: string;
    media?: { kind: 'image' | 'audio'; url: string };
  };
}

/**
 * The agent gave a thread back to the AI from the inbox. Shares the
 * `wa-outbound` topic; v1.4 workers reject the unknown kind and send nothing.
 */
export interface ThreadResumePayload {
  userId: string;
  orgId: string | null;
  command: { kind: 'resume'; buyerJid: string; conversationId: string };
}

export interface AssistantSupportEmailPayload {
  escalationId: string;
  userId: string;
  issue: string;
}

export function parseAssistantSupportEmailPayload(
  payload: unknown,
): AssistantSupportEmailPayload | null {
  if (
    !isRecord(payload) ||
    !nonEmptyString(payload.escalationId) ||
    !nonEmptyString(payload.userId) ||
    !nonEmptyString(payload.issue)
  ) {
    return null;
  }
  return {
    escalationId: payload.escalationId,
    userId: payload.userId,
    issue: payload.issue,
  };
}

export interface ViewingNotificationOutboxPayload {
  notification: ViewingNotification;
  email?: ViewingRequestEmailPayload;
  emailDelivery?: {
    state: 'pending' | 'accepted';
    idempotencyKey: string;
    acceptedAt?: string;
  };
}

export function parseViewingNotificationOutboxPayload(
  payload: unknown,
): ViewingNotificationOutboxPayload | null {
  if (!isRecord(payload) || !isViewingNotification(payload.notification)) {
    return null;
  }
  let email: ViewingRequestEmailPayload | undefined;
  if (payload.email !== undefined) {
    if (!isRecord(payload.email)) return null;
    const locale = payload.email.agentLocale;
    if (
      !nonEmptyString(payload.email.to) ||
      typeof payload.email.agentDisplayName !== 'string' ||
      !(locale === 'en' || locale === 'es-AR' || locale === 'pt-BR') ||
      !nonEmptyString(payload.email.buyerName) ||
      !nonEmptyString(payload.email.whenText) ||
      !(payload.email.listingLabel === null || nonEmptyString(payload.email.listingLabel)) ||
      !nonEmptyString(payload.email.inboxHref)
    ) return null;
    let calendar: ViewingRequestEmailPayload['calendar'];
    if (payload.email.calendar !== undefined) {
      if (!isRecord(payload.email.calendar)) return null;
      const cal = payload.email.calendar;
      if (
        !nonEmptyString(cal.viewingId) ||
        !nonEmptyString(cal.startAtIso) ||
        !nonEmptyString(cal.endAtIso)
      ) {
        return null;
      }
      calendar = {
        viewingId: cal.viewingId,
        startAtIso: cal.startAtIso,
        endAtIso: cal.endAtIso,
        ...(cal.method === 'CANCEL' || cal.method === 'REQUEST'
          ? { method: cal.method }
          : {}),
        ...(typeof cal.sequence === 'number' && Number.isFinite(cal.sequence)
          ? { sequence: cal.sequence }
          : {}),
      };
    }
    email = {
      to: payload.email.to,
      // A profile saved with an empty name must not poison the notification.
      agentDisplayName: payload.email.agentDisplayName.trim() || 'there',
      agentLocale: locale,
      buyerName: payload.email.buyerName,
      whenText: payload.email.whenText,
      listingLabel: payload.email.listingLabel,
      inboxHref: payload.email.inboxHref,
      ...(calendar ? { calendar } : {}),
    };
  }
  let emailDelivery: ViewingNotificationOutboxPayload['emailDelivery'];
  if (payload.emailDelivery !== undefined) {
    if (!isRecord(payload.emailDelivery)) return null;
    const state = payload.emailDelivery.state;
    const idempotencyKey = payload.emailDelivery.idempotencyKey;
    const acceptedAt = payload.emailDelivery.acceptedAt;
    if (
      (state !== 'pending' && state !== 'accepted') ||
      !nonEmptyString(idempotencyKey) ||
      idempotencyKey.length > 255 ||
      /[\r\n\0]/.test(idempotencyKey) ||
      !(acceptedAt === undefined || nonEmptyString(acceptedAt))
    ) return null;
    emailDelivery = {
      state,
      idempotencyKey,
      ...(acceptedAt ? { acceptedAt } : {}),
    };
  }
  return {
    notification: payload.notification,
    ...(email ? { email } : {}),
    ...(emailDelivery ? { emailDelivery } : {}),
  };
}

function viewingRequestEmailIdempotencyKey(
  data: ViewingNotificationOutboxPayload,
): string | null {
  if (!data.email) return null;
  return (
    data.emailDelivery?.idempotencyKey ??
    (data.notification.kind === 'agent_new_request'
      ? `viewing-request_${data.notification.viewingId}`
      : null)
  );
}

export interface ViewingReminderOutboxPayload {
  viewingId: string;
  runAtIso: string;
}

export function parseViewingReminderOutboxPayload(
  payload: unknown,
): ViewingReminderOutboxPayload | null {
  if (
    !isRecord(payload) ||
    !nonEmptyString(payload.viewingId) ||
    !nonEmptyString(payload.runAtIso) ||
    !Number.isFinite(Date.parse(payload.runAtIso))
  ) {
    return null;
  }
  return { viewingId: payload.viewingId, runAtIso: payload.runAtIso };
}

export function parseViewingReminderCancelPayload(
  payload: unknown,
): { viewingId: string } | null {
  if (!isRecord(payload) || !nonEmptyString(payload.viewingId)) return null;
  return { viewingId: payload.viewingId };
}

export function parseWaOutboundPayload(
  payload: unknown,
): WaOutboundPayload | null {
  if (!isRecord(payload) || !isRecord(payload.command)) return null;
  const command = payload.command;
  if (
    !nonEmptyString(payload.userId) ||
    !(payload.orgId === null || nonEmptyString(payload.orgId)) ||
    (command.kind !== 'first_touch' && command.kind !== 'agent_reply') ||
    !nonEmptyString(command.buyerJid) ||
    typeof command.text !== 'string' ||
    !nonEmptyString(command.conversationId) ||
    !(command.listingId === null || nonEmptyString(command.listingId)) ||
    !(command.messageId === undefined || nonEmptyString(command.messageId))
  ) {
    return null;
  }
  let media: WaOutboundPayload['command']['media'];
  if (command.media !== undefined) {
    if (
      !isRecord(command.media) ||
      (command.media.kind !== 'image' && command.media.kind !== 'audio') ||
      !nonEmptyString(command.media.url)
    ) {
      return null;
    }
    media = { kind: command.media.kind, url: command.media.url };
  }
  if (command.text.length === 0 && !media) return null;
  return {
    userId: payload.userId,
    orgId: payload.orgId,
    command: {
      kind: command.kind,
      buyerJid: command.buyerJid,
      text: command.text,
      conversationId: command.conversationId,
      listingId: command.listingId,
      ...(command.messageId ? { messageId: command.messageId } : {}),
      ...(media ? { media } : {}),
    },
  };
}

export function parseThreadResumePayload(
  payload: unknown,
): ThreadResumePayload | null {
  if (!isRecord(payload) || !isRecord(payload.command)) return null;
  const { kind, buyerJid, conversationId } = payload.command;
  if (
    !nonEmptyString(payload.userId) ||
    !(payload.orgId === null || nonEmptyString(payload.orgId)) ||
    kind !== 'resume' ||
    !nonEmptyString(buyerJid) ||
    !nonEmptyString(conversationId)
  ) {
    return null;
  }
  return {
    userId: payload.userId,
    orgId: payload.orgId,
    command: { kind, buyerJid, conversationId },
  };
}

export function parseProcessVideoPayload(
  payload: unknown,
): { videoId: string; attemptToken: string } | null {
  if (
    !isRecord(payload) ||
    !nonEmptyString(payload.videoId) ||
    !nonEmptyString(payload.attemptToken)
  ) {
    return null;
  }
  return { videoId: payload.videoId, attemptToken: payload.attemptToken };
}

export function parseVideoTerminalSettlementPayload(payload: unknown): {
  videoId: string;
  attemptToken: string;
  errorMessage: string;
  sourceJobId: string;
} | null {
  if (
    !isRecord(payload) ||
    !nonEmptyString(payload.videoId) ||
    !nonEmptyString(payload.attemptToken) ||
    !nonEmptyString(payload.errorMessage) ||
    !nonEmptyString(payload.sourceJobId) ||
    payload.sourceJobId.includes(':')
  ) {
    return null;
  }
  return {
    videoId: payload.videoId,
    attemptToken: payload.attemptToken,
    errorMessage: payload.errorMessage,
    sourceJobId: payload.sourceJobId,
  };
}

/** BullMQ returns/throws when jobId already exists — treat as published. */
export function isDuplicateJobError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    msg.includes('already exists') ||
    msg.includes('job id already') ||
    msg.includes('duplicat')
  );
}


export function parseCalendarEventSyncPayload(
  payload: unknown,
): { viewingId: string } | null {
  if (!isRecord(payload)) return null;
  if (!nonEmptyString(payload.viewingId)) return null;
  return { viewingId: payload.viewingId };
}

export function parseExpandImportBatchPayload(
  payload: unknown,
): { batchId: string; userId: string; orgId: string | null } | null {
  if (!isRecord(payload)) return null;
  if (
    !nonEmptyString(payload.batchId) ||
    !nonEmptyString(payload.userId) ||
    !(payload.orgId === null || nonEmptyString(payload.orgId))
  ) {
    return null;
  }
  return {
    batchId: payload.batchId,
    userId: payload.userId,
    orgId: payload.orgId,
  };
}

function payloadForTopic(topic: OutboxTopic, payload: unknown): unknown | null {
  switch (topic) {
    case 'scrape-listing':
      return parseScrapeListingPayload(payload);
    case 'import-photos':
      return parseImportPhotosPayload(payload);
    case 'classify-photo':
      return parseClassifyPhotoPayload(payload);
    case 'expand-import-batch':
      return parseExpandImportBatchPayload(payload);
    case 'wa-outbound':
      return parseThreadResumePayload(payload) ?? parseWaOutboundPayload(payload);
    case 'assistant-support-email':
      return parseAssistantSupportEmailPayload(payload);
    case 'viewing-notification':
      return parseViewingNotificationOutboxPayload(payload);
    case 'viewing-reminder':
      return parseViewingReminderOutboxPayload(payload);
    case 'viewing-reminder-cancel':
      return parseViewingReminderCancelPayload(payload);
    case 'process-video':
      return parseProcessVideoPayload(payload);
    case 'video-terminal-settlement':
      return parseVideoTerminalSettlementPayload(payload);
    case 'calendar-event-sync':
      return parseCalendarEventSyncPayload(payload);

    default:
      return null;
  }
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err ?? 'unknown_error');
}

/**
 * Claim a bounded batch of outbox rows and publish each to BullMQ.
 * Exported for tests and admin/ops one-shot sweeps.
 */
export async function runOutboxBatch(
  deps: OutboxBatchDeps,
): Promise<OutboxBatchResult> {
  const now = deps.now ?? new Date();
  const limit = deps.limit ?? OUTBOX_BATCH_LIMIT;
  const claim = deps.claim ?? claimOutbox;
  const markPublished = deps.markPublished ?? markOutboxPublished;
  const markFailed = deps.markFailed ?? markOutboxFailed;
  const markTerminalFailed =
    deps.markTerminalFailed ?? markOutboxTerminalFailed;
  const releaseClaims = deps.releaseClaims ?? releaseOutboxClaims;
  const log =
    deps.log ??
    ((msg: string, meta?: Record<string, unknown>) => {
      if (meta) console.log(msg, meta);
      else console.log(msg);
    });

  const claimed = await claim({
    workerId: deps.workerId,
    limit,
    now,
  });

  let published = 0;
  let failed = 0;
  let released = 0;
  const remaining: Array<{ id: string; claimToken: string }> = [];

  const transition = async (
    row: ClaimedOutboxRow,
    action: () => Promise<void>,
  ): Promise<boolean> => {
    try {
      await action();
      return true;
    } catch (err) {
      if (!(err instanceof OutboxClaimLostError)) throw err;
      log('[outbox] claim_lost', {
        rowId: row.id,
        workerId: deps.workerId,
        claimTokenPrefix: row.claimToken.slice(0, 8),
      });
      return false;
    }
  };

  for (let i = 0; i < claimed.length; i++) {
    if (deps.shouldStop?.()) {
      for (let j = i; j < claimed.length; j++) {
        const unprocessed = claimed[j]!;
        if (!hasClaimToken(unprocessed)) {
          log('[outbox] invalid_claim', {
            rowId: unprocessed.id,
            workerId: deps.workerId,
            reason: 'missing_claim_token',
          });
          continue;
        }
        remaining.push({
          id: unprocessed.id,
          claimToken: unprocessed.claimToken,
        });
      }
      break;
    }

    const r = claimed[i]!;
    if (!hasClaimToken(r)) {
      log('[outbox] invalid_claim', {
        rowId: r.id,
        workerId: deps.workerId,
        reason: 'missing_claim_token',
      });
      continue;
    }
    const topic = r.topic as OutboxTopic;
    const publisher = deps.publishers[topic];
    if (!publisher) {
      if (
        await transition(r, () =>
          markTerminalFailed(
            r.id,
            r.claimToken,
            `malformed outbox row: unknown topic ${r.topic}`,
          ),
        )
      ) {
        failed += 1;
      }
      continue;
    }

    const parsed = payloadForTopic(topic, r.payload);
    if (!parsed) {
      if (
        await transition(r, () =>
          markTerminalFailed(
            r.id,
            r.claimToken,
            `malformed outbox payload for topic ${topic}`,
          ),
        )
      ) {
        failed += 1;
      }
      continue;
    }

    let publishError: unknown;
    try {
      await publisher(r);
    } catch (err) {
      publishError = err;
    }

    // viewing-notification is a composite (WA queue + email). It normalizes a
    // duplicate WA job inside its own publisher, then still runs email. Never
    // let a duplicate-looking error from a later composite substep mark the
    // entire row published here.
    if (
      publishError === undefined ||
      (topic !== 'viewing-notification' && isDuplicateJobError(publishError))
    ) {
      if (await transition(r, () => markPublished(r.id, r.claimToken, now))) {
        published += 1;
      }
      continue;
    }

    if (
      await transition(r, () =>
        markFailed(r.id, r.claimToken, errorMessage(publishError), now),
      )
    ) {
      failed += 1;
    }
  }

  if (remaining.length > 0) {
    for (const claimToRelease of remaining) {
      try {
        await releaseClaims([claimToRelease], now);
        released += 1;
      } catch (err) {
        if (!(err instanceof OutboxClaimLostError)) throw err;
        log('[outbox] claim_lost', {
          rowId: claimToRelease.id,
          workerId: deps.workerId,
          claimTokenPrefix: claimToRelease.claimToken.slice(0, 8),
        });
      }
    }
  }

  const oldestCreated = claimed.reduce<number | null>((acc, r) => {
    const t = r.createdAt?.getTime?.() ?? null;
    if (t == null) return acc;
    return acc == null ? t : Math.min(acc, t);
  }, null);
  const oldestAgeMs =
    oldestCreated == null ? 0 : Math.max(0, now.getTime() - oldestCreated);

  // Polled every 2s: an idle queue would write 43k identical lines a day.
  if (claimed.length > 0) {
    log('[outbox] batch', {
      workerId: deps.workerId,
      claimed: claimed.length,
      published,
      failed,
      released,
      oldestAgeMs,
    });
  }

  return {
    claimed: claimed.length,
    published,
    failed,
    released,
  };
}

export function createBullMqPublishers(args: {
  addScrapeListing: (
    data: {
      importId: string;
      userId: string;
      orgId: string | null;
      url: string;
    },
    jobId: string,
  ) => Promise<void>;
  addImportPhotos: (
    data: { importId: string; userId: string; orgId: string | null },
    jobId: string,
  ) => Promise<void>;
  addExpandImportBatch: (
    data: { batchId: string; userId: string; orgId: string | null },
    jobId: string,
  ) => Promise<void>;
  addClassifyPhoto: (
    data: {
      photoId: string;
      userId: string;
      orgId: string | null;
      listingId: string;
      classificationGeneration: number;
    },
    jobId: string,
  ) => Promise<void>;
  publishWaOutbound: (data: WaOutboundPayload, jobId: string) => Promise<void>;
  publishThreadResume: (
    data: ThreadResumePayload,
    jobId: string,
  ) => Promise<void>;
  sendAssistantSupportEmail: (
    data: AssistantSupportEmailPayload,
    idempotencyKey: string,
  ) => Promise<void>;
  publishViewingNotification: (
    data: ViewingNotificationOutboxPayload,
    jobId: string,
  ) => Promise<void>;
  sendViewingRequestEmail?: (
    data: ViewingRequestEmailPayload,
    idempotencyKey: string,
  ) => Promise<void>;
  markViewingRequestEmailDelivered: (
    outboxId: string,
    claimToken: string,
    idempotencyKey: string,
  ) => Promise<void>;
  addViewingReminder: (
    data: ViewingReminderOutboxPayload,
    jobId: string,
  ) => Promise<void>;
  cancelViewingReminder: (viewingId: string) => Promise<void>;
  addProcessVideo: (
    data: { videoId: string; attemptToken: string },
    jobId: string,
  ) => Promise<void>;
  addVideoTerminalSettlement: (data: {
    videoId: string;
    attemptToken: string;
    errorMessage: string;
    sourceJobId: string;
  }) => Promise<void>;
  addCalendarEventSync: (
    data: { viewingId: string },
    jobId: string,
  ) => Promise<void>;
}): OutboxPublisherMap {
  return {
    'scrape-listing': async (r) => {
      const data = parseScrapeListingPayload(r.payload);
      if (!data) throw new Error('malformed scrape-listing payload');
      await args.addScrapeListing(data, r.dedupeKey);
    },
    'import-photos': async (r) => {
      const data = parseImportPhotosPayload(r.payload);
      if (!data) throw new Error('malformed import-photos payload');
      await args.addImportPhotos(data, r.dedupeKey);
    },
    'expand-import-batch': async (r) => {
      const data = parseExpandImportBatchPayload(r.payload);
      if (!data) throw new Error('malformed expand-import-batch payload');
      await args.addExpandImportBatch(data, r.dedupeKey);
    },
    'classify-photo': async (r) => {
      const data = parseClassifyPhotoPayload(r.payload);
      if (!data) throw new Error('malformed classify-photo payload');
      await args.addClassifyPhoto(data, r.dedupeKey);
    },
    'wa-outbound': async (r) => {
      const resume = parseThreadResumePayload(r.payload);
      if (resume) return args.publishThreadResume(resume, r.dedupeKey);
      const data = parseWaOutboundPayload(r.payload);
      if (!data) throw new Error('malformed wa-outbound payload');
      await args.publishWaOutbound(data, r.dedupeKey);
    },
    'assistant-support-email': async (r) => {
      const data = parseAssistantSupportEmailPayload(r.payload);
      if (!data) throw new Error('malformed assistant-support-email payload');
      await args.sendAssistantSupportEmail(data, r.dedupeKey);
    },
    'viewing-notification': async (r) => {
      const data = parseViewingNotificationOutboxPayload(r.payload);
      if (!data) throw new Error('malformed viewing-notification payload');
      try {
        await args.publishViewingNotification(data, r.dedupeKey);
      } catch (err) {
        // Queue.add can commit and lose its response. On the outbox retry the
        // stable job id is a duplicate, which completes only the WA substep;
        // email must still execute below with the same idempotency key.
        if (!isDuplicateJobError(err)) throw err;
      }
      if (data.email) {
        const emailIdempotencyKey = viewingRequestEmailIdempotencyKey(data);
        if (!emailIdempotencyKey) {
          throw new Error('viewing request email has no stable idempotency key');
        }
        if (data.emailDelivery?.state === 'accepted') return;
        if (!args.sendViewingRequestEmail) {
          throw new Error('viewing request email publisher is not configured');
        }
        if (!nonEmptyString(r.claimToken)) {
          throw new Error('viewing request email publisher has no claim token');
        }
        await args.sendViewingRequestEmail(data.email, emailIdempotencyKey);
        await args.markViewingRequestEmailDelivered(
          r.id,
          r.claimToken,
          emailIdempotencyKey,
        );
      }
    },
    'viewing-reminder': async (r) => {
      const data = parseViewingReminderOutboxPayload(r.payload);
      if (!data) throw new Error('malformed viewing-reminder payload');
      await args.addViewingReminder(data, r.dedupeKey);
    },
    'viewing-reminder-cancel': async (r) => {
      const data = parseViewingReminderCancelPayload(r.payload);
      if (!data) throw new Error('malformed viewing-reminder-cancel payload');
      await args.cancelViewingReminder(data.viewingId);
    },
    'process-video': async (r) => {
      const data = parseProcessVideoPayload(r.payload);
      if (!data) throw new Error('malformed process-video payload');
      await args.addProcessVideo(data, r.dedupeKey);
    },
    'video-terminal-settlement': async (r) => {
      const data = parseVideoTerminalSettlementPayload(r.payload);
      if (!data) throw new Error('malformed video-terminal-settlement payload');
      await args.addVideoTerminalSettlement(data);
    },
    'calendar-event-sync': async (r) => {
      const data = parseCalendarEventSyncPayload(r.payload);
      if (!data) throw new Error('malformed calendar-event-sync payload');
      await args.addCalendarEventSync(data, r.dedupeKey);
    },
  };
}

export interface StartOutboxPublisherArgs {
  workerId: string;
  publishers: OutboxPublisherMap;
  pollMs?: number;
  limit?: number;
  runBatch?: typeof runOutboxBatch;
  log?: (msg: string, meta?: Record<string, unknown>) => void;
}

/**
 * Poll the outbox every ~2s. `stop()` ends the loop and waits for the
 * in-flight batch (which releases unprocessed leases via shouldStop).
 */
export function startOutboxPublisher(args: StartOutboxPublisherArgs): {
  stop: () => Promise<void>;
} {
  const pollMs = args.pollMs ?? OUTBOX_POLL_MS;
  const runBatch = args.runBatch ?? runOutboxBatch;
  let stopped = false;
  let inFlight: Promise<unknown> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const tick = () => {
    if (stopped) return;
    if (inFlight) return;
    inFlight = runBatch({
      workerId: args.workerId,
      publishers: args.publishers,
      limit: args.limit,
      shouldStop: () => stopped,
      log: args.log,
    })
      .catch((err) => {
        const log =
          args.log ??
          ((msg: string, meta?: Record<string, unknown>) =>
            console.error(msg, meta));
        log('[outbox] batch error', {
          error: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        inFlight = null;
      });
  };

  // Kick once immediately so a restart recovers pending rows without waiting
  // a full poll interval, then continue on the cadence.
  tick();
  timer = setInterval(tick, pollMs);
  // Don't keep the process alive solely for the poller in tests.
  if (typeof timer === 'object' && timer && 'unref' in timer) {
    (timer as NodeJS.Timeout).unref?.();
  }

  return {
    stop: async () => {
      stopped = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (inFlight) await inFlight;
    },
  };
}
