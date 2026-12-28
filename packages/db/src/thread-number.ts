import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from './client';
import { messages, orgMembers } from './schema';
import { loadWhatsappPairing } from './whatsapp-session-state';

/**
 * Whose WhatsApp number a thread runs on. In a team the buyer keeps writing to
 * the number they know after the thread went to a teammate, and only that number
 * may answer them, so it is the one that last received something from them.
 * Without one, or when it is gone, it is the number of the thread's agent.
 */
export async function threadNumberAgent(
  executor: Pick<typeof db, 'select'>,
  thread: { id: string; userId: string; orgId: string | null },
): Promise<string> {
  if (thread.orgId === null) return thread.userId;
  const [last] = await executor
    .select({ userId: sql<string>`${messages.aiMeta}->>'receivedBy'` })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, thread.id),
        eq(messages.direction, 'in'),
        sql`${messages.aiMeta}->>'receivedBy' IS NOT NULL`,
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  if (!last || last.userId === thread.userId) return thread.userId;
  const [member] = await executor
    .select({ userId: orgMembers.userId })
    .from(orgMembers)
    .where(
      and(
        eq(orgMembers.userId, last.userId),
        eq(orgMembers.orgId, thread.orgId),
        eq(orgMembers.status, 'active'),
      ),
    )
    .limit(1);
  if (!member) return thread.userId;
  const { usable } = await loadWhatsappPairing(member.userId, { executor });
  return usable ? member.userId : thread.userId;
}
