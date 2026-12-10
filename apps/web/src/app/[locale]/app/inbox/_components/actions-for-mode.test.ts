import { describe, it, expect } from 'vitest';
import { actionsForMode, type ConversationMode } from './actions-for-mode';

describe('actionsForMode', () => {
  it('auto → can pause', () => expect(actionsForMode('auto')).toEqual(['pause']));
  it('paused → resume only', () => expect(actionsForMode('paused')).toEqual(['resume']));
  it('taken_over → handback', () => expect(actionsForMode('taken_over')).toEqual(['handback']));
  it('escalated → takeover primary', () => expect(actionsForMode('escalated')).toEqual(['takeover']));
  it('awaiting_agent → takeover primary', () => expect(actionsForMode('awaiting_agent')).toEqual(['takeover']));
  it('reply_pending_approval → takeover primary', () =>
    expect(actionsForMode('reply_pending_approval')).toEqual(['takeover']));
  it('opted_out → none', () => expect(actionsForMode('opted_out')).toEqual([]));
  it('web_only → none', () => expect(actionsForMode('web_only')).toEqual([]));
  it('unknown → none', () =>
    // @ts-expect-error runtime fallback: 'xx' is not a valid ConversationMode
    expect(actionsForMode('xx')).toEqual([]));
});
