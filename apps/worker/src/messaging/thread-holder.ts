import { and, desc, eq, inArray, isNull, like, or, sql } from 'drizzle-orm';
import {
  AssignedRecordCollisionError,
  actorRecordPredicate,
  conversations,
  db,
  followMergedLead,
  inThreadWorkspace,
  leads,
  listings,
  messages,
  orgMembers,
  resolveWorkspaceScope,
  runInThreadWorkspace,
  type ThreadWorkspace,
  type WorkspaceScope,
  type WorkspaceScopeExecutor,
  WorkspaceScopeUnavailableError,
  workspaceOrgId,
} from '@reeltor/db';
import {
  extractListingSlugFromText,
  extractWebSessionRefFromText,
} from './listing-anchor';

export interface BuyerAddress {
  /** The very thread, when it is known. */
  conversationId?: string;
  buyerJid: string;
  businessScopedUserId?: string | null;
  text?: string;
}

export interface LocatedThread extends ThreadWorkspace {
  holder: string;
  /** The address the thread is stored under; null while there is only a lead. */
  buyerJid: string | null;
}

/**
 * Where a buyer who writes to this agent already is: in the workspace the agent
 * has open, else in another one of theirs. The agent may have Personal open
 * while buyers write to their number about the team. A new buyer belongs where
 * the listing is whose button they tapped; null when they name none.
 */
export async function locateThread(
  userId: string,
  buyer: BuyerAddress,
): Promise<LocatedThread | null> {
  const teams = (
    await db
      .select({ orgId: orgMembers.orgId })
      .from(orgMembers)
      .where(
        and(
          eq(orgMembers.userId, userId),
          eq(orgMembers.status, 'active'),
        ),
      )
  ).map((row) => row.orgId);
  const open = await openWorkspace(userId);
  const isOpen = (row: { userId: string; orgId: string | null }) =>
    open !== undefined &&
    row.orgId === open &&
    (open !== null || row.userId === userId);
  const inReach = (table: typeof conversations | typeof leads | typeof listings) =>
    teams.length > 0
      ? or(eq(table.userId, userId), inArray(table.orgId, teams))
      : eq(table.userId, userId);

  const bsuid = buyer.businessScopedUserId?.trim();
  const threads = await db
    .select({
      id: conversations.id,
      userId: conversations.userId,
      orgId: conversations.orgId,
      buyerJid: conversations.buyerJid,
      buyerBsuid: conversations.buyerBsuid,
    })
    .from(conversations)
    .where(
      and(
        inReach(conversations),
        bsuid
          ? or(
              eq(conversations.buyerBsuid, bsuid),
              eq(conversations.buyerJid, buyer.buyerJid),
            )
          : eq(conversations.buyerJid, buyer.buyerJid),
      ),
    )
    .orderBy(desc(conversations.lastMessageAt));
  // The recorder looks in the same order.
  if (bsuid) threads.sort((a, b) => +(b.buyerBsuid === bsuid) - +(a.buyerBsuid === bsuid));
  const own = threads.filter((row) => row.userId === userId);
  const thread =
    threads.find(isOpen) ??
    own[0] ??
    (await reachedThrough(userId, threads));
  if (thread) {
    return {
      holder: thread.userId,
      conversationId: thread.id,
      orgId: thread.orgId,
      buyerJid: thread.buyerJid,
    };
  }

  const people = await db
    .select()
    .from(leads)
    .where(and(inReach(leads), eq(leads.buyerJid, buyer.buyerJid)));
  const person =
    people.find(isOpen) ??
    people.find((row) => row.userId === userId && row.conversationId);
  if (person) {
    const lead = await followMergedLead(db, person);
    return {
      holder: lead.userId,
      conversationId: lead.conversationId,
      orgId: lead.orgId,
      buyerJid: null,
    };
  }

  const sessionRef = extractWebSessionRefFromText(buyer.text ?? '');
  const sessions = sessionRef
    ? await db
        .select({
          id: conversations.id,
          userId: conversations.userId,
          orgId: conversations.orgId,
        })
        .from(conversations)
        .where(
          and(
            inReach(conversations),
            like(conversations.buyerJid, `web:${sessionRef}%`),
          ),
        )
    : [];
  const web = sessions.find(isOpen) ?? sessions[0];
  if (web) {
    return { holder: web.userId, conversationId: web.id, orgId: web.orgId, buyerJid: null };
  }

  const slug = extractListingSlugFromText(buyer.text ?? '');
  if (!slug) return null;
  const tapped = await db
    .select({ userId: listings.userId, orgId: listings.orgId })
    .from(listings)
    .where(
      and(
        inReach(listings),
        eq(listings.slug, slug),
        eq(listings.status, 'active'),
        // Of a team they left it is not theirs to answer for any more.
        teams.length > 0
          ? or(isNull(listings.orgId), inArray(listings.orgId, teams))
          : isNull(listings.orgId),
      ),
    );
  const listing =
    tapped.find(isOpen) ??
    tapped.find((row) => row.userId === userId) ??
    // The same slug in two teams of theirs says nothing.
    (tapped.length === 1 ? tapped[0] : undefined);
  return listing
    ? { holder: userId, conversationId: null, orgId: listing.orgId, buyerJid: null }
    : null;
}

/** The org the user has open, null for Personal, undefined if it is gone. */
async function openWorkspace(userId: string): Promise<string | null | undefined> {
  try {
    return workspaceOrgId(await resolveWorkspaceScope(userId));
  } catch (err) {
    if (err instanceof WorkspaceScopeUnavailableError) return undefined;
    throw err;
  }
}

/** A teammate's thread in which the buyer writes to this agent's number. */
async function reachedThrough<T extends { id: string }>(
  userId: string,
  threads: T[],
): Promise<T | undefined> {
  if (threads.length === 0) return undefined;
  const [row] = await db
    .select({ id: messages.conversationId })
    .from(messages)
    .where(
      and(
        inArray(
          messages.conversationId,
          threads.map((t) => t.id),
        ),
        sql`${messages.aiMeta}->>'receivedBy' = ${userId}`,
      ),
    )
    .limit(1);
  return threads.find((t) => t.id === row?.id);
}

/** Do `work` in the workspace the buyer's thread lives in. */
export async function inThreadOf<T>(
  userId: string,
  buyer: BuyerAddress,
  work: () => Promise<T>,
): Promise<T> {
  if (inThreadWorkspace()) return work();
  if (buyer.conversationId) {
    const [known] = await db
      .select({ conversationId: conversations.id, orgId: conversations.orgId })
      .from(conversations)
      .where(eq(conversations.id, buyer.conversationId))
      .limit(1);
    // Never the buyer's other thread instead.
    if (!known) throw new Error('the thread is gone');
    return runInThreadWorkspace(known, work);
  }
  const thread = await locateThread(userId, buyer);
  return thread ? runInThreadWorkspace(thread, work) : work();
}

/**
 * The agent's thread with this buyer; null when there is none yet. Throws when a
 * teammate has it, so whatever was about to be read or written for the agent
 * stops there. Within a transaction the row is locked, so the answer stays true
 * until it ends.
 */
export async function ownThreadId(
  userId: string,
  buyerJid: string,
  executor: WorkspaceScopeExecutor = db,
): Promise<{ scope: WorkspaceScope; conversationId: string | null }> {
  const scope = await resolveWorkspaceScope(userId, executor);
  const found = executor
    .select({ id: conversations.id, userId: conversations.userId })
    .from(conversations)
    .where(
      and(
        scope.kind === 'organization'
          ? eq(conversations.orgId, scope.orgId)
          : actorRecordPredicate(scope, conversations),
        eq(conversations.buyerJid, buyerJid),
      ),
    )
    .limit(1);
  const [thread] = await (executor === db ? found : found.for('update'));
  if (thread && thread.userId !== userId) {
    throw new AssignedRecordCollisionError('conversation', buyerJid);
  }
  return { scope, conversationId: thread?.id ?? null };
}
