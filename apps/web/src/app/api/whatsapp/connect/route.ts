import { NextResponse } from 'next/server';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  agentProfile,
  db,
  getSettings,
  loadWhatsappPairing,
  whatsappSessions,
} from '@reeltor/db';
import { e164ToJid, resolveMessagingConfig } from '@reeltor/messaging';
import { withAuth } from '@/lib/api';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { waPublisher } from '@/lib/wa-control';

export const runtime = 'nodejs';

const RL_LIMIT = 5;
const RL_WINDOW_S = 60;

const connectBodySchema = z
  .object({
    phoneNumberId: z.string().min(1).max(120).optional(),
    displayPhoneNumber: z.string().min(4).max(32).optional(),
  })
  .optional();

/**
 * POST /api/whatsapp/connect
 *
 * Connects the agent's WhatsApp session using the configured free transport:
 *   - `meta-cloud`: saves `phoneNumberId` + `displayPhoneNumber` and notifies the worker
 *   - `evolution`: registers the agent's Evolution instance and triggers QR emission
 *   - `disabled`: returns 400 `whatsapp_disabled` (Web Chat & Telegram work without WhatsApp)
 */
export const POST = withAuth(async (user, request) => {
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }

  const rl = await checkRateLimit(`wa-connect:${user.id}`, RL_LIMIT, RL_WINDOW_S);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAfter: rl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  const [profile] = await db
    .select({ id: agentProfile.id })
    .from(agentProfile)
    .where(eq(agentProfile.userId, user.id));
  if (!profile) {
    return NextResponse.json({ error: 'agent_profile_missing' }, { status: 400 });
  }

  const liveSettings = await getSettings([
    'WA_TRANSPORT',
    'TELEGRAM_BOT_TOKEN',
    'WA_META_ACCESS_TOKEN',
    'WA_META_PHONE_NUMBER_ID',
    'WA_META_DISPLAY_PHONE_NUMBER',
    'WA_META_APP_SECRET',
    'WA_META_VERIFY_TOKEN',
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
  if (config.waTransport === 'disabled') {
    return NextResponse.json(
      { error: 'whatsapp_disabled', transport: 'disabled' },
      { status: 400 },
    );
  }

  const rawBody = await request.json().catch(() => undefined);
  const parsed = connectBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  if (config.waTransport === 'meta-cloud') {
    const phoneNumberId =
      parsed.data?.phoneNumberId ?? config.metaPhoneNumberId;
    const displayPhoneNumber =
      parsed.data?.displayPhoneNumber ?? config.metaDisplayPhoneNumber;
    if (!config.metaAccessToken || !phoneNumberId || !displayPhoneNumber) {
      return NextResponse.json({ error: 'config' }, { status: 400 });
    }
    const workJid = e164ToJid(displayPhoneNumber);
    if (!workJid) {
      return NextResponse.json({ error: 'invalid_phone_number' }, { status: 400 });
    }
    // phone_number_id is unique: one Meta number belongs to one agent, and a
    // teammate connecting the same configured number must get an answer, not a 500.
    const [holder] = await db
      .select({ userId: whatsappSessions.userId })
      .from(whatsappSessions)
      .where(eq(whatsappSessions.phoneNumberId, phoneNumberId))
      .limit(1);
    if (holder && holder.userId !== user.id) {
      return NextResponse.json({ error: 'number_in_use' }, { status: 409 });
    }
    await db
      .insert(whatsappSessions)
      .values({
        userId: user.id,
        phoneNumberId,
        displayPhoneNumber,
        workJid,
        connectionType: 'meta-cloud',
        lastConnectedAt: new Date(),
        lastDisconnectReason: null,
      })
      .onConflictDoUpdate({
        target: whatsappSessions.userId,
        set: {
          phoneNumberId,
          displayPhoneNumber,
          workJid,
          connectionType: 'meta-cloud',
          lastConnectedAt: new Date(),
          lastDisconnectReason: null,
          updatedAt: sql`now()`,
        },
      });

    await waPublisher.publishCommand(user.id, { kind: 'connect' });
    return NextResponse.json(
      { ok: true, mode: 'meta-cloud', workJid, displayPhoneNumber },
      { status: 200 },
    );
  }

  if (config.waTransport === 'evolution') {
    if (!config.evolutionApiUrl || !config.evolutionApiKey) {
      return NextResponse.json({ error: 'config' }, { status: 400 });
    }
    const instanceName = `${config.evolutionInstancePrefix}_${user.id.slice(0, 8)}`;
    // A linked phone stays as it is. Otherwise none is until Evolution says so,
    // and what a Meta number left behind is not about this phone.
    const { session, ownJid, usable } = await loadWhatsappPairing(user.id, {
      server: config,
    });
    await db
      .insert(whatsappSessions)
      .values({
        userId: user.id,
        phoneNumberId: instanceName,
        connectionType: 'evolution',
      })
      .onConflictDoUpdate({
        target: whatsappSessions.userId,
        set: {
          phoneNumberId: instanceName,
          connectionType: 'evolution',
          workJid: ownJid,
          displayPhoneNumber: null,
          lastConnectedAt: usable ? session!.lastConnectedAt : null,
          lastDisconnectReason: null,
          updatedAt: sql`now()`,
        },
      });

    await waPublisher.publishCommand(user.id, { kind: 'connect' });
    return NextResponse.json(
      { ok: true, mode: 'evolution', instanceName },
      { status: 200 },
    );
  }

  // fake dev transport
  await db
    .update(whatsappSessions)
    .set({ lastDisconnectReason: null })
    .where(eq(whatsappSessions.userId, user.id));
  await waPublisher.publishCommand(user.id, { kind: 'connect' });
  return NextResponse.json({ ok: true, mode: config.waTransport }, { status: 200 });
});
