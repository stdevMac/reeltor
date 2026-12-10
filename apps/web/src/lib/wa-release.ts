import { eq } from 'drizzle-orm';
import {
  clearKapsoWebhookSecret,
  db,
  markWaDisconnected,
  whatsappSessions,
  type WhatsappSession,
} from '@reeltor/db';

export interface WaSeatReleaseDeps {
  revokeKapsoWebhooks?: (
    userId: string,
    session: WhatsappSession,
  ) => Promise<void>;
  publishDisconnect?: (userId: string) => Promise<void>;
  loadSession?: (userId: string) => Promise<WhatsappSession | null>;
}

async function defaultLoadSession(
  userId: string,
): Promise<WhatsappSession | null> {
  const [session] = await db
    .select()
    .from(whatsappSessions)
    .where(eq(whatsappSessions.userId, userId))
    .limit(1);
  return session ?? null;
}

async function defaultRevokeWebhooks(
  _userId: string,
  _session: WhatsappSession,
): Promise<void> {
  // No external paid BSP webhook to revoke.
}

async function defaultPublishDisconnect(userId: string): Promise<void> {
  const { waPublisher } = await import('@/lib/wa-control');
  await waPublisher.publishCommand(userId, { kind: 'disconnect' });
}

async function performRelease(
  userId: string,
  reason: string,
  session: WhatsappSession | null,
  deps: WaSeatReleaseDeps,
): Promise<void> {
  if (session) {
    try {
      await (deps.revokeKapsoWebhooks ?? defaultRevokeWebhooks)(
        userId,
        session,
      );
    } catch (err) {
      console.error('[wa-release] webhook revoke failed', {
        userId,
        reason,
        err,
      });
    }
  }

  await clearKapsoWebhookSecret(userId);
  await markWaDisconnected(userId, reason);

  try {
    await (deps.publishDisconnect ?? defaultPublishDisconnect)(userId);
  } catch (err) {
    console.error('[wa-release] WA disconnect publish failed', {
      userId,
      reason,
      err,
    });
  }
}

/**
 * Release a WhatsApp session when the user actually holds one.
 */
export async function releaseHeldWhatsappSeat(
  userId: string,
  reason: string,
  deps: WaSeatReleaseDeps = {},
): Promise<boolean> {
  const session = await (deps.loadSession ?? defaultLoadSession)(userId);
  if (!session) return false;
  await performRelease(userId, reason, session, deps);
  return true;
}
