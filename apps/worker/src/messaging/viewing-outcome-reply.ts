import { and, eq, sql } from 'drizzle-orm';
import {
  db,
  jobOutbox,
  loadViewingNotice,
  resolveWorkspaceScope,
  runInThreadWorkspace,
  viewings,
} from '@reeltor/db';
import { getMessages, type Locale } from '@reeltor/i18n';
import {
  findPendingOutcomeViewings,
  parseOutcomeReply,
  recordViewingOutcome,
} from '@reeltor/scheduling';
import type { CommandInterceptor } from './engine';

/** The visit whose "how did it go?" has this provider message id. */
async function promptedViewing(
  userId: string,
  providerMessageId: string,
): Promise<{ id: string; orgId: string | null } | null> {
  const [row] = await db
    .select({ id: viewings.id, orgId: viewings.orgId })
    .from(jobOutbox)
    .innerJoin(
      viewings,
      sql`${viewings.id}::text = ${jobOutbox.payload}->'notification'->>'viewingId'`,
    )
    .where(
      and(
        eq(jobOutbox.topic, 'viewing-notification'),
        sql`${jobOutbox.payload}->'notification'->>'kind' = 'agent_outcome_prompt'`,
        sql`${jobOutbox.payload}->'agentDelivery'->>'providerMessageId' = ${providerMessageId}`,
        eq(viewings.userId, userId),
      ),
    )
    .limit(1);
  return row ?? null;
}

async function nameVisit(viewingId: string, locale: Locale): Promise<string> {
  const { visitAt, visitWith } = getMessages(locale).waCommand;
  const facts = await loadViewingNotice(viewingId);
  const when = new Intl.DateTimeFormat(locale, {
    timeZone: facts?.timezone ?? 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(facts?.startAt);
  return [
    when,
    facts?.listingLabel && fill(visitAt, { place: facts.listingLabel }),
    facts?.buyerName && fill(visitWith, { buyer: facts.buyerName }),
  ]
    .filter(Boolean)
    .join(' ');
}

const fill = (text: string, values: Record<string, string>): string =>
  text.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);

/**
 * Answers to "how did the visit go?". Quoting that message is always about its
 * visit. Without a quote only an unmistakable outcome counts, and only while
 * nothing else on the agent's phone waits for an answer.
 */
export function createOutcomeInterceptor(userId: string): CommandInterceptor {
  return async ({ text, quotedMessageId, locale, isBuyerWaiting }) => {
    const words = getMessages(locale).waCommand;
    const outcome = parseOutcomeReply(text);
    let visit: { id: string; orgId: string | null } | null;
    if (quotedMessageId) {
      visit = await promptedViewing(userId, quotedMessageId);
      if (!visit) return null;
    } else {
      if (!outcome) return null;
      const pending = await findPendingOutcomeViewings(userId, new Date());
      if (pending.length === 0) return null;
      if (pending.length > 1 || (await isBuyerWaiting())) {
        return words.outcomeUnclear;
      }
      visit = pending[0]!;
    }
    const name = await nameVisit(visit.id, locale);
    if (!outcome) return fill(words.outcomeHow, { visit: name });
    // The visit's workspace, not the one the agent has open.
    const scope = await runInThreadWorkspace(
      { conversationId: null, orgId: visit.orgId },
      () => resolveWorkspaceScope(userId),
    );
    const recorded = await recordViewingOutcome({
      viewingId: visit.id,
      scope,
      outcome,
      source: 'agent_whatsapp',
    });
    return fill(recorded ? words.outcomeRecorded : words.outcomeClosed, {
      visit: name,
      outcome: words[`outcome_${outcome}`],
    });
  };
}
