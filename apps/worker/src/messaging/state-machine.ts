export type ConversationMode =
  | 'auto'
  | 'escalated'
  | 'taken_over'
  | 'paused'
  | 'opted_out'
  | 'reply_pending_approval';

export type ConversationEvent =
  | 'AI_ESCALATED'
  | 'AI_DRAFTED'
  | 'AGENT_RELAYED'
  | 'AGENT_TOOK_OVER'
  | 'AGENT_HANDED_BACK'
  | 'AGENT_PAUSED'
  | 'AGENT_RESUMED'
  | 'AGENT_APPROVED'
  | 'BUYER_OPTED_OUT';

type TransitionMap = Record<
  ConversationMode,
  Partial<Record<ConversationEvent, ConversationMode>>
>;

const TRANSITIONS: TransitionMap = {
  auto: {
    AI_DRAFTED: 'reply_pending_approval',
    AI_ESCALATED: 'escalated',
    AGENT_TOOK_OVER: 'taken_over',
    AGENT_PAUSED: 'paused',
    BUYER_OPTED_OUT: 'opted_out',
  },
  escalated: {
    AI_ESCALATED: 'escalated',
    AGENT_RELAYED: 'auto',
    AGENT_TOOK_OVER: 'taken_over',
    AGENT_PAUSED: 'paused',
    BUYER_OPTED_OUT: 'opted_out',
  },
  taken_over: {
    AGENT_HANDED_BACK: 'auto',
    AGENT_RESUMED: 'auto',
    AGENT_PAUSED: 'paused',
    AGENT_TOOK_OVER: 'taken_over',
    BUYER_OPTED_OUT: 'opted_out',
  },
  paused: {
    AGENT_RESUMED: 'auto',
    AGENT_HANDED_BACK: 'auto',
    AGENT_TOOK_OVER: 'taken_over',
    BUYER_OPTED_OUT: 'opted_out',
  },
  // Opt-out is terminal — once a buyer says STOP, no automated transition
  // brings the conversation back. An agent who decides to re-engage must do
  // so via a manual takeover (intentional override of the buyer's wish).
  opted_out: {
    AGENT_TOOK_OVER: 'taken_over',
  },
  // A2: draft-to-approve mode — AI drafted a reply, parked here until the
  // agent sends OK (AGENT_APPROVED) or relays their own text (AGENT_RELAYED).
  reply_pending_approval: {
    AGENT_APPROVED: 'auto',
    AGENT_RELAYED: 'auto',
    AI_DRAFTED: 'reply_pending_approval',
    AGENT_TOOK_OVER: 'taken_over',
    AGENT_PAUSED: 'paused',
    BUYER_OPTED_OUT: 'opted_out',
  },
};

export function transition(
  state: ConversationMode,
  event: ConversationEvent,
): ConversationMode {
  return TRANSITIONS[state][event] ?? state;
}
