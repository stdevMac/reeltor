export type ConversationMode =
  | 'auto'
  | 'paused'
  | 'taken_over'
  | 'awaiting_agent'
  | 'escalated'
  | 'reply_pending_approval'
  | 'opted_out'
  | 'web_only';
export type ModeAction = 'pause' | 'resume' | 'takeover' | 'handback';

/** Actions to surface for a conversation, derived from its mode.
 *  opted_out and web_only return [] — no live AI loop to toggle. */
export function actionsForMode(
  mode: ConversationMode,
  /** The buyer waits for a person. */
  waiting = false,
): ModeAction[] {
  switch (mode) {
    case 'auto':
      return waiting ? ['takeover', 'pause'] : ['pause'];
    case 'paused':
      return ['resume'];
    case 'taken_over':
      return ['handback'];
    case 'escalated':
    case 'awaiting_agent':
    case 'reply_pending_approval':
      return ['takeover'];
    default:
      return [];
  }
}
