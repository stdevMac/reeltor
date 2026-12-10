export type MessageAuthor = 'buyer' | 'ai' | 'agent' | 'escalation' | 'agent_reply' | 'system';

// Outbound messages authored by the AI, keyed by aiMeta.source. The wa-runner
// engine tags WhatsApp AI replies 'ai_assist'; the web-chat route
// (api/listing-chat) tags every AI reply 'web_chat' (with optional optOut /
// escalated / viewing flags, but the source string stays 'web_chat'). Both must
// classify as 'ai' so the inbox never labels an AI message "You" — otherwise a
// reply that literally says "I'm Marcos's AI assistant" reads as the agent, and
// the inbox disagrees with the leads view (which already calls it the AI).
const AI_OUT_SOURCES = new Set(['ai_assist', 'web_chat']);

export function messageAuthor(msg: {
  direction: string;
  aiMeta?: Record<string, unknown> | null;
}): MessageAuthor {
  switch (msg.direction) {
    case 'in': return 'buyer';
    case 'escalation_out': return 'escalation';
    case 'agent_reply_in': return 'agent_reply';
    case 'system': return 'system';
    case 'out': {
      const source = (msg.aiMeta as { source?: unknown } | null)?.source;
      return typeof source === 'string' && AI_OUT_SOURCES.has(source) ? 'ai' : 'agent';
    }
    default: return 'system';
  }
}

/** How a leads-list preview should attribute a message. */
export type LeadPreviewPrefix = 'you' | 'ai' | 'none';

/**
 * Map a message author to its leads-list preview prefix. Only messages the
 * agent actually wrote ('agent'/'agent_reply') get the "You:" label, and AI
 * replies get the "AI:" label; the buyer, escalation hand-off notices, and
 * system events get NO prefix — attributing those to "You" misleads the agent
 * into thinking they sent something they didn't.
 */
export function leadPreviewPrefix(author: MessageAuthor): LeadPreviewPrefix {
  if (author === 'ai') return 'ai';
  if (author === 'agent' || author === 'agent_reply') return 'you';
  // buyer / escalation / system: no agent attribution.
  return 'none';
}
