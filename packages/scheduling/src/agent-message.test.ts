import { describe, it, expect, vi } from 'vitest';
import {
  agentMessageChannel,
  agentMessagePattern,
  isAgentMessage,
  publishAgentMessage,
} from './agent-message';

describe('agent self-send events', () => {
  it('builds the per-user channel and the wildcard pattern', () => {
    expect(agentMessageChannel('u1')).toBe('agent:message:u1');
    expect(agentMessagePattern()).toBe('agent:message:*');
  });
  it('publishes {userId,text} as JSON on the per-user channel', async () => {
    const redis = { publish: vi.fn().mockResolvedValue(1) };
    const n = await publishAgentMessage(redis, 'u1', 'Good morning — 2 new leads');
    expect(n).toBe(1);
    expect(redis.publish).toHaveBeenCalledWith(
      'agent:message:u1',
      expect.stringContaining('Good morning'),
    );
    const payload = JSON.parse(redis.publish.mock.calls[0]![1] as string);
    expect(payload).toEqual({ userId: 'u1', text: 'Good morning — 2 new leads' });
  });
  it('isAgentMessage guards the decoded shape', () => {
    expect(isAgentMessage({ userId: 'u1', text: 'hi' })).toBe(true);
    expect(isAgentMessage({ userId: 'u1' })).toBe(false); // missing text
    expect(isAgentMessage({ text: 'hi' })).toBe(false); // missing userId
    expect(isAgentMessage({ userId: 42, text: 'hi' })).toBe(false); // non-string field
    expect(isAgentMessage(null)).toBe(false);
    expect(isAgentMessage(undefined)).toBe(false);
  });
});
