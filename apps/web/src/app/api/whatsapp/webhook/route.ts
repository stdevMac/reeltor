import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db, getSettings, whatsappSessions } from '@reeltor/db';
import {
  parseMetaDeliveryFailures,
  parseMetaWebhookPayload,
  verifyMetaSignature,
  verifyMetaWebhookChallenge,
  type InboundWireMessage,
} from '@reeltor/messaging';
import { resolvePrimaryAgentUserId } from '@/lib/primary-agent';
import { recordWaDeliveryFailure } from '@/lib/wa-delivery-failures';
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

async function resolveTargetUserId(phoneNumberId: string): Promise<string | null> {
  const [session] = await db
    .select({ userId: whatsappSessions.userId })
    .from(whatsappSessions)
    .where(eq(whatsappSessions.phoneNumberId, phoneNumberId))
    .limit(1);
  if (session) return session.userId;

  // Single-agent self-hosted fallback when WA_META_PHONE_NUMBER_ID is configured
  const { WA_META_PHONE_NUMBER_ID: configuredPhoneId } = await getSettings([
    'WA_META_PHONE_NUMBER_ID',
  ]);
  if (configuredPhoneId && configuredPhoneId === phoneNumberId) {
    return resolvePrimaryAgentUserId();
  }
  return null;
}

/**
 * GET /api/whatsapp/webhook
 *
 * Official Meta WhatsApp Cloud API subscription challenge verification.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const { WA_META_VERIFY_TOKEN: verifyToken } = await getSettings([
    'WA_META_VERIFY_TOKEN',
  ]);
  const verified = verifyMetaWebhookChallenge(
    url.searchParams,
    verifyToken,
  );
  if (!verified.ok) {
    return new NextResponse('Forbidden', { status: 403 });
  }
  return new NextResponse(verified.challenge, {
    status: 200,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

/**
 * POST /api/whatsapp/webhook
 *
 * Official Meta WhatsApp Cloud API inbound webhook. Verifies
 * `X-Hub-Signature-256` HMAC-SHA256 using `WA_META_APP_SECRET`, parses inbound
 * messages, and forwards them to the embedded worker messaging module via
 * Redis pub/sub with durable backlog fallback. Failed delivery statuses are
 * stamped on the message they belong to.
 */
export async function POST(request: Request) {
  const rawBody = Buffer.from(await request.arrayBuffer());
  const { WA_META_APP_SECRET: appSecret } = await getSettings([
    'WA_META_APP_SECRET',
  ]);
  const sig = request.headers.get('X-Hub-Signature-256');

  if (!verifyMetaSignature({ rawBody, signatureHeader: sig, appSecret })) {
    return NextResponse.json({ ok: false, error: 'bad_signature' }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return NextResponse.json({ ok: true, ignored: 'unparseable' }, { status: 200 });
  }

  const events = parseMetaWebhookPayload(payload);
  for (const evt of events) {
    const userId = await resolveTargetUserId(evt.phoneNumberId);
    if (!userId) continue;
    const delivered = await deliverInbound(userId, evt.message);
    if (!delivered) {
      return NextResponse.json(
        { ok: false, error: 'delivery_failed' },
        { status: 502 },
      );
    }
  }

  for (const failure of parseMetaDeliveryFailures(payload)) {
    // Best effort: an error here must not make Meta resend the buyer messages
    // handled above.
    try {
      await recordWaDeliveryFailure(failure);
    } catch (err) {
      console.error(
        '[whatsapp:webhook] delivery failure not recorded',
        err instanceof Error ? err.message : err,
      );
    }
  }

  return NextResponse.json({ ok: true, processed: events.length }, { status: 200 });
}
