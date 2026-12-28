import { NextResponse } from 'next/server';
import { and, asc, eq, gt, inArray } from 'drizzle-orm';
import { z } from 'zod';
import IORedis from 'ioredis';
import { conversations, db, messages } from '@reeltor/db';
import { messageDeliveredSql } from '@reeltor/db/message-kind';
import { webChatChannel } from '@reeltor/messaging';
import { env } from '@/env';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const uuidSchema = z.string().guid();
const HISTORY_PAGE = 100;

interface ChatMessageDTO {
  id: string;
  direction: string;
  bodyText: string | null;
  media: Record<string, unknown> | null;
  source: string | null;
  createdAt: string;
}

function toDto(row: {
  id: string;
  direction: string;
  bodyText: string | null;
  media: Record<string, unknown> | null;
  aiMeta: Record<string, unknown> | null;
  createdAt: Date;
}): ChatMessageDTO {
  const source =
    row.aiMeta && typeof row.aiMeta.source === 'string'
      ? row.aiMeta.source
      : null;
  return {
    id: row.id,
    direction: row.direction,
    bodyText: row.bodyText,
    media: row.media,
    source,
    createdAt: row.createdAt.toISOString(),
  };
}

async function fetchMessagesAfter(
  conversationId: string,
  afterId: string | null,
): Promise<ChatMessageDTO[]> {
  let afterCreatedAt: Date | null = null;
  if (afterId && uuidSchema.safeParse(afterId).success) {
    const [cursor] = await db
      .select({ createdAt: messages.createdAt })
      .from(messages)
      .where(
        and(
          eq(messages.id, afterId),
          eq(messages.conversationId, conversationId),
        ),
      )
      .limit(1);
    if (cursor) afterCreatedAt = cursor.createdAt;
  }

  const rows = await db
    .select({
      id: messages.id,
      direction: messages.direction,
      bodyText: messages.bodyText,
      media: messages.media,
      aiMeta: messages.aiMeta,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        // Alerts to the agent and bookkeeping are none of the buyer's business.
        inArray(messages.direction, ['in', 'out']),
        messageDeliveredSql(),
        afterCreatedAt ? gt(messages.createdAt, afterCreatedAt) : undefined,
      ),
    )
    .orderBy(asc(messages.createdAt))
    .limit(HISTORY_PAGE);

  return rows.filter((r) => r.id !== afterId).map(toDto);
}

/**
 * GET /api/listing-chat/[sessionId]
 *
 * Buyer-facing 2-way Web Chat history and live stream endpoint:
 *   - Default JSON mode (`?after=<messageId>`): returns messages in chronological
 *     order for clean fallback polling.
 *   - SSE mode (`Accept: text/event-stream`): emits any missed messages since
 *     `?after=<messageId>`, then subscribes to Redis `chat:web:<sessionId>` to
 *     push agent replies to the buyer in real time with zero external accounts.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const { sessionId } = await params;
  if (!uuidSchema.safeParse(sessionId).success) {
    return NextResponse.json({ error: 'invalid_session' }, { status: 400 });
  }

  const buyerJid = `web:${sessionId}`;
  const [conv] = await db
    .select({
      id: conversations.id,
      mode: conversations.mode,
      listingId: conversations.listingId,
    })
    .from(conversations)
    .where(
      and(
        eq(conversations.buyerJid, buyerJid),
        eq(conversations.channel, 'web'),
      ),
    )
    .limit(1);

  if (!conv) {
    // Nothing to stream before the first message. A JSON answer would be an
    // error to EventSource; this event sends the panel to polling.
    if (request.headers.get('accept')?.includes('text/event-stream')) {
      return new NextResponse('event: fallback\ndata: {"reason":"no_conversation"}\n\n', {
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
        },
      });
    }
    return NextResponse.json(
      { sessionId, conversationId: null, mode: null, messages: [] },
      { status: 200 },
    );
  }

  const url = new URL(request.url);
  const afterId = url.searchParams.get('after');
  const initialMessages = await fetchMessagesAfter(conv.id, afterId);

  const accept = request.headers.get('accept') ?? '';
  if (accept.includes('text/event-stream')) {
    const encoder = new TextEncoder();
    const channel = webChatChannel(sessionId);
    const subRedis = new IORedis(env.REDIS_URL, {
      maxRetriesPerRequest: 1,
      connectTimeout: 3000,
      lazyConnect: true,
    });

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let closed = false;
        const send = (event: string, data: unknown) => {
          if (closed) return;
          try {
            controller.enqueue(
              encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
            );
          } catch {
            closed = true;
          }
        };

        send('connected', {
          sessionId,
          conversationId: conv.id,
          mode: conv.mode,
        });
        const sentIds = new Set<string>();
        let lastId = afterId;
        const sendRows = (rows: ChatMessageDTO[]) => {
          for (const msg of rows) {
            lastId = msg.id;
            if (sentIds.has(msg.id)) continue;
            sentIds.add(msg.id);
            send('message', msg);
          }
        };
        sendRows(initialMessages);

        const keepalive = setInterval(() => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(': keepalive\n\n'));
          } catch {
            closed = true;
          }
        }, 25_000);
        const cleanup = () => {
          closed = true;
          clearInterval(keepalive);
          void subRedis.quit().catch(() => {});
          try {
            controller.close();
          } catch {
            // already closed
          }
        };
        // Registered before the Redis handshake: a buyer who closes the panel
        // while it connects would otherwise leak the connection and the timer.
        request.signal.addEventListener('abort', cleanup);

        try {
          await subRedis.connect();
          await subRedis.subscribe(channel);
          subRedis.on('message', (ch, raw) => {
            if (ch !== channel || closed) return;
            try {
              send('message', JSON.parse(raw));
            } catch {
              // ignore malformed
            }
          });
          // Catch up on replies saved between the first read and the
          // subscription, and on histories longer than one page.
          for (;;) {
            const rows = await fetchMessagesAfter(conv.id, lastId);
            sendRows(rows);
            if (closed || rows.length < HISTORY_PAGE - 1) break;
          }
        } catch {
          send('fallback', { reason: 'redis_unavailable' });
        }
        // Aborted while connecting: the first quit() may have run too early.
        if (request.signal.aborted) subRedis.disconnect();
      },
    });

    return new NextResponse(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  }

  return NextResponse.json(
    {
      sessionId,
      conversationId: conv.id,
      mode: conv.mode,
      messages: initialMessages,
    },
    { status: 200 },
  );
}
