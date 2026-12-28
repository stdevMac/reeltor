import { randomUUID } from 'node:crypto';
import { isTelegramPeerJid, isWhatsappPeerJid } from '@reeltor/messaging';
import { listingLabel } from '@/lib/listing-label';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { needsAgentSql, waitsForAgentSql, settleOpenQuestions,
  actorRecordPredicate,
  visibleConversationsPredicate,
  clientVisibilityPredicate,
  conversations,
  db,
  insertOutbox,
  listings,
  lockBuyers,
  lockWorkspaceTransition,
  messages,
  organizations,
  resolveWorkspaceScope,
  viewings,
  workspaceOrgId,
  type Conversation,
  type JobOutboxTransaction,
  type Listing,
  type Message,
  type Viewing,
} from '@reeltor/db';
import { aiReplySql, visibleMessageSql } from '@reeltor/db/message-kind';
import {
  containsFolded,
  foldSearchText,
  phoneSearchDigits,
} from './search-fold';
import { demoThreadContent } from './demo-thread-content';
import { replyChannel, type InboxChannel } from './inbox-channel';
import { unreadPredicate } from './inbox-read-state';
import {
  inboxVisibilityCondition,
  notOnSampleListingCondition,
} from './inbox-visibility';

/** Default rows per inbox page. Chosen so a first screen plus a scroll is one
 *  query; the old behaviour was every row the account has ever had. */
export const INBOX_PAGE_SIZE = 30;
/** Hard ceiling on an explicit `limit`, so no caller can re-create the
 *  unbounded scan by asking for it. */
export const INBOX_MAX_PAGE_SIZE = 100;
/** Hard ceiling on `offset`. A crafted `?page=999999` would otherwise make
 *  Postgres walk (and discard) millions of rows to return nothing. */
export const INBOX_MAX_OFFSET = 5_000;

/** @deprecated Prefer INBOX_PAGE_SIZE / listConversationsPageForAgent. */
export const THREAD_LIST_HARD_LIMIT = INBOX_MAX_PAGE_SIZE;

export function clampInboxPageSize(n: number | undefined): number {
  if (n === undefined || !Number.isFinite(n)) return INBOX_PAGE_SIZE;
  const i = Math.floor(n);
  if (i < 1) return 1;
  return Math.min(i, INBOX_MAX_PAGE_SIZE);
}

export function clampInboxOffset(n: number | undefined): number {
  if (n === undefined || !Number.isFinite(n)) return 0;
  const i = Math.floor(n);
  if (i < 0) return 0;
  return Math.min(i, INBOX_MAX_OFFSET);
}

// A viewing booked on the listing page creates a phone-keyed thread, so replies
// go out on WhatsApp, but the buyer has never written there. Plain names, not
// column refs: drizzle drops their table prefix in a select without joins.
const onlyBookedOnWeb = sql<boolean>`(
  EXISTS (
    SELECT 1 FROM viewings v
    WHERE v.conversation_id = conversations.id AND v.source = 'public_page'
  )
  AND NOT EXISTS (
    SELECT 1 FROM messages m
    WHERE m.conversation_id = conversations.id AND m.direction = 'in'
  )
)`;

async function clientScopePredicate(userId: string) {
  const scope = await resolveWorkspaceScope(userId);
  if (scope.kind === 'personal') {
    return {
      scope,
      predicate: clientVisibilityPredicate(
        scope,
        { clientVisibility: 'org' },
        conversations,
      ),
    };
  }
  const [org] = await db
    .select({ clientVisibility: organizations.clientVisibility })
    .from(organizations)
    .where(eq(organizations.id, scope.orgId));
  const clientVisibility =
    org?.clientVisibility === 'assigned' ? 'assigned' : 'org';
  return {
    scope,
    predicate: clientVisibilityPredicate(
      scope,
      { clientVisibility },
      conversations,
    ),
  };
}

export type ConversationMode =
  | 'auto'
  | 'escalated'
  | 'awaiting_agent'
  | 'reply_pending_approval'
  | 'taken_over'
  | 'paused'
  | 'opted_out'
  | 'web_only';
export type ConversationModeFilter = ConversationMode | 'needs_agent';

export interface ConversationListItem extends Conversation {
  listingSlug: string | null;
  listingTitle: string | null;
  // VIS-1 / BENCH-6 — Front-style row needs a short preview + direction
  // for the last message. null when the conversation has no messages yet.
  lastMessagePreview: string | null;
  lastMessageDirection: string | null;
  /** With the direction and the id, tells who wrote it (messageAuthor). */
  lastMessageAiMeta: Record<string, unknown> | null;
  lastMessageWaId: string | null;
  /** 'image', 'audio', ... when it carries a file. */
  lastMessageMediaKind: string | null;
  aiCreditCount: number;
  /** INBOX-01: a buyer message arrived after THIS user last opened the thread. */
  unread: boolean;
  /** The mode, or 'awaiting_agent' while the buyer waits for a person. */
  shownMode: ConversationMode;
  /** Where the buyer came from, for the channel badge. */
  originChannel: InboxChannel;
}

export interface ListConversationsOptions {
  /** Filter to a single mode value. Defaults to all. */
  mode?: ConversationModeFilter;
  /** Free-text query against buyer_name, buyer_jid and message bodies. Empty/undefined disables the filter. */
  q?: string;
  /** Rows per page. Clamped to [1, INBOX_MAX_PAGE_SIZE]; default INBOX_PAGE_SIZE. */
  limit?: number;
  /** Rows to skip. Clamped to [0, INBOX_MAX_OFFSET]; default 0. */
  offset?: number;
}

/** The buyer waits for the agent, or a draft waits for their OK. */

export interface ConversationPage {
  items: ConversationListItem[];
  /** True when at least one row exists past this page (over-fetch of one). */
  hasMore: boolean;
}

export async function listConversationsPageForAgent(
  userId: string,
  opts: ListConversationsOptions = {},
): Promise<ConversationPage> {
  const pageSize = clampInboxPageSize(opts.limit);
  const offset = clampInboxOffset(opts.offset);
  const { predicate } = await clientScopePredicate(userId);
  const trimmedQ = opts.q?.trim();
  // Anonymous web-chat sessions stay invisible until the buyer shares their
  // contact (pendingContact flips to false); never surface them in the inbox.
  const conditions = [
    predicate,
    inboxVisibilityCondition(),
    notOnSampleListingCondition(),
  ];
  if (opts.mode) {
    if (opts.mode === 'needs_agent') {
      conditions.push(needsAgentSql());
    } else if (opts.mode === 'auto') {
      conditions.push(eq(conversations.mode, 'auto'), sql`NOT ${needsAgentSql()}`);
    } else {
      conditions.push(eq(conversations.mode, opts.mode));
    }
  }
  if (trimmedQ) {
    // Buyer name / JID (cheap) plus an EXISTS lookup on messages so the search
    // covers what the buyer actually said.
    const folded = foldSearchText(trimmedQ);
    const phoneDigits = phoneSearchDigits(trimmedQ);
    conditions.push(
      sql`(
        ${containsFolded(conversations.buyerName, folded)}
        OR ${containsFolded(conversations.buyerJid, phoneDigits ?? folded)}
        OR EXISTS (
          SELECT 1 FROM ${messages}
          WHERE ${messages.conversationId} = ${conversations.id}
            AND ${containsFolded(messages.bodyText, folded)}
        )
      )`,
    );
  }

  const rows = await db
    .select({
      conv: conversations,
      listing: listings,
      unread: unreadPredicate(userId),
      waiting: waitsForAgentSql(),
      bookedOnWeb: onlyBookedOnWeb,
    })
    .from(conversations)
    .leftJoin(
      listings,
      and(
        eq(listings.id, conversations.listingId),
        // In a team the listing can be a teammate's.
        sql`(${conversations.orgId} IS NOT NULL OR ${listings.userId} = ${conversations.userId})`,
        sql`${listings.orgId} IS NOT DISTINCT FROM ${conversations.orgId}`,
      ),
    )
    .where(and(...conditions))
    // Over-fetch exactly one row to answer hasMore without a COUNT(*).
    // The id tiebreak is load-bearing: several threads can share the same
    // lastMessageAt (a bulk import, a demo seed), and without a total order
    // Postgres may return them in a different sequence per page, silently
    // duplicating one row and dropping another across the pager.
    .orderBy(desc(conversations.lastMessageAt), desc(conversations.id))
    .limit(pageSize + 1)
    .offset(offset);

  const hasMore = rows.length > pageSize;
  const pageRows = hasMore ? rows.slice(0, pageSize) : rows;

  // Fetch the most recent message per conversation via DISTINCT ON, then
  // join client-side. Keeps the conversation list query simple while the
  // preview fetch stays a single SQL round-trip.
  const convIds = pageRows.map((r) => r.conv.id);
  type PreviewRow = {
    conversationId: string;
    bodyText: string | null;
    direction: string;
    waMessageId: string | null;
    media: Record<string, unknown> | null;
    aiMeta: Record<string, unknown> | null;
    createdAt: Date;
  };
  const previews: PreviewRow[] =
    convIds.length === 0
      ? []
      : await db
          .selectDistinctOn([messages.conversationId], {
            conversationId: messages.conversationId,
            bodyText: messages.bodyText,
            direction: messages.direction,
            waMessageId: messages.waMessageId,
            media: messages.media,
            aiMeta: messages.aiMeta,
            createdAt: messages.createdAt,
          })
          .from(messages)
          .where(and(inArray(messages.conversationId, convIds), visibleMessageSql()))
          .orderBy(messages.conversationId, desc(messages.createdAt));
  const byConv = new Map<string, PreviewRow>();
  for (const p of previews) byConv.set(p.conversationId, p);

  const creditRows =
    convIds.length === 0
      ? []
      : await db
          .select({
            conversationId: messages.conversationId,
            cnt: sql<number>`count(*)::int`,
          })
          .from(messages)
          .where(
            and(
              inArray(messages.conversationId, convIds),
              aiReplySql(),
            ),
          )
          .groupBy(messages.conversationId);
  const creditByConv = new Map<string, number>();
  for (const c of creditRows) creditByConv.set(c.conversationId, c.cnt);

  return {
    items: pageRows.map((r) => {
      const p = byConv.get(r.conv.id);
      return {
        ...r.conv,
        listingSlug: r.listing?.slug ?? null,
        listingTitle:
          r.listing ? listingLabel(r.listing) : null,
        lastMessagePreview: p?.bodyText ?? null,
        lastMessageDirection: p?.direction ?? null,
        lastMessageAiMeta: (p?.aiMeta as Record<string, unknown> | null) ?? null,
        lastMessageWaId: p?.waMessageId ?? null,
        lastMessageMediaKind:
          typeof p?.media?.kind === 'string' ? p.media.kind : null,
        aiCreditCount: creditByConv.get(r.conv.id) ?? 0,
        unread: r.unread === true,
        shownMode: r.waiting ? 'awaiting_agent' : r.conv.mode,
        originChannel: r.bookedOnWeb ? 'web' : replyChannel(r.conv),
      };
    }),
    hasMore,
  };
}

/**
 * Back-compatible array form. Now BOUNDED by default (INBOX_PAGE_SIZE) · the
 * previous behaviour selected, previewed and credit-counted every thread the
 * account has ever had, which is the live slowness on a busy inmobiliaria.
 * Callers that need the pager signal should use listConversationsPageForAgent.
 */
export async function listConversationsForAgent(
  userId: string,
  opts: ListConversationsOptions = {},
): Promise<ConversationListItem[]> {
  return (await listConversationsPageForAgent(userId, opts)).items;
}

/** Messages loaded on first open of a thread. A screenful plus scroll-back. */
export const TRANSCRIPT_PAGE_SIZE = 50;
/** Ceiling on the "load earlier" window. Past this, an agent wanting the whole
 *  history is better served by export, not by a single 5,000-row render. */
export const TRANSCRIPT_MAX_WINDOW = 500;

export function clampTranscriptLimit(n: number | undefined): number {
  if (n === undefined || !Number.isFinite(n)) return TRANSCRIPT_PAGE_SIZE;
  const i = Math.floor(n);
  if (i < 1) return 1;
  return Math.min(i, TRANSCRIPT_MAX_WINDOW);
}

export interface ConversationDetail {
  conversation: Conversation;
  /** Where the buyer came from, for the channel badge. */
  originChannel: InboxChannel;
  /** The mode, or 'awaiting_agent' while the buyer waits for a person. */
  shownMode: ConversationMode;
  listing: Listing | null;
  messages: Message[];
  viewings: Viewing[];
  /** True when the transcript window is not the whole thread. Drives the
   *  "load earlier messages" affordance. */
  hasEarlierMessages: boolean;
}

export async function getConversationWithMessages(
  userId: string,
  conversationId: string,
  limit?: number,
): Promise<ConversationDetail | null> {
  const { predicate } = await clientScopePredicate(userId);
  const [row] = await db
    .select({
      conv: conversations,
      bookedOnWeb: onlyBookedOnWeb,
      waiting: waitsForAgentSql(),
    })
    .from(conversations)
    .where(
      and(
        eq(conversations.id, conversationId),
        predicate,
        notOnSampleListingCondition(),
      ),
    );
  if (!row) return null;
  const { conv } = row;

  // Always bounded. Previously an absent `limit` meant "the entire transcript",
  // which is how a three-month negotiation turned into a 600-row render on
  // every open. Fetch the newest `window + 1` rows, use the extra row to answer
  // hasEarlierMessages, then reverse so the caller still receives them
  // oldest-first (MessageRow renders top to bottom chronologically).
  const windowSize = clampTranscriptLimit(limit);
  const msgsPromise = db
    .select()
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), visibleMessageSql()))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(windowSize + 1)
    .then((rows) => ({
      hasEarlier: rows.length > windowSize,
      items: rows.slice(0, windowSize).reverse(),
    }));

  const [listing, msgs, pendingViewings] = await Promise.all([
    conv.listingId
      ? db
          .select()
          .from(listings)
          .where(
            and(
              eq(listings.id, conv.listingId),
              // In a team, the lead may be with another agent than the listing.
              conv.orgId
                ? eq(listings.orgId, conv.orgId)
                : and(isNull(listings.orgId), eq(listings.userId, conv.userId)),
            ),
          )
          .then((rows) => rows[0] ?? null)
      : Promise.resolve(null),
    msgsPromise,
    db
      .select()
      .from(viewings)
      .where(
        and(
          eq(viewings.conversationId, conversationId),
          inArray(viewings.status, ['pending', 'confirmed']),
        ),
      )
      .orderBy(asc(viewings.startAt)),
  ]);

  return {
    conversation: conv,
    shownMode: row.waiting ? 'awaiting_agent' : conv.mode,
    originChannel: row.bookedOnWeb ? 'web' : replyChannel(conv),
    listing,
    messages: msgs.items,
    viewings: pendingViewings,
    hasEarlierMessages: msgs.hasEarlier,
  };
}

export async function setConversationMode(
  userId: string,
  conversationId: string,
  mode: ConversationMode,
): Promise<void> {
  await db.transaction((tx) => setModeIn(tx, userId, conversationId, mode));
}

async function setModeIn(
  tx: JobOutboxTransaction,
  userId: string,
  conversationId: string,
  mode: ConversationMode,
): Promise<void> {
  const scope = await resolveWorkspaceScope(userId, tx);
  // Opt-out is terminal + durable (CAN-SPAM): once a buyer has said STOP, no
  // mode change may resurrect the AI. Mirror the wa-runner state machine, whose
  // ONLY exit from opted_out is the audited agent take-over (an explicit human
  // override). Any other target (auto/paused/escalated/…) is refused as a
  // no-op so a crafted setModeAction request can't flip an opted_out thread
  // back to auto. The inbox UI never requests this transition, so legit callers
  // are unaffected. The guard is expressed in the UPDATE's WHERE clause so it
  // is enforced atomically at the DB and immune to a read-then-write race.
  const conditions = [
    eq(conversations.id, conversationId),
    actorRecordPredicate(scope, conversations),
  ];
  if (mode !== 'taken_over') {
    conditions.push(sql`${conversations.mode} <> 'opted_out'`);
  }
  const result = await tx
    .update(conversations)
    .set({ mode })
    .where(and(...conditions))
    .returning();
  if (mode === 'auto') await queueUnansweredReplies(tx, userId, result);
  for (const thread of result) {
    // Nobody answers a web question after the fact, so it stays with the agent.
    if (mode === 'auto' && !workerAnswers(thread.buyerJid)) continue;
    await settleOpenQuestions(tx, thread.id);
  }
  if (result.length === 0) {
    // No row updated. Distinguish a genuine ownership/not-found error (which
    // existing callers rely on throwing) from a deliberately refused opt-out
    // resurrection (a no-op — the thread stays terminal). We only swallow when
    // the row exists, is owned by this user, and is currently opted_out.
    const [existing] = await tx
      .select({ mode: conversations.mode })
      .from(conversations)
      .where(
        and(
          eq(conversations.id, conversationId),
          actorRecordPredicate(scope, conversations),
        ),
      );
    if (existing?.mode === 'opted_out' && mode !== 'taken_over') {
      return; // refused resurrection — intentional no-op
    }
    throw new Error('conversation not found or not owned by user');
  }
}

const workerAnswers = (buyerJid: string) => isWhatsappPeerJid(buyerJid) || isTelegramPeerJid(buyerJid);

/**
 * Threads that just went back to the AI: ask the worker to answer what the
 * buyer wrote meanwhile. It looks up what that is, if anything.
 */
async function queueUnansweredReplies(
  tx: JobOutboxTransaction,
  userId: string,
  threads: Conversation[],
): Promise<void> {
  for (const { id, orgId, buyerJid } of threads) {
    // The web chat answers on the page, and a demo thread has no buyer.
    if (!workerAnswers(buyerJid)) continue;
    await insertOutbox(tx, {
      topic: 'wa-outbound',
      dedupeKey: `wa-resume_${id}_${randomUUID()}`,
      payload: {
        userId,
        orgId,
        command: { kind: 'resume', buyerJid, conversationId: id },
      },
    });
  }
}

// Bulk pause / resume for the "Pause Realtor" toggle (MISS-4). Only flips
// conversations currently in `auto`; never resurrects an agent's manual
// take-over or an escalation that's waiting for them. Returns the count
// of rows changed so the UI can give honest feedback.
export async function pauseAllAutoConversations(
  userId: string,
): Promise<number> {
  return db.transaction(async (tx) => {
    const scope = await resolveWorkspaceScope(userId, tx);
    await lockBuyers(tx, { orgId: workspaceOrgId(scope), userId });
    const rows = await tx
      .update(conversations)
      .set({ mode: 'paused' })
      .where(
        and(
          actorRecordPredicate(scope, conversations),
          eq(conversations.mode, 'auto'),
        ),
      )
      .returning({ id: conversations.id });
    return rows.length;
  });
}

export async function resumeAllPausedConversations(
  userId: string,
): Promise<number> {
  return db.transaction(async (tx) => {
    const scope = await resolveWorkspaceScope(userId, tx);
    await lockBuyers(tx, { orgId: workspaceOrgId(scope), userId });
    const rows = await tx
      .update(conversations)
      .set({ mode: 'auto' })
      .where(
        and(
          actorRecordPredicate(scope, conversations),
          eq(conversations.mode, 'paused'),
        ),
      )
      .returning();
    await queueUnansweredReplies(tx, userId, rows);
    return rows.length;
  });
}

/** What the bulk pause and resume above would change: this agent's own threads. */
export async function countPausedConversations(userId: string): Promise<{
  paused: number;
  auto: number;
}> {
  const scope = await resolveWorkspaceScope(userId);
  const [row] = await db
    .select({
      paused: sql<number>`count(*) filter (where ${conversations.mode} = 'paused')`,
      auto: sql<number>`count(*) filter (where ${conversations.mode} = 'auto')`,
    })
    .from(conversations)
    // Exclude pending web sessions — they're invisible to the agent, so a
    // paused-but-pending row must not inflate the paused/auto toggle counts.
    // Same sample-listing gate as the inbox list.
    .where(
      and(
        actorRecordPredicate(scope, conversations),
        inboxVisibilityCondition(),
        notOnSampleListingCondition(),
      ),
    );
  return { paused: Number(row?.paused ?? 0), auto: Number(row?.auto ?? 0) };
}

export interface ConversationModeCounts {
  all: number;
  awaiting_agent: number;
  needs_agent: number;
  auto: number;
  /** Automatic, and nobody waits for the agent. */
  auto_answered: number;
  taken_over: number;
  paused: number;
  escalated: number;
  opted_out: number;
  web_only: number;
}

/** Per-mode counts used by the inbox filter chips. One query. */
export async function getConversationModeCounts(
  userId: string,
): Promise<ConversationModeCounts> {
  const scope = await resolveWorkspaceScope(userId);
  const [row] = await db
    .select({
      all: sql<number>`count(*)`,
      awaiting_agent: sql<number>`count(*) filter (where ${conversations.mode} = 'awaiting_agent')`,
      needs_agent: sql<number>`count(*) filter (where ${needsAgentSql()})`,
      auto: sql<number>`count(*) filter (where ${conversations.mode} = 'auto')`,
      auto_answered: sql<number>`count(*) filter (where ${conversations.mode} = 'auto' and not ${needsAgentSql()})`,
      taken_over: sql<number>`count(*) filter (where ${conversations.mode} = 'taken_over')`,
      paused: sql<number>`count(*) filter (where ${conversations.mode} = 'paused')`,
      escalated: sql<number>`count(*) filter (where ${conversations.mode} = 'escalated')`,
      opted_out: sql<number>`count(*) filter (where ${conversations.mode} = 'opted_out')`,
      web_only: sql<number>`count(*) filter (where ${conversations.mode} = 'web_only')`,
    })
    .from(conversations)
    // Same anonymity + sample gates as the inbox list: pending web sessions and
    // sample-listing threads are hidden, so the filter-chip counts must match.
    .where(
      and(
        await visibleConversationsPredicate(scope),
        inboxVisibilityCondition(),
        notOnSampleListingCondition(),
      ),
    );
  return {
    all: Number(row?.all ?? 0),
    awaiting_agent: Number(row?.awaiting_agent ?? 0),
    needs_agent: Number(row?.needs_agent ?? 0),
    auto: Number(row?.auto ?? 0),
    auto_answered: Number(row?.auto_answered ?? 0),
    taken_over: Number(row?.taken_over ?? 0),
    paused: Number(row?.paused ?? 0),
    escalated: Number(row?.escalated ?? 0),
    opted_out: Number(row?.opted_out ?? 0),
    web_only: Number(row?.web_only ?? 0),
  };
}

// Fixed synthetic buyer JID for the seeded demo thread. Personal workspaces
// conflict on (user_id, buyer_jid); Team workspaces conflict org-wide on
// (org_id, buyer_jid), making concurrent first-load inserts idempotent.
const DEMO_BUYER_JID = 'demo:thread';

async function findSampleListingId(userId: string): Promise<string | null> {
  const scope = await resolveWorkspaceScope(userId);
  const [sample] = await db
    .select({ id: listings.id })
    .from(listings)
    .where(
      and(actorRecordPredicate(scope, listings), eq(listings.isSample, true)),
    )
    .limit(1);
  return sample?.id ?? null;
}

/** Insert the demo conversation + canned messages. Race-safe via the active
 *  workspace's partial unique index. No-op if the row already exists. */
export async function seedDemoThread(
  userId: string,
  locale?: string | null,
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, userId);
    const content = demoThreadContent(locale);
    const scope = await resolveWorkspaceScope(userId, tx);
    const now = Date.now();
    const [sample] = await tx
      .select({ id: listings.id })
      .from(listings)
      .where(
        and(actorRecordPredicate(scope, listings), eq(listings.isSample, true)),
      )
      .limit(1);
    const [conv] = await tx
      .insert(conversations)
      .values({
        userId,
        orgId: workspaceOrgId(scope),
        listingId: sample?.id ?? null,
        buyerJid: DEMO_BUYER_JID,
        buyerName: content.buyerName,
        channel: 'whatsapp',
        pendingContact: false,
        mode: 'auto',
        isDemo: true,
        lastMessageAt: new Date(
          now - content.messages[content.messages.length - 1]!.agoMin * 60_000,
        ),
      })
      // Scope-specific uniqueness makes this idempotent under concurrent first
      // loads. No returning row means another request already seeded the thread.
      .onConflictDoNothing({
        target:
          scope.kind === 'personal'
            ? [conversations.userId, conversations.buyerJid]
            : [conversations.orgId, conversations.buyerJid],
        where:
          scope.kind === 'personal'
            ? sql`${conversations.orgId} IS NULL`
            : sql`${conversations.orgId} IS NOT NULL`,
      })
      .returning();
    if (!conv) return;
    await tx.insert(messages).values(
      content.messages.map((m) => ({
        conversationId: conv.id,
        direction: m.direction,
        bodyText: m.bodyText,
        // Tag AI replies so the inbox classifier renders "Realtor AI", not "You".
        aiMeta:
          m.direction === 'out'
            ? { source: 'ai_assist', demo: true }
            : { demo: true },
        createdAt: new Date(now - m.agoMin * 60_000),
      })),
    );
  });
}

/** Lazy trigger: seed a demo thread only when the user has ZERO real
 *  (non-demo) threads AND no demo thread yet. Kept out of the Stripe webhook
 *  (Lane B); called from the inbox loader. */
export async function maybeSeedDemoThread(
  userId: string,
  locale?: string | null,
): Promise<void> {
  const scope = await resolveWorkspaceScope(userId);
  const [existingDemo] = await db
    .select({ id: conversations.id, listingId: conversations.listingId })
    .from(conversations)
    .where(
      and(
        actorRecordPredicate(scope, conversations),
        eq(conversations.isDemo, true),
      ),
    )
    .limit(1);
  if (existingDemo) {
    if (existingDemo.listingId === null) {
      const listingId = await findSampleListingId(userId);
      if (listingId) {
        await db
          .update(conversations)
          .set({ listingId })
          .where(
            and(
              eq(conversations.id, existingDemo.id),
              actorRecordPredicate(scope, conversations),
              eq(conversations.isDemo, true),
              sql`${conversations.listingId} IS NULL`,
            ),
          );
      }
    }
    return;
  }

  const existingReal = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(actorRecordPredicate(scope, conversations))
    .limit(1);
  if (existingReal.length > 0) return;
  await seedDemoThread(userId, locale);
}

/** Inbox-safe boundary for lazy demo ensure/repair. Preview data must never
 * make the real inbox unavailable when the database repair path fails. */
export async function maybeSeedDemoThreadFailureSoft(
  userId: string,
  locale?: string | null,
  ensure: typeof maybeSeedDemoThread = maybeSeedDemoThread,
): Promise<void> {
  try {
    await ensure(userId, locale);
  } catch (err) {
    console.error('[inbox] demo ensure/repair failed', { userId, err });
  }
}

/** One-tap clear: delete the user's demo thread(s). Messages cascade. */
export async function deleteDemoThreads(userId: string): Promise<void> {
  const scope = await resolveWorkspaceScope(userId);
  await db
    .delete(conversations)
    .where(
      and(
        actorRecordPredicate(scope, conversations),
        eq(conversations.isDemo, true),
      ),
    );
}
