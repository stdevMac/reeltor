import { describe, expect, it } from 'vitest';
import { messageAuthor } from './message-author';

describe('messageAuthor', () => {
  const m = (direction: string, aiMeta: unknown = null) => ({ direction, aiMeta } as never);
  it('inbound is the buyer', () => expect(messageAuthor(m('in'))).toBe('buyer'));
  it('out with ai source is the AI', () =>
    expect(messageAuthor(m('out', { source: 'ai_assist' }))).toBe('ai'));
  it('out with web_chat source is the AI', () =>
    // Regression: web-chat AI replies (api/listing-chat tags source 'web_chat')
    // were labelled "You" in the inbox because only 'ai_assist' was recognized.
    expect(messageAuthor(m('out', { source: 'web_chat' }))).toBe('ai'));
  it('out with web_chat variants (optOut / escalated / viewing) is the AI', () => {
    expect(messageAuthor(m('out', { source: 'web_chat', optOut: true }))).toBe('ai');
    expect(messageAuthor(m('out', { source: 'web_chat', escalated: true }))).toBe('ai');
    expect(messageAuthor(m('out', { source: 'web_chat', viewing: true }))).toBe('ai');
  });
  it('out with null aiMeta is the human agent', () =>
    expect(messageAuthor(m('out', null))).toBe('agent'));
  it('out with a non-ai_assist source is the human agent', () =>
    expect(messageAuthor(m('out', { source: 'other_value' }))).toBe('agent'));
  it('out with aiMeta that has no source key is the human agent', () =>
    expect(messageAuthor(m('out', { transcript: 'hi' }))).toBe('agent'));
  it('escalation_out / agent_reply_in / system map through', () => {
    expect(messageAuthor(m('escalation_out'))).toBe('escalation');
    expect(messageAuthor(m('agent_reply_in'))).toBe('agent_reply');
    expect(messageAuthor(m('system'))).toBe('system');
  });
});
