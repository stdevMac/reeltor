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
import { eq, sql } from 'drizzle-orm';
import { db } from './client';
import { whatsappSessions } from './schema';

export async function markWaConnected(
  userId: string,
  workJid: string,
): Promise<void> {
  await db
    .insert(whatsappSessions)
    .values({ userId, workJid, lastConnectedAt: new Date() })
    .onConflictDoUpdate({
      target: whatsappSessions.userId,
      set: {
        workJid,
        lastConnectedAt: new Date(),
        lastDisconnectReason: null,
        updatedAt: sql`now()`,
      },
    });
}

export async function markWaDisconnected(
  userId: string,
  reason: string | null,
): Promise<void> {
  await db
    .insert(whatsappSessions)
    .values({
      userId,
      lastDisconnectReason: reason,
    })
    .onConflictDoUpdate({
      target: whatsappSessions.userId,
      set: {
        lastDisconnectReason: reason,
        updatedAt: sql`now()`,
      },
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
