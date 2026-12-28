import { describe, expect, it, vi } from 'vitest';

let onMessageCb: ((ch: string, raw: string) => void) | null = null;

vi.mock('ioredis', () => ({
  default: vi.fn().mockImplementation(function () {
    return {
    connect: vi.fn(async () => {}),
    subscribe: vi.fn(async () => 1),
    on: vi.fn((event: string, cb: (ch: string, raw: string) => void) => {
      if (event === 'message') onMessageCb = cb;
    }),
    quit: vi.fn(async () => {}),
  };
  }),
}));

vi.mock('@/env', () => ({
  env: { REDIS_URL: 'redis://localhost:6379' },
}));

const SESSION_ID = '44444444-4444-4444-8444-444444444444';
const CONV_ID = '55555555-5555-4555-8555-555555555555';
const MSG_1 = {
  id: '66666666-6666-4666-8666-666666666666',
  direction: 'in',
  bodyText: 'Tiene balcón?',
  media: null,
  aiMeta: { source: 'web_chat' },
  createdAt: new Date('2026-01-01T12:00:00.000Z'),
};
const MSG_2 = {
  id: '77777777-7777-4777-8777-777777777777',
  direction: 'out',
  bodyText: 'Sí, balcón corrido al frente!',
  media: null,
  aiMeta: { source: 'manual_agent' },
  createdAt: new Date('2026-01-01T12:01:00.000Z'),
};

vi.mock('@reeltor/db', () => ({
  conversations: { id: 'id', buyerJid: 'buyer_jid', channel: 'channel', mode: 'mode', listingId: 'listing_id' },
  messages: { id: 'id', conversationId: 'conversation_id', createdAt: 'created_at' },
  db: {
    select: vi.fn((cols: Record<string, unknown>) => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            if ('listingId' in cols) {
              return [{ id: CONV_ID, mode: 'taken_over', listingId: null }];
            }
            return [{ createdAt: MSG_1.createdAt }];
          },
          orderBy: () => ({
            limit: async () => [MSG_1, MSG_2],
          }),
        }),
      }),
    })),
  },
}));

describe('GET /api/listing-chat/[sessionId]', () => {
  it('returns 400 for non-UUID sessionId', async () => {
    const { GET } = await import('./route');
    const res = await GET(new Request('http://localhost/api/listing-chat/not-a-uuid'), {
      params: Promise.resolve({ sessionId: 'not-a-uuid' }),
    });
    expect(res.status).toBe(400);
  });

  it('returns JSON history for polling fallback and filters out ?after= cursor id', async () => {
    const { GET } = await import('./route');
    const res = await GET(
      new Request(`http://localhost/api/listing-chat/${SESSION_ID}?after=${MSG_1.id}`),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.conversationId).toBe(CONV_ID);
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]).toMatchObject({
      id: MSG_2.id,
      direction: 'out',
      bodyText: 'Sí, balcón corrido al frente!',
      source: 'manual_agent',
    });
  });

  it('streams SSE events including live Redis chat:web:<sessionId> agent replies', async () => {
    const { GET } = await import('./route');
    const abort = new AbortController();
    const res = await GET(
      new Request(`http://localhost/api/listing-chat/${SESSION_ID}`, {
        headers: { Accept: 'text/event-stream' },
        signal: abort.signal,
      }),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let collected = '';

    // Read initial connected + initial message chunks
    for (let i = 0; i < 3; i++) {
      const { value } = await reader.read();
      if (value) collected += decoder.decode(value);
    }

    // Push a live agent reply over Redis pub/sub
    onMessageCb?.(
      `chat:web:${SESSION_ID}`,
      JSON.stringify({ id: 'live-1', direction: 'out', bodyText: 'Live agent reply!' }),
    );
    const liveChunk = await reader.read();
    if (liveChunk.value) collected += decoder.decode(liveChunk.value);

    abort.abort();
    expect(collected).toContain('event: connected');
    expect(collected).toContain('Live agent reply!');
  });

  it('sends the panel to polling while there is no conversation yet', async () => {
    const { GET } = await import('./route');
    const { db } = await import('@reeltor/db');
    vi.mocked(db.select).mockReturnValueOnce({
      from: () => ({ where: () => ({ limit: async () => [] }) }),
    } as never);
    const res = await GET(
      new Request(`http://localhost/api/listing-chat/${SESSION_ID}`, {
        headers: { Accept: 'text/event-stream' },
      }),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(await res.text()).toContain('event: fallback');
  });

  it('replays a reply saved while the Redis subscription was being set up', async () => {
    const late = { ...MSG_2, id: '88888888-8888-4888-8888-888888888888', bodyText: 'Late reply' };
    const { db } = await import('@reeltor/db');
    const real = vi.mocked(db.select).getMockImplementation()!;
    let pages = 0;
    vi.mocked(db.select).mockImplementation(((cols: Record<string, unknown>) =>
      'bodyText' in cols
        ? {
            from: () => ({
              where: () => ({
                orderBy: () => ({
                  limit: async () => (pages++ === 0 ? [MSG_1, MSG_2] : [late]),
                }),
              }),
            }),
          }
        : (real as (c: unknown) => unknown)(cols)) as never);
    const abort = new AbortController();
    try {
      const { GET } = await import('./route');
      const res = await GET(
        new Request(`http://localhost/api/listing-chat/${SESSION_ID}`, {
          headers: { Accept: 'text/event-stream' },
          signal: abort.signal,
        }),
        { params: Promise.resolve({ sessionId: SESSION_ID }) },
      );
      const reader = res.body!.getReader();
      let collected = '';
      for (let i = 0; i < 4; i++) {
        collected += new TextDecoder().decode((await reader.read()).value);
      }
      expect(collected).toContain('Late reply');
    } finally {
      abort.abort();
      vi.mocked(db.select).mockImplementation(real);
    }
  });
});
