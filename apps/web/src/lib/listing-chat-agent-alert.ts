import { and, desc, eq, sql } from "drizzle-orm";
import { db, followMergedLead, leads, messages } from "@reeltor/db";
import { notifyEscalation } from "@reeltor/storage-notify/notify";
import { checkRateLimit } from "@/lib/rate-limit";

// Escalation-email ceilings (B0). sessionId is client-supplied, so the
// per-session AI budget alone cannot bound notifyEscalation — an attacker
// mints a fresh UUID each turn. Bound emails on two independent axes:
//   1. per (agent, conversation) ≈ 1/hour — protects a single thread's inbox
//   2. per agent ≈ 10/day — so sessionId rotation cannot multiply sends
// Daily is kept BELOW the chat route's AGENT_AI_RL_LIMIT so a rotation flood trips the email
// gate before (or alongside) the paid-AI gate. Suppressed questions stay in
// the conversation transcript; the next allowed email's summaryText is the
// latest buyer message (digest via the inbox thread, not a second email).
const AGENT_ESCALATION_EMAIL_DAILY = 10;
const AGENT_ESCALATION_EMAIL_DAILY_WINDOW_S = 86400;
const ESCALATION_EMAIL_PER_CONV = 1;
const ESCALATION_EMAIL_PER_CONV_WINDOW_S = 3600;

/**
 * The number the buyer left in this chat. The message holding it comes first:
 * the lead may be a teammate's or merged into one with another number. Threads
 * from before messages kept it only have the lead.
 */
export async function capturedPhone(
  conversationId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ phone: sql<string>`${messages.aiMeta} ->> 'phoneE164'` })
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        eq(messages.direction, "in"),
        sql`${messages.aiMeta} ->> 'phoneE164' IS NOT NULL`,
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  if (row) return row.phone;
  const [lead] = await db
    .select()
    .from(leads)
    .where(eq(leads.conversationId, conversationId))
    .limit(1);
  if (!lead) return null;
  return (
    lead.preferences.phone ??
    (await followMergedLead(db, lead)).preferences.phone ??
    null
  );
}

/**
 * B0: gate notifyEscalation behind per-conversation hourly + per-agent daily
 * ceilings. checkRateLimit increments on every call, so we check the tighter
 * per-conversation key FIRST — a suppressed re-escalate does not burn a daily
 * slot. Suppressed questions remain in the conversation transcript for the
 * agent to read when they open the (single) escalation email's inbox link.
 */
export async function maybeNotifyEscalation(args: {
  agentUserId: string;
  conversationId: string;
  to: string;
  agentDisplayName: string;
  /** Catalog locale — same union notifyEscalation / LeadArrivedLocale accept. */
  agentLocale: "en" | "es-AR" | "pt-BR";
  buyerName: string | null;
  said: string | null;
  note?: string | null;
  inboxHref: string;
  /** Counted apart from questions, so one cannot silence the other. */
  phoneChanged?: boolean;
}): Promise<boolean> {
  const perConv = await checkRateLimit(
    `listing-chat-escalation${args.phoneChanged ? "-phone" : ""}:${args.agentUserId}:${args.conversationId}`,
    ESCALATION_EMAIL_PER_CONV,
    ESCALATION_EMAIL_PER_CONV_WINDOW_S,
  );
  if (!perConv.allowed) return false;

  const daily = await checkRateLimit(
    `listing-chat-escalation-daily:${args.agentUserId}`,
    AGENT_ESCALATION_EMAIL_DAILY,
    AGENT_ESCALATION_EMAIL_DAILY_WINDOW_S,
  );
  if (!daily.allowed) return false;

  try {
    await notifyEscalation({
      to: args.to,
      agentDisplayName: args.agentDisplayName,
      agentLocale: args.agentLocale,
      buyerName: args.buyerName,
      said: args.said,
      note: args.note,
      inboxHref: args.inboxHref,
    });
    return true;
  } catch (err) {
    console.warn("[listing-chat] notifyEscalation failed", err);
    return false;
  }
}
