/**
 * Resolve the operational buyer JID for an inbound Kapso message.
 *
 * Kapso matching order: BSUID first, phone second. When we already stored a
 * phone-keyed conversation with this BSUID, return that phone JID so outbound
 * keeps using `to` and the rest of the engine stays on one thread.
 */

import { and, eq, sql } from 'drizzle-orm';
import {
  actorRecordPredicate,
  conversations,
  db,
  resolveWorkspaceScope,
} from '@reeltor/db';

export function isBsuidBuyerJid(buyerJid: string): boolean {
  return buyerJid.endsWith('@bsuid.kapso');
}

export function isPhoneBuyerJid(buyerJid: string): boolean {
  return buyerJid.endsWith('@s.whatsapp.net');
}

export async function resolveCanonicalBuyerJid(
  userId: string,
  provisionalJid: string,
  businessScopedUserId: string | null | undefined,
): Promise<string> {
  const bsuid = businessScopedUserId?.trim();
  if (!bsuid) return provisionalJid;

  const scope = await resolveWorkspaceScope(userId);
  const [row] = await db
    .select({ buyerJid: conversations.buyerJid })
    .from(conversations)
    .where(
      and(
        actorRecordPredicate(scope, conversations),
        eq(conversations.buyerBsuid, bsuid),
      ),
    )
    .limit(1);

  if (!row) return provisionalJid;

  // Inbound carries a phone and the stored row is still BSUID-only → prefer
  // the phone JID (ensureConversation will re-key the row).
  if (isPhoneBuyerJid(provisionalJid) && isBsuidBuyerJid(row.buyerJid)) {
    return provisionalJid;
  }

  // Inbound is BSUID-only and we already have a phone-keyed thread → use phone.
  if (isBsuidBuyerJid(provisionalJid) && isPhoneBuyerJid(row.buyerJid)) {
    return row.buyerJid;
  }

  return row.buyerJid;
}

/** Stamp / refresh BSUID columns on a conversation row (best-effort). */
export async function stampConversationBuyerIdentity(
  conversationId: string,
  identity: {
    businessScopedUserId?: string | null;
    parentBusinessScopedUserId?: string | null;
    username?: string | null;
  },
): Promise<void> {
  const bsuid = identity.businessScopedUserId?.trim();
  if (!bsuid && !identity.username) return;

  await db
    .update(conversations)
    .set({
      ...(bsuid
        ? {
            buyerBsuid: bsuid,
            buyerParentBsuid: identity.parentBusinessScopedUserId ?? null,
          }
        : {}),
      ...(identity.username
        ? { buyerWaUsername: identity.username }
        : {}),
    })
    .where(
      and(
        eq(conversations.id, conversationId),
        // Only fill empty BSUID; never clobber a different BSUID onto the row
        // via a partial race (identity_changed owns rotations).
        bsuid
          ? sql`(${conversations.buyerBsuid} IS NULL OR ${conversations.buyerBsuid} = ${bsuid})`
          : sql`true`,
      ),
    );
}
