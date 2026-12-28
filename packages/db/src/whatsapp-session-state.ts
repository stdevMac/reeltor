/**
 * Helpers for persisting WhatsApp connection state to `whatsapp_sessions`.
 *
 * The bridge in apps/wa-runner calls these on every connection update so
 * the connect page (`/app/whatsapp`) can show "Last connected at X" or
 * "Disconnected because Y" without needing live Redis state.
 *
 * This module uses the Kapso coexistence model: session rows carry Kapso/Meta
 * number identifiers (kapsoCustomerId, phoneNumberId, displayPhoneNumber) and
 * an AES-256-GCM encrypted webhook signing secret. There is no auth_state
 * JSONB column — Baileys auth state has been fully removed.
 */
import { eq, inArray, sql } from 'drizzle-orm';
import { db } from './client';
import { agentProfile, whatsappSessions } from './schema';
import { getSettings } from './settings-store';
import {
  whatsappPairing,
  whatsappServerOf,
  type WhatsappPairing,
  type WhatsappServer,
} from './whatsapp-pairing';

/** The WhatsApp settings as saved right now. */
export async function loadWhatsappServer(): Promise<WhatsappServer> {
  return whatsappServerOf(
    await getSettings([
      'WA_TRANSPORT',
      'WA_META_ACCESS_TOKEN',
      'WA_META_PHONE_NUMBER_ID',
      'WA_META_DISPLAY_PHONE_NUMBER',
      'EVOLUTION_API_URL',
      'EVOLUTION_API_KEY',
    ]),
  );
}

interface PairingSource {
  /** The settings the caller runs on; the saved ones when left out. */
  server?: WhatsappServer;
  executor?: Pick<typeof db, 'select'>;
}

/** What the WhatsApp of each of these agents can do. */
export async function loadWhatsappPairings(
  userIds: string[],
  { server, executor = db }: PairingSource = {},
): Promise<Map<string, WhatsappPairing>> {
  const pairings = new Map<string, WhatsappPairing>();
  if (userIds.length === 0) return pairings;
  const settings = server ?? (await loadWhatsappServer());
  const rows = await executor
    .select()
    .from(whatsappSessions)
    .where(inArray(whatsappSessions.userId, userIds));
  const profiles = await executor
    .select({
      userId: agentProfile.userId,
      personalNumber: agentProfile.personalWhatsappE164,
    })
    .from(agentProfile)
    .where(inArray(agentProfile.userId, userIds));
  const [holder] =
    settings.waTransport === 'meta-cloud' && settings.metaPhoneNumberId
      ? await executor
          .select({ userId: whatsappSessions.userId })
          .from(whatsappSessions)
          .where(eq(whatsappSessions.phoneNumberId, settings.metaPhoneNumberId))
          .limit(1)
      : [];
  for (const userId of userIds) {
    const profile = profiles.find((p) => p.userId === userId);
    // The number in the settings is one number: not for somebody without a
    // profile, nor once a teammate connected it as theirs.
    const configured =
      profile && (!holder || holder.userId === userId)
        ? settings
        : { ...settings, metaPhoneNumberId: null, metaDisplayPhoneNumber: null };
    pairings.set(
      userId,
      whatsappPairing(
        configured,
        rows.find((row) => row.userId === userId),
        profile?.personalNumber,
      ),
    );
  }
  return pairings;
}

export async function loadWhatsappPairing(
  userId: string,
  source?: PairingSource,
): Promise<WhatsappPairing> {
  return (await loadWhatsappPairings([userId], source)).get(userId)!;
}

/**
 * A phone is linked. False when the agent disconnected meanwhile: news that was
 * still on its way must not switch their WhatsApp on again; pressing Connect
 * clears that first.
 */
export async function markWaConnected(
  userId: string,
  workJid: string,
  transport: 'evolution' | 'meta-cloud',
): Promise<boolean> {
  const linked = {
    workJid,
    connectionType: transport,
    lastConnectedAt: new Date(),
    lastDisconnectReason: null,
    // Evolution knows the phone only by its JID; a number here is of Meta.
    ...(transport === 'evolution' ? { displayPhoneNumber: null } : {}),
  };
  const changed = await db
    .insert(whatsappSessions)
    .values({ userId, ...linked })
    .onConflictDoUpdate({
      target: whatsappSessions.userId,
      set: { ...linked, updatedAt: sql`now()` },
      setWhere: sql`${whatsappSessions.lastDisconnectReason} IS DISTINCT FROM 'manual_disconnect'`,
    })
    .returning({ userId: whatsappSessions.userId });
  return changed.length > 0;
}

export async function markWaDisconnected(
  userId: string,
  reason: string | null,
): Promise<void> {
  await db
    .insert(whatsappSessions)
    .values({
      userId,
      lastDisconnectReason: reason ?? 'disconnected',
    })
    .onConflictDoUpdate({
      target: whatsappSessions.userId,
      set: {
        lastDisconnectReason: reason ?? 'disconnected',
        updatedAt: sql`now()`,
      },
      // What the provider reports afterwards does not undo the agent's choice.
      setWhere: sql`${whatsappSessions.lastDisconnectReason} IS DISTINCT FROM 'manual_disconnect'`,
    });
}

/**
 * Persist a completed Kapso coexistence connection. Stores the Kapso/Meta
 * number identifiers + the (already-encrypted) webhook secret, derives the
 * buyer-facing workJid from the display number, and marks the session
 * connected. Called from the /api/whatsapp/kapso/return route.
 */
export async function saveKapsoConnection(args: {
  userId: string;
  kapsoCustomerId: string;
  phoneNumberId: string;
  displayPhoneNumber: string;
  webhookSecretEncrypted: string | null;
  workJid: string;
}): Promise<void> {
  await db
    .insert(whatsappSessions)
    .values({
      userId: args.userId,
      kapsoCustomerId: args.kapsoCustomerId,
      phoneNumberId: args.phoneNumberId,
      displayPhoneNumber: args.displayPhoneNumber,
      webhookSecretEncrypted: args.webhookSecretEncrypted,
      workJid: args.workJid,
      lastConnectedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: whatsappSessions.userId,
      set: {
        kapsoCustomerId: args.kapsoCustomerId,
        phoneNumberId: args.phoneNumberId,
        displayPhoneNumber: args.displayPhoneNumber,
        webhookSecretEncrypted: args.webhookSecretEncrypted,
        workJid: args.workJid,
        lastConnectedAt: new Date(),
        lastDisconnectReason: null,
        updatedAt: sql`now()`,
      },
    });
}

/**
 * NULL the stored Kapso webhook signing secret on disconnect.
 *
 * This is the hard stop on inbound: the webhook route (/api/whatsapp/kapso/
 * webhook/[userId]) 401s when the secret is null, so a "disconnected" number
 * can no longer be auto-answered even if a stale Kapso webhook is still
 * registered. Webhook de-registration on the Kapso side is best-effort cleanup;
 * clearing this secret is the guarantee. No-op when no session row exists.
 */
export async function clearKapsoWebhookSecret(userId: string): Promise<void> {
  await db
    .update(whatsappSessions)
    .set({ webhookSecretEncrypted: null, updatedAt: sql`now()` })
    .where(eq(whatsappSessions.userId, userId));
}
