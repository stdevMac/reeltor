import { describe, it, expect } from 'vitest';
import { leadPreviewPrefix, messageAuthor } from '@/lib/message-author';

describe('leadPreviewPrefix', () => {
  it('does not attribute escalation/system messages to the agent', () => {
    // The bug: escalation/system previews were prefixed "You:" — but the agent
    // didn't write them (they're AI hand-off notices / system events).
    expect(leadPreviewPrefix('escalation')).toBe('none');
    expect(leadPreviewPrefix('system')).toBe('none');
  });

  it('attributes real agent messages to "you"', () => {
    expect(leadPreviewPrefix('agent')).toBe('you');
    expect(leadPreviewPrefix('agent_reply')).toBe('you');
  });

  it('keeps the AI label and gives the buyer no prefix', () => {
    expect(leadPreviewPrefix('ai')).toBe('ai');
    expect(leadPreviewPrefix('buyer')).toBe('none');
  });

  it('composes with messageAuthor for an escalation_out row', () => {
    const author = messageAuthor({ direction: 'escalation_out' });
    expect(author).toBe('escalation');
    expect(leadPreviewPrefix(author)).toBe('none');
  });
});
