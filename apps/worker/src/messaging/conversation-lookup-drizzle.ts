import { and, desc, eq, sql } from 'drizzle-orm';
// status='active' is the only listing state we surface to the AI. Drafts,
// pending, sold, and held listings are intentionally hidden — see
// createListing in @reeltor/listings.
import {
  actorRecordPredicate,
  agentProfile,
  conversations,
  db,
  listings,
  messages,
  resolveWorkspaceScope,
} from '@reeltor/db';
import {
  isChatLocale,
  type ChatLocale,
  type HistoryEntry,
} from '@reeltor/conversation';
import { aiReplySql, messageSpeaker } from '@reeltor/db/message-kind';
import { knownMarket } from '@reeltor/listings';
import { buyerTurnText } from './buyer-turn-text';
import { resolveConversationListing } from './listing-anchor';
import { isLocale, defaultLocale, type Locale } from '@reeltor/i18n';
import type {
  ConversationContext,
  ConversationLookup,
} from './conversation-policy';

const HISTORY_LIMIT = 40;

export function createDrizzleConversationLookup(
  userId: string,
): ConversationLookup {
  return async (buyerJid) => {
    const scope = await resolveWorkspaceScope(userId);
    const [conv] = await db
      .select()
      .from(conversations)
      .where(
        and(
          actorRecordPredicate(scope, conversations),
          eq(conversations.buyerJid, buyerJid),
        ),
      )
      .limit(1);
    if (!conv) return null;

    const [agent] = await db
      .select()
      .from(agentProfile)
      .where(eq(agentProfile.userId, userId))
      .limit(1);
    if (!agent) return null;

    // KB-8: single source of truth for "which listing?". Returns null when the
    // agent has >1 active listing and the conversation is unanchored — that
    // null propagates out so ConversationHandlerPolicy escalates instead of
    // answering about the wrong property (Decision C disambiguation).
    const resolved = await resolveConversationListing(userId, conv.listingId);
    if (!resolved) return null;

    // Gap 2: when the conversation was unanchored (listingId null) but the
    // single-listing fallback resolved exactly one property, persist it so the
    // inbox right-rail shows the listing instead of "—". Idempotent: only
    // written when listingId is currently null (null → set once, never overwrite
    // an existing anchor). Fail-soft: a write failure must never abort the AI
    // reply that is about to use this context.
    if (!conv.listingId && resolved.id) {
      try {
        await db
          .update(conversations)
          .set({ listingId: resolved.id })
          .where(
            and(
              eq(conversations.id, conv.id),
              actorRecordPredicate(scope, conversations),
            ),
          );
      } catch {
        // Non-critical: the AI answer still proceeds; the inbox will just show
        // "—" until the next message resolves and retries this write.
      }
    }

    const [listing] = await db
      .select()
      .from(listings)
      .where(eq(listings.id, resolved.id))
      .limit(1);
    if (!listing) return null;
    // What holds for the listing is up to its own agent, whoever has the thread.
    const [listingAgent] =
      listing.userId === userId
        ? [agent]
        : await db
            .select()
            .from(agentProfile)
            .where(eq(agentProfile.userId, listing.userId))
            .limit(1);

    // Take the NEWEST HISTORY_LIMIT turns (desc + limit), then reverse to
    // restore ascending (oldest-first) order for the prompt. Ordering ascending
    // then limiting would keep the OLDEST 40 and silently drop the most recent
    // context on a long thread — the opposite of what the model needs.
    const rows = (
      await db
        .select({
          direction: messages.direction,
          waMessageId: messages.waMessageId,
          bodyText: messages.bodyText,
          aiMeta: messages.aiMeta,
        })
        .from(messages)
        .where(eq(messages.conversationId, conv.id))
        .orderBy(desc(messages.createdAt))
        .limit(HISTORY_LIMIT)
    ).reverse();

    const history: HistoryEntry[] = [];
    // Web→WhatsApp handoff: an adopted web-chat thread carries outbound rows
    // with source='web_chat'. Those WERE the AI talking (same assistant, other
    // channel) — labeling them 'ai' keeps the prompt honest, so the model
    // knows IT promised "the agent will answer X personally" and escalates a
    // repeat ask instead of contradicting itself.
    let hasWebChatAiTurn = false;
    for (const r of rows) {
      // Not only whose words they are: until an 'ai' turn exists, the AI's first
      // reply identifies itself (D4), also when the agent spoke first.
      const who = messageSpeaker(r);
      const text = who === 'buyer' ? buyerTurnText(r) : r.bodyText;
      if (!who || !text) continue;
      if (who === 'ai' && r.aiMeta?.source === 'web_chat') hasWebChatAiTurn = true;
      history.push({ who, text });
    }

    const marketCatalogLocale: Locale =
      agent.languages?.find((l): l is Locale => isLocale(l)) ?? defaultLocale;
    const agentMarketLocale =
      marketCatalogLocale === 'es-AR'
        ? 'es'
        : marketCatalogLocale === 'pt-BR'
          ? 'pt'
          : 'en';

    // Map the stored buyerLocale string to a ChatLocale, ignoring any invalid value.
    const conversationLocale: ChatLocale | undefined = isChatLocale(
      conv.buyerLocale,
    )
      ? conv.buyerLocale
      : undefined;

    // D4b: compute whether the buyer should see the AI disclosure again even
    // though this isn't first contact (>30 days since last AI outbound).
    const REDISCLOSE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
    const [lastAi] = await db
      .select({ createdAt: messages.createdAt })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, conv.id),
          aiReplySql(),
          sql`${messages.aiMeta}->>'source' = 'ai_assist'`,
        ),
      )
      .orderBy(desc(messages.createdAt))
      .limit(1);
    // Adopted web-chat thread with no WhatsApp AI outbound yet: the web turns
    // are labeled 'ai' above (suppressing isFirstContact), but the FIRST reply
    // on the new channel must still carry the AI self-disclosure — force it
    // via redisclose until an ai_assist outbound exists.
    const redisclose =
      lastAi === undefined
        ? hasWebChatAiTurn
        : Date.now() - lastAi.createdAt.getTime() > REDISCLOSE_AFTER_MS;

    const ctx: ConversationContext = {
      agentName: agent.displayName,
      agentBio: agent.bio,
      toneSummary: agent.toneSummary,
      conversationId: conv.id,
      // Areas are given in the unit of the listing's market, else its agent's.
      listing: { ...listing, market: knownMarket(listing.market, listingAgent?.market) },
      history,
      buyerName: conv.buyerName,
      agentMarketLocale,
      conversationLocale,
      redisclose,
      rentalRequirements: listingAgent?.rentalRequirements,
      focus: agent.focus ?? null,
      city: agent.city,
      specialty: agent.specialty,
      agentKnowledge: agent.agentKnowledge,
      agentBusinessHours: agent.businessHours,
      agentTimezone: agent.timezone,
      autonomyLevel: agent.autonomyLevel === 'suggest' ? 'suggest' : 'auto',
      aiName: agent.aiName,
      aiTone: agent.aiTone,
      qualificationQuestions: agent.qualificationQuestions,
      market: agent.market,
    };
    return ctx;
  };
}
