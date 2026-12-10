import { beforeEach, describe, expect, it, vi } from 'vitest';

const checkUploadedObjectSizeMock = vi.hoisted(() => vi.fn());
const selectMock = vi.hoisted(() => vi.fn());
const insertMock = vi.hoisted(() => vi.fn());
const updateMock = vi.hoisted(() => vi.fn());
const transactionMock = vi.hoisted(() => vi.fn());
const insertOutboxMock = vi.hoisted(() => vi.fn());
const isRunnerLiveMock = vi.hoisted(() => vi.fn());
const assertNotViewerMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: vi.fn().mockResolvedValue({ id: 'u1' }),
  UnauthenticatedError: class UnauthenticatedError extends Error {},
}));
// The route's DB module is fully stubbed below, so getOrgContext (used by the
// real assertNotViewer) is not available. Stub assertNotViewer directly and
// provide a stand-in ViewerReadOnlyError so the route's instanceof check holds.
// The class is hoisted with the mock so the factory can reference it.
const ViewerReadOnlyError = vi.hoisted(
  () =>
    class ViewerReadOnlyError extends Error {
      constructor(message = 'viewer role is read-only') {
        super(message);
        this.name = 'ViewerReadOnlyError';
      }
    },
);
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: (...a: unknown[]) => assertNotViewerMock(...a),
  ViewerReadOnlyError,
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true, retryAfter: 0 }),
}));
vi.mock('@/lib/upload-object-size', () => ({
  checkUploadedObjectSize: checkUploadedObjectSizeMock,
}));
vi.mock('@reeltor/storage-notify/r2', () => ({
  publicDownload: vi.fn().mockResolvedValue('https://media.example.test/x.jpg'),
}));
vi.mock('@reeltor/messaging', () => ({
  isRunnerLive: isRunnerLiveMock,
  isTelegramPeerJid: (jid: string) => jid.startsWith('tg:'),
  isWebPeerJid: (jid: string) => jid.startsWith('web:'),
  isWhatsappPeerJid: (jid: string) => jid.endsWith('@s.whatsapp.net'),
  webChatChannel: (sessionId: string) => `chat:web:${sessionId}`,
  webSessionIdFromJid: (jid: string) =>
    jid.startsWith('web:') ? jid.slice('web:'.length) : null,
}));
vi.mock('@/env', () => ({
  env: { REDIS_URL: 'redis://localhost:6379' },
}));
vi.mock('ioredis', () => ({
  default: class {
    connect() {
      return Promise.resolve();
    }
    publish() {
      return Promise.resolve(1);
    }
    quit() {
      return Promise.resolve('OK');
    }
  },
}));
vi.mock('@reeltor/db', () => ({
  actorRecordPredicate: vi.fn(() => 'actor-scope'),
  resolveWorkspaceScope: vi.fn(async (userId: string) => ({
    kind: 'personal',
    userId,
  })),
  conversations: {
    id: 'conversations.id',
    userId: 'conversations.userId',
    orgId: 'conversations.orgId',
    channel: 'conversations.channel',
    buyerJid: 'conversations.buyerJid',
    mode: 'conversations.mode',
    lastMessageAt: 'conversations.lastMessageAt',
  },
  messages: {
    id: 'messages.id',
  },
  whatsappSessions: {
    userId: 'whatsappSessions.userId',
    workJid: 'whatsappSessions.workJid',
    lastConnectedAt: 'whatsappSessions.lastConnectedAt',
    lastDisconnectReason: 'whatsappSessions.lastDisconnectReason',
  },
  lockWorkspaceTransition: vi.fn(async () => {}),
  insertOutbox: insertOutboxMock,
  db: {
    select: selectMock,
    insert: insertMock,
    update: updateMock,
    transaction: transactionMock,
  },
}));

import { POST } from './route';

function postReq(body: unknown): Request {
  return new Request('http://localhost/api/whatsapp/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  isRunnerLiveMock.mockResolvedValue(true);
});

describe('POST /api/whatsapp/send media uploads', () => {
  it('rejects over-cap uploaded media before DB writes or outbound publish', async () => {
    // Default: not a viewer (no-op guard).
    assertNotViewerMock.mockResolvedValue({ user: { id: 'u1' }, org: null });
    checkUploadedObjectSizeMock.mockResolvedValueOnce({
      ok: false,
      error: 'file_too_large',
      status: 413,
      maxBytes: 100,
      gotBytes: 101,
    });

    const res = await POST(
      postReq({
        conversationId: '00000000-0000-4000-8000-000000000001',
        media: {
          kind: 'image',
          key: 'uploads/u1/huge.jpg',
          mimeType: 'image/jpeg',
        },
      }),
    );

    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({
      error: 'file_too_large',
      maxBytes: 100,
      gotBytes: 101,
    });
    expect(selectMock).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
    expect(insertOutboxMock).not.toHaveBeenCalled();
  });

  it('FIX B: blocks a read-only viewer member with 403 viewer_read_only before any DB write or publish', async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());

    const res = await POST(
      postReq({
        conversationId: '00000000-0000-4000-8000-000000000002',
        text: 'Hello from a viewer',
      }),
    );

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'viewer_read_only' });
    expect(selectMock).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
    expect(insertOutboxMock).not.toHaveBeenCalled();
  });

  it('delivers web-channel conversations directly via Postgres without external WhatsApp outbox', async () => {
    assertNotViewerMock.mockResolvedValue({ user: { id: 'u1' }, org: null });
    selectMock.mockReturnValueOnce({
      from: () => ({
        where: () => ({
          limit: async () => [
            {
              id: 'c-web',
              channel: 'web',
              buyerJid: 'web:11111111-2222-3333-4444-555555555555',
            },
          ],
        }),
      }),
    });
    const txInsertValues = vi.fn().mockResolvedValue(undefined);
    transactionMock.mockImplementationOnce(async (fn: (tx: unknown) => unknown) => {
      const tx = {
        select: () => ({
          from: () => ({
            where: async () => [
              {
                id: 'c-web',
                buyerJid: 'web:11111111-2222-3333-4444-555555555555',
                channel: 'web',
                mode: 'auto',
                listingId: null,
              },
            ],
          }),
        }),
        insert: () => ({
          values: txInsertValues,
        }),
        update: () => ({
          set: () => ({
            where: () => ({
              returning: async () => [{ mode: 'taken_over' }],
            }),
          }),
        }),
      };
      return fn(tx);
    });

    const res = await POST(
      postReq({
        conversationId: '00000000-0000-4000-8000-000000000003',
        text: 'Hello from inbox',
      }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      queued: true,
      delivered: true,
      channel: 'web',
      aiPaused: true,
      messageId: expect.any(String),
    });
    expect(txInsertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        direction: 'out',
        senderJid: 'agent:u1',
        bodyText: 'Hello from inbox',
      }),
    );
    expect(isRunnerLiveMock).not.toHaveBeenCalled();
    expect(insertOutboxMock).not.toHaveBeenCalled();
  });
});
