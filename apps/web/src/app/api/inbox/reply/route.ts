import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import IORedis from 'ioredis';
import {
  actorRecordPredicate,
  conversations,
  db,
  getSettings,
  insertOutbox,
  loadWhatsappPairing,
  lockWorkspaceTransition,
  messages,
  resolveWorkspaceScope,
  threadNumberAgent,
} from '@reeltor/db';
import {
  isRunnerLive,
  isTelegramPeerJid,
  isWebPeerJid,
  isWhatsappPeerJid,
  resolveMessagingConfig,
  webChatChannel,
  webSessionIdFromJid,
} from '@reeltor/messaging';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { ensureUser, UnauthenticatedError } from '@/lib/ensure-user';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { isOwnUploadKey } from '@/lib/r2-key-guard';
import { checkUploadedObjectSize } from '@/lib/upload-object-size';
import { env } from '@/env';

export const runtime = 'nodejs';

const RL_LIMIT = 20;
const RL_WINDOW_S = 60;

let beforeManualIntentForTests: (() => Promise<void>) | null = null;

export function __setBeforeManualIntentForTests(
  hook: (() => Promise<void>) | null,
): void {
  beforeManualIntentForTests = hook;
}

const bodySchema = z
  .object({
    conversationId: z.string().guid(),
    text: z.string().min(1).max(5000).optional(),
    media: z
      .object({
        kind: z.enum(['image', 'audio']),
        key: z.string().min(1).max(300),
        mimeType: z.string().max(120).optional(),
      })
      .optional(),
  })
  .refine((d) => Boolean(d.text) || Boolean(d.media), {
    message: 'text_or_media_required',
  });

async function publishWebChatNotification(
  sessionId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const redis = new IORedis(env.REDIS_URL, {
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
    lazyConnect: true,
    enableOfflineQueue: false,
  });
  try {
    await redis.connect();
    await redis.publish(webChatChannel(sessionId), JSON.stringify(payload));
  } catch {
    // Best-effort real-time push; buyer polling fallback still reads from Postgres.
  } finally {
    await redis.quit().catch(() => {});
  }
}

async function checkMessagingWorkerLive(): Promise<boolean> {
  const redis = new IORedis(env.REDIS_URL, {
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
    lazyConnect: true,
    enableOfflineQueue: false,
  });
  try {
    await redis.connect();
    return await isRunnerLive(redis);
  } catch {
    return false;
  } finally {
    await redis.quit().catch(() => {});
  }
}

/**
 * POST /api/inbox/reply
 *
 * Unified agent reply endpoint supporting all 3 channels:
 *   - `web`: persists outbound message directly in Postgres and publishes a
 *     real-time Redis notification on `chat:web:<sessionId>` (zero external accounts!)
 *   - `telegram`: verifies worker messaging heartbeat and enqueues durable `wa-outbound`
 *   - `whatsapp`: verifies worker heartbeat + WhatsApp pairing and enqueues `wa-outbound`
 */
export async function POST(request: Request) {
  let user;
  try {
    user = await ensureUser();
  } catch (err) {
    if (err instanceof UnauthenticatedError) {
      return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
    }
    throw err;
  }

  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }

  const rl = await checkRateLimit(`inbox-reply:${user.id}`, RL_LIMIT, RL_WINDOW_S);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAfter: rl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  let body: z.infer<typeof bodySchema>;
  try {
    const raw = await request.json();
    body = bodySchema.parse(raw);
  } catch {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  if (body.media && !isOwnUploadKey(user.id, body.media.key)) {
    return NextResponse.json({ error: 'invalid_media_key' }, { status: 400 });
  }
  if (body.media) {
    const sizeCheck = await checkUploadedObjectSize(body.media.key);
    if (!sizeCheck.ok) {
      return NextResponse.json(
        sizeCheck.error === 'file_too_large'
          ? {
              error: sizeCheck.error,
              maxBytes: sizeCheck.maxBytes,
              gotBytes: sizeCheck.gotBytes,
            }
          : { error: sizeCheck.error },
        { status: sizeCheck.status },
      );
    }
  }

  const mediaUrl = body.media ? await publicDownload(body.media.key) : null;

  await beforeManualIntentForTests?.();

  // Pre-check channel to determine whether we need external messaging liveness.
  const [convPreview] = await db
    .select({
      id: conversations.id,
      channel: conversations.channel,
      buyerJid: conversations.buyerJid,
    })
    .from(conversations)
    .where(eq(conversations.id, body.conversationId))
    .limit(1);

  const isWebConv =
    convPreview &&
    (convPreview.channel === 'web' || isWebPeerJid(convPreview.buyerJid));

  if (convPreview && !isWebConv) {
    const config = resolveMessagingConfig({
      ...process.env,
      ...(await getSettings(['WA_TRANSPORT', 'TELEGRAM_BOT_TOKEN'])),
    });
    const channelOn =
      convPreview.channel === 'telegram' ||
      isTelegramPeerJid(convPreview.buyerJid)
        ? config.telegramEnabled
        : config.waTransport !== 'disabled';
    if (!channelOn) {
      return NextResponse.json({ error: 'channel_off' }, { status: 409 });
    }
    const live = await checkMessagingWorkerLive();
    if (!live) {
      return NextResponse.json({ error: 'runner_offline' }, { status: 503 });
    }
  }

  const mutation = await db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, user.id);
    const scope = await resolveWorkspaceScope(user.id, tx);
    if (scope.kind === 'organization' && scope.role === 'viewer') {
      return { error: 'viewer_read_only' as const };
    }
    const [conv] = await tx
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.id, body.conversationId),
          actorRecordPredicate(scope, conversations),
        ),
      );
    if (!conv) return { error: 'conversation_not_found' as const };
    if (conv.mode === 'opted_out') return { error: 'opted_out' as const };

    const channel: 'web' | 'telegram' | 'whatsapp' =
      conv.channel === 'web' || isWebPeerJid(conv.buyerJid)
        ? 'web'
        : conv.channel === 'telegram' || isTelegramPeerJid(conv.buyerJid)
          ? 'telegram'
          : 'whatsapp';

    const messageId = randomUUID();
    const sentAt = new Date();

    // ── Built-in 2-Way Web Chat (zero external accounts!) ─────────────────
    if (channel === 'web') {
      await tx.insert(messages).values({
        id: messageId,
        conversationId: body.conversationId,
        direction: 'out',
        senderJid: `agent:${user.id}`,
        bodyText: body.text ?? null,
        aiMeta: {
          source: 'manual_agent',
          delivery: 'delivered',
          deliveryState: 'accepted',
          channel: 'web',
        },
        media: body.media
          ? {
              kind: body.media.kind,
              r2Key: body.media.key,
              mimeType: body.media.mimeType ?? null,
            }
          : null,
        createdAt: sentAt,
      });

      const [updated] = await tx
        .update(conversations)
        .set({
          lastMessageAt: sentAt,
          mode: sql`CASE WHEN ${conversations.mode} IN ('auto','escalated','awaiting_agent','reply_pending_approval') THEN 'taken_over' ELSE ${conversations.mode} END`,
          // A draft waiting for the agent's OK is answered now.
          pendingDraft: null,
        })
        .where(eq(conversations.id, body.conversationId))
        .returning({ mode: conversations.mode });

      return {
        channel: 'web' as const,
        messageId,
        sentAt: sentAt.toISOString(),
        sessionId: webSessionIdFromJid(conv.buyerJid),
        convMode: conv.mode,
        updatedMode: updated?.mode,
      };
    }

    // ── External Channels (Telegram / WhatsApp) ───────────────────────────
    let senderJid: string | null = null;
    if (channel === 'whatsapp') {
      if (!isWhatsappPeerJid(conv.buyerJid)) {
        return { error: 'unsupported_peer' as const };
      }
      // The number the buyer writes to, which can still be a teammate's.
      const { usable, ownJid } = await loadWhatsappPairing(
        await threadNumberAgent(tx, conv),
        { executor: tx },
      );
      if (!usable) return { error: 'not_paired' as const };
      senderJid = ownJid;
    } else {
      senderJid = 'tg:bot';
    }

    const deliveryKey = `${channel}-manual:${messageId}`;
    await tx.insert(messages).values({
      id: messageId,
      conversationId: body.conversationId,
      direction: 'out',
      senderJid,
      bodyText: body.text ?? null,
      aiMeta: {
        source: 'manual_agent',
        delivery: 'pending',
        deliveryState: 'reserved',
        deliveryKey,
        channel,
      },
      media: body.media
        ? {
            kind: body.media.kind,
            r2Key: body.media.key,
            mimeType: body.media.mimeType ?? null,
          }
        : null,
      createdAt: sentAt,
    });

    const [updated] = await tx
      .update(conversations)
      .set({
        lastMessageAt: sentAt,
        mode: sql`CASE WHEN ${conversations.mode} IN ('auto','escalated','awaiting_agent','reply_pending_approval') THEN 'taken_over' ELSE ${conversations.mode} END`,
        // A draft waiting for the agent's OK is answered now.
        pendingDraft: null,
      })
      .where(eq(conversations.id, body.conversationId))
      .returning({ mode: conversations.mode });

    const command = {
      kind: 'agent_reply' as const,
      buyerJid: conv.buyerJid,
      text: body.text ?? '',
      conversationId: body.conversationId,
      listingId: conv.listingId,
      messageId,
      ...(body.media && mediaUrl
        ? { media: { kind: body.media.kind, url: mediaUrl } }
        : {}),
    };

    await insertOutbox(tx, {
      topic: 'wa-outbound',
      dedupeKey: `wa-outbound_${messageId}`,
      payload: {
        userId: user.id,
        orgId: scope.kind === 'organization' ? scope.orgId : null,
        command,
      },
    });

    return {
      channel,
      messageId,
      sentAt: sentAt.toISOString(),
      sessionId: null,
      convMode: conv.mode,
      updatedMode: updated?.mode,
    };
  });

  if ('error' in mutation) {
    const status =
      mutation.error === 'conversation_not_found'
        ? 404
        : mutation.error === 'not_paired' || mutation.error === 'unsupported_peer'
          ? 400
          : 403;
    return NextResponse.json({ error: mutation.error }, { status });
  }

  const aiPaused =
    mutation.updatedMode === 'taken_over' && mutation.convMode !== 'taken_over';

  if (mutation.channel === 'web') {
    if (mutation.sessionId) {
      await publishWebChatNotification(mutation.sessionId, {
        id: mutation.messageId,
        direction: 'out',
        bodyText: body.text ?? null,
        source: 'manual_agent',
        media: body.media
          ? {
              kind: body.media.kind,
              url: mediaUrl,
              mimeType: body.media.mimeType ?? null,
            }
          : null,
        createdAt: mutation.sentAt,
      });
    }
    return NextResponse.json(
      {
        ok: true,
        queued: true,
        delivered: true,
        channel: 'web',
        messageId: mutation.messageId,
        aiPaused,
      },
      { status: 200 },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      queued: true,
      channel: mutation.channel,
      messageId: mutation.messageId,
      aiPaused,
    },
    { status: 200 },
  );
}
