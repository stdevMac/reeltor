import { describe, expect, it, vi } from 'vitest';
import {
  ESCALATION_MAX_PINGS,
  formatRepingMessage,
  runEscalationReping,
  type EscalationRepingDeps,
} from '../src/escalation-reping.js';

const NOW = new Date('2026-07-24T15:00:00Z');

function thread(over: Partial<{ conversationId: string; userId: string; locale: string | null; buyerLabel: string; pingCount: number }> = {}) {
  return {
    conversationId: 'c1',
    userId: 'u1',
    locale: 'es-AR' as string | null,
    buyerLabel: 'Ana',
    pingCount: 0,
    ...over,
  };
}

function deps(over: Partial<EscalationRepingDeps> = {}): EscalationRepingDeps {
  return {
    now: () => NOW,
    listStaleEscalations: vi.fn(async () => [thread()]),
    recordPing: vi.fn(async () => true),
    publishAgentMessage: vi.fn(async () => 1),
    ...over,
  };
}

describe('formatRepingMessage', () => {
  it('names the buyer in the agent locale', () => {
    expect(formatRepingMessage('es-AR', 'Ana')).toContain('Ana');
    expect(formatRepingMessage('fr', 'Ana')).toContain('Ana'); // unknown → en
  });
});

describe('runEscalationReping', () => {
  it('re-pings a stale escalation and records the attempt', async () => {
    const d = deps();
    expect(await runEscalationReping(d)).toEqual({ pinged: 1, skipped: 0 });
    expect(d.recordPing).toHaveBeenCalledWith('c1', NOW);
    expect(d.publishAgentMessage).toHaveBeenCalledWith('u1', expect.any(String), 'c1');
  });

  it('never nags past the cap', async () => {
    const d = deps({
      listStaleEscalations: vi.fn(async () => [thread({ pingCount: ESCALATION_MAX_PINGS })]),
    });
    expect(await runEscalationReping(d)).toEqual({ pinged: 0, skipped: 1 });
    expect(d.publishAgentMessage).not.toHaveBeenCalled();
  });

  it('does not burn a ping when nobody received the publish', async () => {
    const d = deps({ publishAgentMessage: vi.fn(async () => 0) });
    expect(await runEscalationReping(d)).toEqual({ pinged: 0, skipped: 1 });
    expect(d.recordPing).not.toHaveBeenCalled();
  });

  it('sends nothing at all when no thread is stale (silence rule)', async () => {
    const d = deps({ listStaleEscalations: vi.fn(async () => []) });
    expect(await runEscalationReping(d)).toEqual({ pinged: 0, skipped: 0 });
    expect(d.publishAgentMessage).not.toHaveBeenCalled();
  });
});
