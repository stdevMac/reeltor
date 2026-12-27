import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db, getSettings, whatsappSessions } from '@reeltor/db';
import { resolveMessagingConfig } from '@reeltor/messaging';
import { ensureUser, UnauthenticatedError } from '@/lib/ensure-user';
import { makeWaSubscriber } from '@/lib/wa-control';
import { isWhatsappPaired } from '@/app/[locale]/app/listings/[id]/_pairing';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/whatsapp/status
 *
 * Returns the agent's WhatsApp transport configuration and pairing status.
 * When `Accept: text/event-stream` is sent (e.g. from `/app/whatsapp` during
 * Evolution QR pairing), upgrades to an SSE stream forwarding `wa:events:<userId>`
 * (`qr`, `connected`, `disconnected`, `error`, `state`).
 */
export async function GET(request: Request) {
  let user;
  try {
    user = await ensureUser();
  } catch (err) {
    if (err instanceof UnauthenticatedError) {
      return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
    }
    throw err;
  }

  const liveSettings = await getSettings([
    'WA_TRANSPORT',
    'TELEGRAM_BOT_TOKEN',
    'WA_META_ACCESS_TOKEN',
    'WA_META_PHONE_NUMBER_ID',
    'WA_META_DISPLAY_PHONE_NUMBER',
    'EVOLUTION_API_URL',
    'EVOLUTION_API_KEY',
    'EVOLUTION_INSTANCE_NAME',
  ]);
  const config = resolveMessagingConfig({
    ...process.env,
    ...liveSettings,
    EVOLUTION_INSTANCE_PREFIX:
      liveSettings.EVOLUTION_INSTANCE_NAME ??
      process.env.EVOLUTION_INSTANCE_PREFIX,
  });
  const [session] = await db
    .select({
      workJid: whatsappSessions.workJid,
      phoneNumberId: whatsappSessions.phoneNumberId,
      displayPhoneNumber: whatsappSessions.displayPhoneNumber,
      connectionType: whatsappSessions.connectionType,
      lastConnectedAt: whatsappSessions.lastConnectedAt,
      lastDisconnectReason: whatsappSessions.lastDisconnectReason,
    })
    .from(whatsappSessions)
    .where(eq(whatsappSessions.userId, user.id))
    .limit(1);

  const paired = isWhatsappPaired(session);

  const accept = request.headers.get('accept') ?? '';
  if (accept.includes('text/event-stream')) {
    const encoder = new TextEncoder();
    const { subscriber, redis } = makeWaSubscriber();

    let closed = false;
    let keepalive: ReturnType<typeof setInterval> | null = null;
    // Every exit (client abort, reader cancel, failed subscribe) must release
    // the dedicated Redis connection, or each dropped tab leaks one.
    const release = () => {
      if (closed) return;
      closed = true;
      if (keepalive) clearInterval(keepalive);
      void redis.quit().catch(() => {});
    };

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const abort = () => {
          release();
          try {
            controller.close();
          } catch {
            // already closed
          }
        };
        if (request.signal.aborted) {
          abort();
          return;
        }
        request.signal.addEventListener('abort', abort, { once: true });

        const write = (chunk: string) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            release();
          }
        };
        const send = (event: string, data: unknown) =>
          write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

        send('status', {
          transport: config.waTransport,
          telegramEnabled: config.telegramEnabled,
          paired,
          displayPhoneNumber: session?.displayPhoneNumber ?? null,
          workJid: session?.workJid ?? null,
        });

        try {
          await subscriber.onEvent(user.id, (evt) => {
            send(evt.kind, evt);
          });
        } catch {
          abort();
          return;
        }
        // The client may have gone away while the subscribe was in flight.
        if (closed) return;
        keepalive = setInterval(() => write(': keepalive\n\n'), 25_000);
      },
      cancel() {
        release();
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
      transport: config.waTransport,
      telegramEnabled: config.telegramEnabled,
      paired,
      displayPhoneNumber: session?.displayPhoneNumber ?? null,
      workJid: session?.workJid ?? null,
      connectionType: session?.connectionType ?? null,
      lastConnectedAt: session?.lastConnectedAt?.toISOString() ?? null,
      lastDisconnectReason: session?.lastDisconnectReason ?? null,
    },
    { status: 200 },
  );
}
