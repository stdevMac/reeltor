import { NextResponse } from 'next/server';
import { agentProfile, db, getSettings } from '@reeltor/db';
import {
  parseTelegramUpdate,
  verifyTelegramWebhookSecret,
  type InboundWireMessage,
} from '@reeltor/messaging';
import { waInboundBacklog, waInboundPublisher } from '@/lib/wa-inbound-redis';

export const runtime = 'nodejs';

async function deliverInbound(
  userId: string,
  message: InboundWireMessage,
): Promise<boolean> {
  let receiverCount = 0;
  try {
    receiverCount = await waInboundPublisher().publishInbound(userId, message);
  } catch {
    receiverCount = 0;
  }
  if (receiverCount > 0) return true;
  try {
    await waInboundBacklog().push(userId, message);
    return true;
  } catch {
    return false;
  }
}

/**
 * POST /api/telegram/webhook
 *
 * Optional webhook endpoint for Telegram Bot API (`TELEGRAM_WEBHOOK_URL`).
 * Verifies `X-Telegram-Bot-Api-Secret-Token` against `TELEGRAM_WEBHOOK_SECRET`
 * when configured, parses private buyer updates, and forwards them to the
 * worker messaging module via Redis pub/sub + durable backlog.
 */
export async function POST(request: Request) {
  const settings = await getSettings(['TELEGRAM_WEBHOOK_SECRET', 'TELEGRAM_MODE']);
  const mode = (settings.TELEGRAM_MODE ?? 'polling').trim().toLowerCase();
  if (mode !== 'webhook') {
    return NextResponse.json(
      { ok: false, error: 'webhook_disabled' },
      { status: 404 },
    );
  }

  // SECURITY: always fail closed — never accept webhook requests when
  // TELEGRAM_WEBHOOK_SECRET is unset or does not match.
  const expectedSecret = settings.TELEGRAM_WEBHOOK_SECRET?.trim();
  const provided = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
  if (!expectedSecret || !verifyTelegramWebhookSecret(provided, expectedSecret)) {
    return NextResponse.json({ ok: false, error: 'bad_secret' }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ ok: true, ignored: 'unparseable' }, { status: 200 });
  }

  const wire = parseTelegramUpdate(payload);
  if (!wire) {
    return NextResponse.json({ ok: true, ignored: 'non_message' }, { status: 200 });
  }

  const [agent] = await db
    .select({ userId: agentProfile.userId })
    .from(agentProfile)
    .limit(1);
  if (!agent) {
    return NextResponse.json({ ok: true, ignored: 'no_agent' }, { status: 200 });
  }

  const delivered = await deliverInbound(agent.userId, wire);
  if (!delivered) {
    return NextResponse.json(
      { ok: false, error: 'delivery_failed' },
      { status: 502 },
    );
  }

  return NextResponse.json({ ok: true }, { status: 200 });
}
