import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  OutboxClaimLostError,
  type JobOutboxRow,
  type OutboxTopic,
} from '@reeltor/db';
import {
  isDuplicateJobError,
  parseClassifyPhotoPayload,
  parseAssistantSupportEmailPayload,
  parseViewingNotificationOutboxPayload,
  parseViewingReminderOutboxPayload,
  parseViewingReminderCancelPayload,
  parseImportPhotosPayload,
  parseProcessVideoPayload,
  parseScrapeListingPayload,
  parseVideoTerminalSettlementPayload,
  parseWaOutboundPayload,
  createBullMqPublishers,
  runOutboxBatch,
  startOutboxPublisher,
  type OutboxPublisherMap,
} from '../src/outbox-publisher.js';
import { NOTIFICATION_JOBS } from '../src/queues.js';

function row(
  partial: Partial<JobOutboxRow> &
    Pick<JobOutboxRow, 'topic' | 'dedupeKey' | 'payload'>,
): JobOutboxRow {
  return {
    id: partial.id ?? `id-${partial.dedupeKey}`,
    topic: partial.topic,
    dedupeKey: partial.dedupeKey,
    payload: partial.payload,
    status: partial.status ?? 'publishing',
    attempts: partial.attempts ?? 1,
    availableAt: partial.availableAt ?? new Date('2026-07-10T12:00:30Z'),
    claimedAt: partial.claimedAt ?? new Date('2026-07-10T12:00:00Z'),
    claimToken: partial.claimToken ?? `claim-token-${partial.dedupeKey}`,
    claimedBy: partial.claimedBy ?? 'w1',
    lastError: partial.lastError ?? null,
    publishedAt: partial.publishedAt ?? null,
    createdAt: partial.createdAt ?? new Date('2026-07-10T11:59:00Z'),
  };
}

function publishers(
  overrides: Partial<OutboxPublisherMap> = {},
): OutboxPublisherMap {
  return {
    'scrape-listing': vi.fn(async () => {}),
    'classify-photo': vi.fn(async () => {}),
    'import-photos': vi.fn(async () => {}),
    'expand-import-batch': vi.fn(async () => {}),
    'wa-outbound': vi.fn(async () => {}),
    'assistant-support-email': vi.fn(async () => {}),
    'viewing-notification': vi.fn(async () => {}),
    'viewing-reminder': vi.fn(async () => {}),
    'viewing-reminder-cancel': vi.fn(async () => {}),
    'process-video': vi.fn(async () => {}),
    'video-terminal-settlement': vi.fn(async () => {}),
    'calendar-event-sync': vi.fn(async () => {}),
    ...overrides,
  } as OutboxPublisherMap;
}

describe('a chat given back to the AI', () => {
  const payload = {
    userId: 'u-1',
    orgId: null,
    command: { kind: 'resume', buyerJid: 'b@s.whatsapp.net', conversationId: 'c-1' },
  };

  it('goes to its own job, never to the one that sends text', async () => {
    const [sendText, resume] = [vi.fn(), vi.fn()];
    const markPublished = vi.fn(async () => {});
    await runOutboxBatch({
      workerId: 'w1',
      publishers: createBullMqPublishers({
        publishWaOutbound: sendText,
        publishThreadResume: resume,
      } as never),
      claim: async () => [
        row({ topic: 'wa-outbound', dedupeKey: 'wa-resume_c-1_x', payload }),
      ],
      markPublished,
      log: () => {},
    });
    expect(resume).toHaveBeenCalledWith(payload, 'wa-resume_c-1_x');
    expect(sendText).not.toHaveBeenCalled();
    expect(markPublished).toHaveBeenCalledTimes(1);
  });

  it('is not a message to send, which is all a v1.4 worker looks for', () => {
    expect(parseWaOutboundPayload(payload)).toBeNull();
    expect(NOTIFICATION_JOBS.MESSAGING_THREAD_RESUME).not.toBe(
      NOTIFICATION_JOBS.MESSAGING_OUTBOUND,
    );
  });
});

describe('outbox payload parsers', () => {
  it('accepts scrape-listing / import-photos / classify-photo shapes', () => {
    expect(
      parseScrapeListingPayload({
        importId: 'imp-1',
        userId: 'u-1',
        orgId: 'org-1',
        url: 'https://www.zonaprop.com.ar/x',
      }),
    ).toEqual({
      importId: 'imp-1',
      userId: 'u-1',
      orgId: 'org-1',
      url: 'https://www.zonaprop.com.ar/x',
    });
    expect(
      parseImportPhotosPayload({
        importId: 'imp-1',
        userId: 'u-1',
        orgId: 'org-1',
      }),
    ).toEqual({ importId: 'imp-1', userId: 'u-1', orgId: 'org-1' });
    expect(
      parseClassifyPhotoPayload({
        photoId: 'ph-1',
        userId: 'u-1',
        orgId: null,
        listingId: 'listing-1',
        classificationGeneration: 3,
      }),
    ).toEqual({
      photoId: 'ph-1',
      userId: 'u-1',
      orgId: null,
      listingId: 'listing-1',
      classificationGeneration: 3,
    });
    expect(
      parseProcessVideoPayload({
        videoId: 'video-1',
        attemptToken: 'attempt-1',
      }),
    ).toEqual({
      videoId: 'video-1',
      attemptToken: 'attempt-1',
    });
    expect(
      parseVideoTerminalSettlementPayload({
        videoId: 'video-1',
        attemptToken: 'attempt-1',
        errorMessage: 'render failed',
        sourceJobId: 'process-video_video-1_attempt-1',
      }),
    ).toEqual({
      videoId: 'video-1',
      attemptToken: 'attempt-1',
      errorMessage: 'render failed',
      sourceJobId: 'process-video_video-1_attempt-1',
    });
    expect(
      parseWaOutboundPayload({
        userId: 'u-1',
        orgId: null,
        command: {
          kind: 'agent_reply',
          buyerJid: 'buyer@s.whatsapp.net',
          text: 'hello',
          conversationId: 'conversation-1',
          listingId: null,
          messageId: 'message-1',
        },
      }),
    ).toEqual({
      userId: 'u-1',
      orgId: null,
      command: {
        kind: 'agent_reply',
        buyerJid: 'buyer@s.whatsapp.net',
        text: 'hello',
        conversationId: 'conversation-1',
        listingId: null,
        messageId: 'message-1',
      },
    });
    expect(
      parseAssistantSupportEmailPayload({
        escalationId: 'escalation-1',
        userId: 'u-1',
        issue: 'Please help',
      }),
    ).toEqual({
      escalationId: 'escalation-1',
      userId: 'u-1',
      issue: 'Please help',
    });
    expect(
      parseViewingNotificationOutboxPayload({
        notification: {
          kind: 'buyer_decision',
          userId: 'u-1',
          viewingId: 'viewing-1',
        },
      }),
    ).toEqual({
      notification: {
        kind: 'buyer_decision',
        userId: 'u-1',
        viewingId: 'viewing-1',
      },
    });
    expect(
      parseViewingReminderOutboxPayload({
        viewingId: 'viewing-1',
        runAtIso: '2026-07-22T12:00:00.000Z',
      }),
    ).toEqual({
      viewingId: 'viewing-1',
      runAtIso: '2026-07-22T12:00:00.000Z',
    });
    expect(
      parseViewingReminderCancelPayload({ viewingId: 'viewing-1' }),
    ).toEqual({
      viewingId: 'viewing-1',
    });
  });

  it('rejects malformed payloads', () => {
    expect(parseScrapeListingPayload({ importId: 'x' })).toBeNull();
    expect(
      parseScrapeListingPayload({
        importId: 'x',
        userId: 'u',
        url: 'https://example.com',
      }),
    ).toBeNull();
    expect(parseImportPhotosPayload({ userId: 'u' })).toBeNull();
    expect(parseImportPhotosPayload({ importId: 'i', userId: 'u' })).toBeNull();
    expect(parseClassifyPhotoPayload({ listingId: 'l' })).toBeNull();
    expect(parseProcessVideoPayload({})).toBeNull();
    expect(parseAssistantSupportEmailPayload({ userId: 'u' })).toBeNull();
    expect(
      parseViewingNotificationOutboxPayload({ notification: {} }),
    ).toBeNull();
    expect(
      parseViewingReminderOutboxPayload({ viewingId: 'v', runAtIso: 'bad' }),
    ).toBeNull();
    expect(parseViewingReminderCancelPayload({})).toBeNull();
    expect(parseProcessVideoPayload({ videoId: 'v' })).toBeNull();
    expect(
      parseVideoTerminalSettlementPayload({
        videoId: 'v',
        attemptToken: 'a',
        errorMessage: 'e',
        sourceJobId: 'colon:forbidden',
      }),
    ).toBeNull();
    expect(
      parseClassifyPhotoPayload({
        photoId: 'p',
        userId: 'u',
        listingId: 'l',
      }),
    ).toBeNull();
    expect(parseScrapeListingPayload(null)).toBeNull();
  });
});

describe('isDuplicateJobError', () => {
  it('recognizes BullMQ duplicate jobId errors as already-published', () => {
    expect(
      isDuplicateJobError(new Error('Job scrape-listing_imp-1 already exists')),
    ).toBe(true);
    expect(isDuplicateJobError(new Error('ECONNREFUSED'))).toBe(false);
    expect(isDuplicateJobError('not an error')).toBe(false);
  });
});

describe('runOutboxBatch', () => {
  it('routes each topic to the matching publisher with jobId=dedupeKey semantics', async () => {
    const now = new Date('2026-07-10T12:00:00Z');
    const pubs = publishers();
    const claimed = [
      row({
        topic: 'scrape-listing',
        dedupeKey: 'scrape-listing_imp-1',
        payload: {
          importId: 'imp-1',
          userId: 'u-1',
          orgId: null,
          url: 'https://example.com/1',
        },
      }),
      row({
        topic: 'import-photos',
        dedupeKey: 'import-photos_imp-2',
        payload: { importId: 'imp-2', userId: 'u-1', orgId: null },
      }),
      row({
        topic: 'classify-photo',
        dedupeKey: 'classify-photo_ph-1',
        payload: {
          photoId: 'ph-1',
          userId: 'u-1',
          orgId: null,
          listingId: 'listing-1',
          classificationGeneration: 1,
        },
      }),
    ];
    const markPublished = vi.fn(async () => {});
    const claim = vi.fn(async () => claimed);

    const result = await runOutboxBatch({
      workerId: 'w1',
      publishers: pubs,
      now,
      claim,
      markPublished,
      markFailed: vi.fn(async () => {}),
    });

    expect(result).toEqual({
      claimed: 3,
      published: 3,
      failed: 0,
      released: 0,
    });
    expect(pubs['scrape-listing']).toHaveBeenCalledWith(claimed[0]);
    expect(pubs['import-photos']).toHaveBeenCalledWith(claimed[1]);
    expect(pubs['classify-photo']).toHaveBeenCalledWith(claimed[2]);
    expect(markPublished).toHaveBeenCalledTimes(3);
    for (const r of claimed) {
      expect(markPublished).toHaveBeenCalledWith(r.id, r.claimToken, now);
    }
  });

  it('uses row.dedupeKey as the stable BullMQ jobId in built-in publishers', async () => {
    const addScrape = vi.fn(async (_data: unknown, _jobId: string) => {});
    const addImport = vi.fn(async (_data: unknown, _jobId: string) => {});
    const addClassify = vi.fn(async (_data: unknown, _jobId: string) => {});
    const addProcessVideo = vi.fn(async (_data: unknown, _jobId: string) => {});
    const addVideoTerminalSettlement = vi.fn(async (_data: unknown) => {});
    const publishWaOutbound = vi.fn(
      async (_data: unknown, _jobId: string) => {},
    );
    const sendAssistantSupportEmail = vi.fn(
      async (_data: unknown, _idempotencyKey: string) => {},
    );
    const publishViewingNotification = vi.fn(
      async (_data: unknown, _jobId: string) => {},
    );
    const sendViewingRequestEmail = vi.fn(
      async (_data: unknown, _idempotencyKey: string) => {},
    );
    const addViewingReminder = vi.fn(
      async (_data: unknown, _jobId: string) => {},
    );
    const cancelViewingReminder = vi.fn(async (_viewingId: string) => {});
    const { createBullMqPublishers } =
      await import('../src/outbox-publisher.js');
    const pubs = createBullMqPublishers({
      addScrapeListing: addScrape,
      addImportPhotos: addImport,
      addExpandImportBatch: vi.fn(),
      addClassifyPhoto: addClassify,
      publishWaOutbound,
      publishThreadResume: vi.fn(async () => {}),
      sendAssistantSupportEmail,
      publishViewingNotification,
      sendViewingRequestEmail,
      markViewingRequestEmailDelivered: vi.fn(async () => {}),
      addViewingReminder,
      cancelViewingReminder,
      addProcessVideo,
      addVideoTerminalSettlement,
      addCalendarEventSync: vi.fn(),
    });

    const scrapeRow = row({
      topic: 'scrape-listing',
      dedupeKey: 'scrape-listing_imp-9',
      payload: {
        importId: 'imp-9',
        userId: 'u-9',
        orgId: 'org-9',
        url: 'https://www.bayut.com/x',
      },
    });
    await pubs['scrape-listing'](scrapeRow);
    expect(addScrape).toHaveBeenCalledWith(
      {
        importId: 'imp-9',
        userId: 'u-9',
        orgId: 'org-9',
        url: 'https://www.bayut.com/x',
      },
      'scrape-listing_imp-9',
    );

    await pubs['import-photos'](
      row({
        topic: 'import-photos',
        dedupeKey: 'import-photos_imp-9',
        payload: { importId: 'imp-9', userId: 'u-9', orgId: 'org-9' },
      }),
    );
    expect(addImport).toHaveBeenCalledWith(
      { importId: 'imp-9', userId: 'u-9', orgId: 'org-9' },
      'import-photos_imp-9',
    );

    await pubs['process-video'](
      row({
        topic: 'process-video',
        dedupeKey: 'process-video_video-9_retry-1',
        payload: { videoId: 'video-9', attemptToken: 'attempt-9' },
      }),
    );
    expect(addProcessVideo).toHaveBeenCalledWith(
      { videoId: 'video-9', attemptToken: 'attempt-9' },
      'process-video_video-9_retry-1',
    );

    const settlementPayload = {
      videoId: 'video-9',
      attemptToken: 'attempt-9',
      errorMessage: 'terminal',
      sourceJobId: 'process-video_video-9_retry-1',
    };
    await pubs['video-terminal-settlement'](
      row({
        topic: 'video-terminal-settlement',
        dedupeKey: 'video-terminal-settlement_video-9_attempt-9',
        payload: settlementPayload,
      }),
    );
    expect(addVideoTerminalSettlement).toHaveBeenCalledWith(settlementPayload);

    const waPayload = {
      userId: 'u-9',
      orgId: 'org-9',
      command: {
        kind: 'agent_reply' as const,
        buyerJid: 'buyer@s.whatsapp.net',
        text: 'hello',
        conversationId: 'conversation-9',
        listingId: null,
        messageId: 'message-9',
      },
    };
    await pubs['wa-outbound'](
      row({
        topic: 'wa-outbound',
        dedupeKey: 'wa-outbound_message-9',
        payload: waPayload,
      }),
    );
    expect(publishWaOutbound).toHaveBeenCalledWith(
      waPayload,
      'wa-outbound_message-9',
    );

    const viewingPayload = {
      notification: {
        kind: 'buyer_reminder' as const,
        userId: 'u-9',
        viewingId: 'viewing-9',
        buyerJid: 'buyer@s.whatsapp.net',
        conversationId: 'conversation-9',
        listingId: null,
        startAtIso: '2026-08-08T17:00:00.000Z',
        listingLabel: null,
        agentTimezone: 'UTC',
        locale: 'en',
      },
    };
    await pubs['viewing-notification'](
      row({
        topic: 'viewing-notification',
        dedupeKey: 'viewing-reminder_viewing-9',
        payload: viewingPayload,
      }),
    );
    expect(publishViewingNotification).toHaveBeenCalledWith(
      viewingPayload,
      'viewing-reminder_viewing-9',
    );

    const email = {
      to: 'agent@example.com', agentDisplayName: 'Maya', agentLocale: 'en' as const,
      buyerName: 'Ana', whenText: 'Sat, 8 Aug, 17:00', listingLabel: '123 Main',
      inboxHref: 'https://example.com/en/app/inbox',
    };
    await pubs['viewing-notification'](row({
      topic: 'viewing-notification', dedupeKey: 'viewing-request_viewing-10',
      payload: {
        notification: {
          kind: 'agent_new_request', userId: 'u-9', viewingId: 'viewing-10',
          buyerName: 'Ana', startAtIso: '2026-08-08T17:00:00.000Z',
          listingLabel: '123 Main', agentPersonalJid: null,
          inboxUrl: email.inboxHref, agentTimezone: 'UTC', locale: 'en',
        },
        email,
      },
    }));
    expect(sendViewingRequestEmail).toHaveBeenCalledWith(
      email,
      'viewing-request_viewing-10',
    );

    await pubs['classify-photo'](
      row({
        topic: 'classify-photo',
        dedupeKey: 'classify-photo_ph-9',
        payload: {
          photoId: 'ph-9',
          userId: 'u-9',
          orgId: 'org-9',
          listingId: 'listing-9',
          classificationGeneration: 4,
        },
      }),
    );
    expect(addClassify).toHaveBeenCalledWith(
      {
        photoId: 'ph-9',
        userId: 'u-9',
        orgId: 'org-9',
        listingId: 'listing-9',
        classificationGeneration: 4,
      },
      'classify-photo_ph-9',
    );
  });

  it('treats duplicate BullMQ jobId as published (not a retryable failure)', async () => {
    const now = new Date('2026-07-10T12:00:00Z');
    const claimed = [
      row({
        topic: 'scrape-listing',
        dedupeKey: 'scrape-listing_imp-dup',
        payload: {
          importId: 'imp-dup',
          userId: 'u-1',
          orgId: null,
          url: 'https://example.com/dup',
        },
      }),
    ];
    const markPublished = vi.fn(async () => {});
    const markFailed = vi.fn(async () => {});
    const result = await runOutboxBatch({
      workerId: 'w1',
      now,
      claim: vi.fn(async () => claimed),
      markPublished,
      markFailed,
      publishers: publishers({
        'scrape-listing': vi.fn(async () => {
          throw new Error('Job scrape-listing_imp-dup already exists');
        }),
      }),
    });

    expect(result.published).toBe(1);
    expect(result.failed).toBe(0);
    expect(markPublished).toHaveBeenCalledWith(
      claimed[0]!.id,
      claimed[0]!.claimToken,
      now,
    );
    expect(markFailed).not.toHaveBeenCalled();
  });

  it('continues the composite viewing email after a duplicate WA job on retry', async () => {
    const now = new Date('2026-07-10T12:00:00Z');
    const delivery = row({
      topic: 'viewing-notification',
      dedupeKey: 'viewing-request_viewing-email-retry',
      payload: {
        notification: {
          kind: 'agent_new_request',
          userId: 'u-1',
          viewingId: 'viewing-email-retry',
          buyerName: 'Ana',
          startAtIso: '2026-08-08T17:00:00.000Z',
          listingLabel: '123 Main',
          agentPersonalJid: null,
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
      },
    });
    const publishViewingNotification = vi.fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(
        new Error('Job viewing-request_viewing-email-retry already exists'),
      );
    const sendViewingRequestEmail = vi.fn()
      .mockRejectedValueOnce(new Error('email provider unavailable'))
      .mockResolvedValueOnce(undefined);
    const composite = createBullMqPublishers({
      addScrapeListing: vi.fn(),
      addImportPhotos: vi.fn(),
      addExpandImportBatch: vi.fn(),
      addClassifyPhoto: vi.fn(),
      publishWaOutbound: vi.fn(),
      publishThreadResume: vi.fn(async () => {}),
      sendAssistantSupportEmail: vi.fn(),
      publishViewingNotification,
      sendViewingRequestEmail,
      markViewingRequestEmailDelivered: vi.fn(async () => {}),
      addViewingReminder: vi.fn(),
      cancelViewingReminder: vi.fn(),
      addProcessVideo: vi.fn(),
      addVideoTerminalSettlement: vi.fn(),
      addCalendarEventSync: vi.fn(),
    });
    const markPublished = vi.fn(async () => {});
    const markFailed = vi.fn(async () => {});

    const first = await runOutboxBatch({
      workerId: 'w1', now,
      claim: vi.fn(async () => [delivery]),
      markPublished, markFailed,
      publishers: publishers({
        'viewing-notification': composite['viewing-notification'],
      }),
    });
    expect(first).toMatchObject({ published: 0, failed: 1 });
    expect(markPublished).not.toHaveBeenCalled();

    const second = await runOutboxBatch({
      workerId: 'w1', now,
      claim: vi.fn(async () => [delivery]),
      markPublished, markFailed,
      publishers: publishers({
        'viewing-notification': composite['viewing-notification'],
      }),
    });
    expect(second).toMatchObject({ published: 1, failed: 0 });
    expect(sendViewingRequestEmail).toHaveBeenCalledTimes(2);
    expect(sendViewingRequestEmail).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      'viewing-request_viewing-email-retry',
    );
    expect(markPublished).toHaveBeenCalledTimes(1);
  });

  it('records email completion once and skips it when WA reconciliation rotates the job key', async () => {
    const payload: Record<string, unknown> = {
      notification: {
        kind: 'agent_new_request', userId: 'u-1', viewingId: 'viewing-partial',
        buyerName: 'Ana', startAtIso: '2026-08-08T17:00:00.000Z',
        listingLabel: '123 Main', agentPersonalJid: '5491100000001@s.whatsapp.net',
        inboxUrl: 'https://example.com/en/app/inbox', agentTimezone: 'UTC', locale: 'en',
      },
      email: {
        to: 'agent@example.com', agentDisplayName: 'Maya', agentLocale: 'en',
        buyerName: 'Ana', whenText: 'Sat, 8 Aug, 17:00', listingLabel: '123 Main',
        inboxHref: 'https://example.com/en/app/inbox',
      },
      emailDelivery: {
        state: 'pending', idempotencyKey: 'viewing-request_viewing-partial',
      },
    };
    const publishViewingNotification = vi.fn(async () => {});
    const sendViewingRequestEmail = vi.fn(async () => {});
    const markViewingRequestEmailDelivered = vi.fn(async (
      _id: string,
      _claimToken: string,
      idempotencyKey: string,
    ) => {
      payload.emailDelivery = { state: 'accepted', idempotencyKey };
    });
    const composite = createBullMqPublishers({
      addScrapeListing: vi.fn(), addImportPhotos: vi.fn(), addExpandImportBatch: vi.fn(), addClassifyPhoto: vi.fn(),
      publishWaOutbound: vi.fn(), sendAssistantSupportEmail: vi.fn(),
      publishThreadResume: vi.fn(async () => {}),
      publishViewingNotification, sendViewingRequestEmail,
      markViewingRequestEmailDelivered,
      addViewingReminder: vi.fn(), cancelViewingReminder: vi.fn(),
      addProcessVideo: vi.fn(), addVideoTerminalSettlement: vi.fn(), addCalendarEventSync: vi.fn(),
    });

    await composite['viewing-notification'](row({
      topic: 'viewing-notification', dedupeKey: 'viewing-request_viewing-partial', payload,
    }));
    await composite['viewing-notification'](row({
      topic: 'viewing-notification',
      dedupeKey: 'viewing-request_viewing-partial_reconcile_2',
      payload,
    }));

    expect(publishViewingNotification).toHaveBeenCalledTimes(2);
    expect(publishViewingNotification).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      'viewing-request_viewing-partial_reconcile_2',
    );
    expect(sendViewingRequestEmail).toHaveBeenCalledTimes(1);
    expect(sendViewingRequestEmail).toHaveBeenCalledWith(
      expect.anything(),
      'viewing-request_viewing-partial',
    );
    expect(markViewingRequestEmailDelivered).toHaveBeenCalledTimes(1);
  });

  it('keeps the original email idempotency key when a legacy row replays after a crash', async () => {
    const publishViewingNotification = vi.fn(async () => {});
    const sendViewingRequestEmail = vi.fn(
      async (_data: unknown, _idempotencyKey: string) => {},
    );
    const markViewingRequestEmailDelivered = vi.fn()
      .mockRejectedValueOnce(new Error('crash before completion was persisted'))
      .mockResolvedValueOnce(undefined);
    const composite = createBullMqPublishers({
      addScrapeListing: vi.fn(), addImportPhotos: vi.fn(), addExpandImportBatch: vi.fn(), addClassifyPhoto: vi.fn(),
      publishWaOutbound: vi.fn(), sendAssistantSupportEmail: vi.fn(),
      publishThreadResume: vi.fn(async () => {}),
      publishViewingNotification, sendViewingRequestEmail,
      markViewingRequestEmailDelivered,
      addViewingReminder: vi.fn(), cancelViewingReminder: vi.fn(),
      addProcessVideo: vi.fn(), addVideoTerminalSettlement: vi.fn(), addCalendarEventSync: vi.fn(),
    });
    const legacyPayload = {
      notification: {
        kind: 'agent_new_request' as const, userId: 'u-1', viewingId: 'viewing-legacy',
        buyerName: 'Ana', startAtIso: '2026-08-08T17:00:00.000Z',
        listingLabel: null, agentPersonalJid: '5491100000001@s.whatsapp.net',
        inboxUrl: 'https://example.com/en/app/inbox', agentTimezone: 'UTC', locale: 'en',
      },
      email: {
        to: 'agent@example.com', agentDisplayName: 'Maya', agentLocale: 'en' as const,
        buyerName: 'Ana', whenText: 'Sat, 8 Aug, 17:00', listingLabel: null,
        inboxHref: 'https://example.com/en/app/inbox',
      },
    };

    await expect(composite['viewing-notification'](row({
      topic: 'viewing-notification', dedupeKey: 'viewing-request_viewing-legacy',
      payload: legacyPayload,
    }))).rejects.toThrow('crash before completion was persisted');
    await composite['viewing-notification'](row({
      topic: 'viewing-notification',
      dedupeKey: 'viewing-request_viewing-legacy_reconcile_2',
      payload: legacyPayload,
    }));

    expect(sendViewingRequestEmail).toHaveBeenCalledTimes(2);
    expect(sendViewingRequestEmail.mock.calls.map((call) => call[1])).toEqual([
      'viewing-request_viewing-legacy',
      'viewing-request_viewing-legacy',
    ]);
  });

  it('retries Redis/publish failures via markOutboxFailed', async () => {
    const now = new Date('2026-07-10T12:00:00Z');
    const claimed = [
      row({
        topic: 'import-photos',
        dedupeKey: 'import-photos_imp-r',
        payload: { importId: 'imp-r', userId: 'u-1', orgId: null },
      }),
    ];
    const markPublished = vi.fn(async () => {});
    const markFailed = vi.fn(async () => {});
    const result = await runOutboxBatch({
      workerId: 'w1',
      now,
      claim: vi.fn(async () => claimed),
      markPublished,
      markFailed,
      publishers: publishers({
        'import-photos': vi.fn(async () => {
          throw new Error('ECONNREFUSED redis');
        }),
      }),
    });

    expect(result).toMatchObject({ claimed: 1, published: 0, failed: 1 });
    expect(markFailed).toHaveBeenCalledWith(
      claimed[0]!.id,
      claimed[0]!.claimToken,
      expect.stringMatching(/ECONNREFUSED/),
      now,
    );
    expect(markPublished).not.toHaveBeenCalled();
  });

  it('marks malformed payloads as terminal failures without calling the publisher', async () => {
    const now = new Date('2026-07-10T12:00:00Z');
    const claimed = [
      row({
        topic: 'scrape-listing' as OutboxTopic,
        dedupeKey: 'scrape-listing_bad',
        payload: { importId: 'missing-fields' },
      }),
    ];
    const markPublished = vi.fn(async () => {});
    const markFailed = vi.fn(async () => {});
    const markTerminalFailed = vi.fn(async () => {});
    const scrapePub = vi.fn(async () => {});
    const result = await runOutboxBatch({
      workerId: 'w1',
      now,
      claim: vi.fn(async () => claimed),
      markPublished,
      markFailed,
      markTerminalFailed,
      publishers: publishers({ 'scrape-listing': scrapePub }),
    });

    expect(result.failed).toBe(1);
    expect(scrapePub).not.toHaveBeenCalled();
    expect(markTerminalFailed).toHaveBeenCalledWith(
      claimed[0]!.id,
      claimed[0]!.claimToken,
      expect.stringMatching(/malformed|invalid/i),
    );
    expect(markFailed).not.toHaveBeenCalled();
    expect(markPublished).not.toHaveBeenCalled();
  });

  it('on graceful stop, releases unprocessed claimed leases and does not publish them', async () => {
    const now = new Date('2026-07-10T12:00:00Z');
    const claimed = [
      row({
        id: 'r1',
        topic: 'scrape-listing',
        dedupeKey: 'scrape-listing_1',
        payload: {
          importId: '1',
          userId: 'u',
          orgId: null,
          url: 'https://example.com/1',
        },
      }),
      row({
        id: 'r2',
        topic: 'scrape-listing',
        dedupeKey: 'scrape-listing_2',
        payload: {
          importId: '2',
          userId: 'u',
          orgId: null,
          url: 'https://example.com/2',
        },
      }),
      row({
        id: 'r3',
        topic: 'scrape-listing',
        dedupeKey: 'scrape-listing_3',
        payload: {
          importId: '3',
          userId: 'u',
          orgId: null,
          url: 'https://example.com/3',
        },
      }),
    ];
    let processed = 0;
    const markPublished = vi.fn(async () => {});
    const releaseClaims = vi.fn(async () => {});
    const result = await runOutboxBatch({
      workerId: 'w1',
      now,
      claim: vi.fn(async () => claimed),
      markPublished,
      markFailed: vi.fn(async () => {}),
      releaseClaims,
      // Stop after the first successful publish.
      shouldStop: () => processed >= 1,
      publishers: publishers({
        'scrape-listing': vi.fn(async () => {
          processed += 1;
        }),
      }),
    });

    expect(result.published).toBe(1);
    expect(result.released).toBe(2);
    expect(markPublished).toHaveBeenCalledTimes(1);
    expect(markPublished).toHaveBeenCalledWith(
      'r1',
      claimed[0]!.claimToken,
      now,
    );
    expect(releaseClaims.mock.calls).toEqual([
      [[{ id: 'r2', claimToken: claimed[1]!.claimToken }], now],
      [[{ id: 'r3', claimToken: claimed[2]!.claimToken }], now],
    ]);
  });

  it('logs a lost claim without a second mutation and continues later rows', async () => {
    const now = new Date('2026-07-10T12:00:00Z');
    const claimed = [
      row({
        id: 'lost-row',
        claimToken: '12345678-secret-rest',
        topic: 'import-photos',
        dedupeKey: 'import-photos_lost',
        payload: { importId: 'lost', userId: 'u-1', orgId: null },
      }),
      row({
        id: 'later-row',
        topic: 'import-photos',
        dedupeKey: 'import-photos_later',
        payload: { importId: 'later', userId: 'u-1', orgId: null },
      }),
    ];
    const markPublished = vi
      .fn()
      .mockRejectedValueOnce(new OutboxClaimLostError('lost-row'))
      .mockResolvedValueOnce(undefined);
    const markFailed = vi.fn(async () => {});
    const markTerminalFailed = vi.fn(async () => {});
    const log = vi.fn();

    const result = await runOutboxBatch({
      workerId: 'worker-7',
      now,
      log,
      claim: vi.fn(async () => claimed),
      markPublished,
      markFailed,
      markTerminalFailed,
      publishers: publishers(),
    });

    expect(result).toEqual({
      claimed: 2,
      published: 1,
      failed: 0,
      released: 0,
    });
    expect(markPublished).toHaveBeenNthCalledWith(
      1,
      'lost-row',
      '12345678-secret-rest',
      now,
    );
    expect(markPublished).toHaveBeenNthCalledWith(
      2,
      'later-row',
      claimed[1]!.claimToken,
      now,
    );
    expect(markFailed).not.toHaveBeenCalled();
    expect(markTerminalFailed).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('claim_lost'), {
      rowId: 'lost-row',
      workerId: 'worker-7',
      claimTokenPrefix: '12345678',
    });
  });

  it('releases shutdown claims individually, counts successes, and continues after claim loss', async () => {
    const now = new Date('2026-07-10T12:00:00Z');
    const claimed = ['r1', 'r2', 'r3'].map((id) =>
      row({
        id,
        claimToken: `${id}-token-secret`,
        topic: 'import-photos',
        dedupeKey: `import-photos_${id}`,
        payload: { importId: id, userId: 'u-1', orgId: null },
      }),
    );
    const releaseClaims = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new OutboxClaimLostError('r2'))
      .mockResolvedValueOnce(undefined);
    const log = vi.fn();

    const result = await runOutboxBatch({
      workerId: 'worker-release',
      now,
      log,
      claim: vi.fn(async () => claimed),
      releaseClaims,
      shouldStop: () => true,
      markPublished: vi.fn(async () => {}),
      markFailed: vi.fn(async () => {}),
      publishers: publishers(),
    });

    expect(result).toEqual({
      claimed: 3,
      published: 0,
      failed: 0,
      released: 2,
    });
    expect(releaseClaims.mock.calls).toEqual([
      [[{ id: 'r1', claimToken: 'r1-token-secret' }], now],
      [[{ id: 'r2', claimToken: 'r2-token-secret' }], now],
      [[{ id: 'r3', claimToken: 'r3-token-secret' }], now],
    ]);
    expect(log).toHaveBeenCalledWith('[outbox] claim_lost', {
      rowId: 'r2',
      workerId: 'worker-release',
      claimTokenPrefix: 'r2-token',
    });
  });

  it('explicitly skips a claimed row without a claim token', async () => {
    const now = new Date('2026-07-10T12:00:00Z');
    const tokenless: JobOutboxRow = {
      ...row({
        id: 'tokenless',
        topic: 'import-photos',
        dedupeKey: 'import-photos_tokenless',
        payload: { importId: 'tokenless', userId: 'u-1', orgId: null },
      }),
      claimToken: null,
    };
    const markPublished = vi.fn(async () => {});
    const markFailed = vi.fn(async () => {});
    const markTerminalFailed = vi.fn(async () => {});
    const publish = vi.fn(async () => {});
    const log = vi.fn();

    const result = await runOutboxBatch({
      workerId: 'worker-token',
      now,
      log,
      claim: vi.fn(async () => [tokenless]),
      markPublished,
      markFailed,
      markTerminalFailed,
      publishers: publishers({ 'import-photos': publish }),
    });

    expect(result).toEqual({
      claimed: 1,
      published: 0,
      failed: 0,
      released: 0,
    });
    expect(publish).not.toHaveBeenCalled();
    expect(markPublished).not.toHaveBeenCalled();
    expect(markFailed).not.toHaveBeenCalled();
    expect(markTerminalFailed).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith('[outbox] invalid_claim', {
      rowId: 'tokenless',
      workerId: 'worker-token',
      reason: 'missing_claim_token',
    });
  });

  it('emits queue-age and failure metrics via the log hook', async () => {
    const now = new Date('2026-07-10T12:00:00Z');
    const createdAt = new Date('2026-07-10T11:59:00Z'); // 60s age
    const log = vi.fn();
    await runOutboxBatch({
      workerId: 'w1',
      now,
      log,
      claim: vi.fn(async () => [
        row({
          topic: 'scrape-listing',
          dedupeKey: 'scrape-listing_m',
          payload: {
            importId: 'm',
            userId: 'u',
            orgId: null,
            url: 'https://example.com/m',
          },
          createdAt,
        }),
      ]),
      markPublished: vi.fn(async () => {}),
      markFailed: vi.fn(async () => {}),
      publishers: publishers(),
    });

    expect(log).toHaveBeenCalledWith(
      '[outbox] batch',
      expect.objectContaining({
        claimed: 1,
        published: 1,
        failed: 0,
        oldestAgeMs: 60_000,
      }),
    );
  });
});

describe('startOutboxPublisher', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('polls ~2s and stop() ends the loop without leaving a hanging timer', async () => {
    vi.useFakeTimers();
    const runBatch = vi.fn(async () => ({
      claimed: 0,
      published: 0,
      failed: 0,
      released: 0,
    }));
    const handle = startOutboxPublisher({
      workerId: 'w1',
      publishers: publishers(),
      pollMs: 2_000,
      runBatch,
    });

    // First tick is deferred until the first interval (or immediate depending on impl).
    await vi.advanceTimersByTimeAsync(0);
    // Allow any immediate kickoff.
    await Promise.resolve();

    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.resolve();
    expect(runBatch.mock.calls.length).toBeGreaterThanOrEqual(1);

    const callsBeforeStop = runBatch.mock.calls.length;
    await handle.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(runBatch.mock.calls.length).toBe(callsBeforeStop);
  });
});

describe('viewing notification email with an empty agent name', () => {
  it('keeps the notification instead of poisoning the row', () => {
    const parsed = parseViewingNotificationOutboxPayload({
      notification: { kind: 'agent_new_request', userId: 'u-1', viewingId: 'v-1' },
      email: {
        to: 'agent@example.com',
        agentDisplayName: '',
        agentLocale: 'en',
        buyerName: 'Ana',
        whenText: 'Sat',
        listingLabel: null,
        inboxHref: 'https://example.com',
      },
    });
    expect(parsed?.email?.agentDisplayName).toBe('there');
  });
});
