import { eq, or, sql } from 'drizzle-orm';
import { conversations, listings, messages } from '@reeltor/db';

// Lifted out of threads.ts so BOTH the inbox list and the sidebar unread badge
// apply the identical visibility rules. A badge that counts a row the list
// refuses to render is a badge the agent can never clear.

// Inbox visibility: a conversation shows when it's a normal (promoted) thread,
// OR it's an anonymous web thread that has received an AI reply.
export function inboxVisibilityCondition() {
  return or(
    eq(conversations.pendingContact, false),
    sql`(${conversations.channel} = 'web' AND EXISTS (
      SELECT 1 FROM ${messages} m
      WHERE m.conversation_id = ${conversations.id}
        AND m.direction = 'out'
        AND m.ai_meta IS NOT NULL
        AND coalesce(m.ai_meta->>'source', '') NOT IN ('system', 'agent', 'agent_reply')
    ))`,
  );
}

// A listing-backed conversation is eligible only when the listing belongs to
// the same tenant. Within that owned set, hide normal sample conversations but
// keep the intentional synthetic demo visible with its property context.
// Detached conversations remain visible, preserving normal WhatsApp threads
// and the demo repair path when an account has no sample listing yet.
export function notOnSampleListingCondition() {
  return sql`(
    ${conversations.listingId} IS NULL
    OR EXISTS (
      SELECT 1 FROM ${listings} l
      WHERE l.id = ${conversations.listingId}
        AND l.user_id = ${conversations.userId}
        AND l.org_id IS NOT DISTINCT FROM ${conversations.orgId}
        AND (${conversations.isDemo} = true OR l.is_sample = false)
    )
  )`;
}
