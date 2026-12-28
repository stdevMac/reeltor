import { messageKind, type MessageRow } from '@reeltor/db/message-kind';

export type MessageAuthor = 'buyer' | 'ai' | 'agent' | 'escalation' | 'agent_reply' | 'system';

/** Who the inbox names as the author of a message. */
export function messageAuthor(msg: MessageRow): MessageAuthor {
  switch (messageKind(msg)) {
    case 'buyer':
      return 'buyer';
    case 'agent_inbox':
    case 'first_touch':
      return 'agent';
    case 'agent_phone':
      return 'agent_reply';
    case 'ai':
    case 'holding':
    case 'viewing_notice':
      return 'ai';
    case 'agent_alert':
      return 'escalation';
    default:
      return 'system';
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
