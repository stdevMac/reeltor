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

        send('status', {
          transport: config.waTransport,
          telegramEnabled: config.telegramEnabled,
          paired,
          displayPhoneNumber: session?.displayPhoneNumber ?? null,
          workJid: session?.workJid ?? null,
        });

        await subscriber.onEvent(user.id, (evt) => {
          send(evt.kind, evt);
        });

        const keepalive = setInterval(() => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(': keepalive\n\n'));
          } catch {
            closed = true;
          }
        }, 25_000);

        request.signal.addEventListener('abort', () => {
          closed = true;
          clearInterval(keepalive);
          void redis.quit().catch(() => {});
          try {
            controller.close();
          } catch {
            // already closed
          }
        });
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
