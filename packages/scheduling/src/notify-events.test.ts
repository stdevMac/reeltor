import { describe, it, expect, vi } from 'vitest';
import { viewingNotifyChannel, publishViewingNotification } from './notify-events';

describe('viewing notify events', () => {
  it('publishes to the per-user channel as JSON', async () => {
    const redis = { publish: vi.fn().mockResolvedValue(1) };
    await publishViewingNotification(redis, {
      kind: 'agent_new_request', userId: 'u1', viewingId: 'v1',
      buyerName: 'Ana', startAtIso: '2026-06-08T17:00:00Z',
      listingLabel: '123 Main', agentPersonalJid: '549@s.whatsapp.net',
      inboxUrl: 'https://x/app/inbox', agentTimezone: 'UTC',
      locale: 'es-AR',
    });
    expect(redis.publish).toHaveBeenCalledWith(
      viewingNotifyChannel('u1'),
      expect.stringContaining('agent_new_request'),
    );
  });

  // i18n: the contract must carry the agent's `locale` (agent-facing strings)
  // and the buyer's `buyerLocale` (buyer-facing strings) so the wa-runner
  // subscriber can localize. buyerLocale is optional (falls back to agent
  // locale when unknown).
  it('carries the agent locale and the buyer locale through the JSON payload', async () => {
    const redis = { publish: vi.fn().mockResolvedValue(1) };
    await publishViewingNotification(redis, {
      kind: 'buyer_decision', userId: 'u1', viewingId: 'v1', buyerJid: 'j',
      conversationId: 'c', listingId: 'l', decision: 'confirmed',
      startAtIso: '2026-06-08T17:00:00Z', listingLabel: '123 Main',
      agentTimezone: 'UTC', locale: 'es-AR', buyerLocale: 'pt-BR',
    });
    const json = redis.publish.mock.calls[0]![1] as string;
    const parsed = JSON.parse(json);
    expect(parsed.locale).toBe('es-AR');
    expect(parsed.buyerLocale).toBe('pt-BR');
  });
});
