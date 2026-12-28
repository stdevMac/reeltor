import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { db } from './client';
import { followMergedLead } from './lead-merge';
import { conversations, leads, type Lead } from './schema';

/**
 * True when this buyer said STOP on any address or thread of theirs: the one
 * given, those of the lead behind it, and those of every lead merged into it.
 * STOP comes from the person, so in a team a teammate's thread counts too.
 */
export async function buyerOptedOut(
  executor: Pick<typeof db, 'select'>,
  buyer: {
    userId: string;
    orgId: string | null;
    buyerJid: string;
    conversationId: string | null;
  },
): Promise<boolean> {
  const leadScope =
    buyer.orgId === null
      ? and(eq(leads.userId, buyer.userId), isNull(leads.orgId))
      : eq(leads.orgId, buyer.orgId);
  const found = await executor
    .select()
    .from(leads)
    .where(
      and(
        leadScope,
        or(
          eq(leads.buyerJid, buyer.buyerJid),
          buyer.conversationId
            ? eq(leads.conversationId, buyer.conversationId)
            : undefined,
        ),
      ),
    );

  const person = new Map<string, Lead>();
  for (const row of found) {
    const lead = await followMergedLead(executor, row);
    person.set(lead.id, lead);
  }
  let level = [...person.keys()];
  while (level.length > 0) {
    const merged = await executor
      .select()
      .from(leads)
      .where(inArray(leads.mergedIntoLeadId, level));
    level = merged.filter((l) => !person.has(l.id)).map((l) => l.id);
    for (const lead of merged) person.set(lead.id, lead);
  }

  const rows = [...person.values()];
  const defined = (values: (string | null)[]) =>
    values.filter((v): v is string => v !== null);
  // Joining two threads marks the address of the lead that went away.
  const jids = [
    buyer.buyerJid,
    ...rows.map((l) => l.buyerJid.replace(/#merged:.*$/, '')),
  ];
  const threads = defined([
    buyer.conversationId,
    ...rows.map((l) => l.conversationId),
  ]);
  const bsuids = defined(rows.map((l) => l.buyerBsuid));
  const [stopped] = await executor
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        buyer.orgId === null
          ? and(
              eq(conversations.userId, buyer.userId),
              isNull(conversations.orgId),
            )
          : eq(conversations.orgId, buyer.orgId),
        eq(conversations.mode, 'opted_out'),
        or(
          inArray(conversations.buyerJid, jids),
          threads.length > 0 ? inArray(conversations.id, threads) : undefined,
          bsuids.length > 0
            ? inArray(conversations.buyerBsuid, bsuids)
            : undefined,
        ),
      ),
    )
    .limit(1);
  return stopped !== undefined;
}
