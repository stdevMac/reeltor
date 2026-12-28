import { NextResponse } from 'next/server';
import { eq, sql } from 'drizzle-orm';
import {
  agentProfile,
  db,
  getSettings,
  loadWhatsappPairing,
  loadWhatsappServer,
  markWaConnected,
  markWaDisconnected,
  whatsappSessions,
} from '@reeltor/db';
import {
  e164ToJid,
  parseEvolutionWebhook,
  verifyEvolutionApiKey,
  type InboundWireMessage,
} from '@reeltor/messaging';
import { waPublisher } from '@/lib/wa-control';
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
 * Resolve the agent userId from Evolution's instance name (`<prefix>_<userIdPrefix>`
 * stored in `whatsapp_sessions.phone_number_id`, or single-agent fallback).
 */
async function resolveUserIdForInstance(instance: string): Promise<string | null> {
  const [session] = await db
    .select({ userId: whatsappSessions.userId })
    .from(whatsappSessions)
    .where(eq(whatsappSessions.phoneNumberId, instance))
    .limit(1);
  if (session) return session.userId;

  const prefixPart = instance.split('_').pop();
  if (prefixPart && /^[0-9a-f]{8}$/i.test(prefixPart)) {
    const [agent] = await db
      .select({ userId: agentProfile.userId })
      .from(agentProfile)
      .where(sql`${agentProfile.userId}::text LIKE ${`${prefixPart}%`}`)
      .limit(1);
    if (agent) return agent.userId;
  }

  // Only a lone agent can safely own an unrecognised instance; with several,
  // guessing would file one agent's buyers under another.
  const agents = await db
    .select({ userId: agentProfile.userId })
    .from(agentProfile)
    .limit(2);
  return agents.length === 1 ? agents[0]!.userId : null;
}

/**
 * POST /api/whatsapp/evolution/webhook
 *
 * Receives webhook callbacks from the optional Apache-2.0 Evolution API QR
 * sidecar (`WA_TRANSPORT=evolution`). Forwards QR & connection `WaEvent`s to
 * `/app/whatsapp` SSE subscribers and pushes inbound buyer messages to the
 * worker messaging engine.
 */
export async function POST(request: Request) {
  const { EVOLUTION_API_KEY: expectedKey } = await getSettings([
    'EVOLUTION_API_KEY',
  ]);
  const providedKey =
    request.headers.get('apikey') ??
    request.headers.get('x-evolution-apikey');

  if (!verifyEvolutionApiKey(providedKey, expectedKey)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ ok: true, ignored: 'unparseable' }, { status: 200 });
  }

  const parsed = parseEvolutionWebhook(payload);
  if (parsed.kind === 'ignored') {
    return NextResponse.json({ ok: true, ignored: parsed.rawEvent ?? 'unknown' }, { status: 200 });
  }

  const userId = await resolveUserIdForInstance(parsed.instance);
  if (!userId) {
    return NextResponse.json({ ok: true, ignored: 'unknown_instance' }, { status: 200 });
  }

  if (parsed.kind === 'qr') {
    await waPublisher.publishEvent(userId, parsed.event);
    return NextResponse.json({ ok: true, event: 'qr' }, { status: 200 });
  }

  if (parsed.kind === 'connection') {
    // A sidecar left running after the switch to Meta has nothing to say about
    // the number of Meta, and one just started nothing about its old row.
    const server = await loadWhatsappServer();
    if (
      server.waTransport !== 'evolution' ||
      (parsed.event.kind !== 'connected' &&
        !(await loadWhatsappPairing(userId, { server })).session)
    ) {
      return NextResponse.json({ ok: true, ignored: 'not_evolution' }, { status: 200 });
    }
    if (parsed.event.kind === 'connected') {
      const workJid =
        parsed.event.jid ??
        (parsed.phoneNumber ? e164ToJid(parsed.phoneNumber) : null) ??
        `${parsed.instance}@s.whatsapp.net`;
      if (!(await markWaConnected(userId, workJid, 'evolution'))) {
        return NextResponse.json({ ok: true, ignored: 'disconnected' }, { status: 200 });
      }
      await waPublisher.publishCommand(userId, { kind: 'connect' }).catch(() => {});
    } else {
      await markWaDisconnected(userId, parsed.event.reason ?? 'disconnected');
    }
    // Last: the page that hears it reads what was stored.
    await waPublisher.publishEvent(userId, parsed.event);
    return NextResponse.json({ ok: true, event: parsed.event.kind }, { status: 200 });
  }

  const delivered = await deliverInbound(userId, parsed.message);
  if (!delivered) {
    return NextResponse.json({ ok: false, error: 'delivery_failed' }, { status: 502 });
  }
  return NextResponse.json({ ok: true, event: 'inbound' }, { status: 200 });
}
