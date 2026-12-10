import { describe, expect, it } from 'vitest';
import { translateAgentReply } from '../src/translate-agent-reply';
import { FakeLlmClient, type LlmClient, type LlmResult } from '../src/llm-client';

function fakeResult(text: string): LlmResult {
  return { text, model: 'fake', costUsd: 0, promptTokens: 0, completionTokens: 0, reasoningTokens: 0, attempts: 1, fallbackUsed: false };
}

/** Records the inputs it was called with so we can assert the prompt + no-op. */
class RecordingLlm implements LlmClient {
  readonly calls: { system: string; user: string }[] = [];
  constructor(private readonly response: string) {}
  async complete(input: { system: string; user: string }): Promise<LlmResult> {
    this.calls.push({ system: input.system, user: input.user });
    return fakeResult(this.response);
  }
}

describe('translateAgentReply', () => {
  it('translates a Spanish agent reply into the buyer locale (en) via the LLM', async () => {
    const llm = new RecordingLlm('Yes, Thursday 4pm works.');
    const out = await translateAgentReply({
      agentReply: 'Sí, el jueves 4pm funciona.',
      buyerLocale: 'en',
      llm,
      agentMarketLocale: 'es',
    });
    expect(out).toEqual({
      text: 'Yes, Thursday 4pm works.',
      translationFailed: false,
    });
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]?.system).toContain('English');
    expect(llm.calls[0]?.user).toBe('Sí, el jueves 4pm funciona.');
  });

  it('is a near no-op (no LLM call) when the agent already wrote in the buyer language', async () => {
    const llm = new RecordingLlm('SHOULD NOT BE USED');
    const out = await translateAgentReply({
      agentReply: 'is this still available? yes, thanks',
      buyerLocale: 'en',
      llm,
      agentMarketLocale: 'en',
    });
    expect(out).toEqual({
      text: 'is this still available? yes, thanks',
      translationFailed: false,
    });
    expect(llm.calls).toHaveLength(0);
  });

  it('short-circuits a terse reply using the agent market locale prior', async () => {
    // "ok" has no language signal; the agent's market locale (es) is the prior,
    // and the buyer locale is also es → no translation round-trip.
    const llm = new RecordingLlm('SHOULD NOT BE USED');
    const out = await translateAgentReply({
      agentReply: 'ok',
      buyerLocale: 'es',
      llm,
      agentMarketLocale: 'es',
    });
    expect(out).toEqual({ text: 'ok', translationFailed: false });
    expect(llm.calls).toHaveLength(0);
  });

  it('falls back to the original text when the LLM returns empty', async () => {
    const llm = new FakeLlmClient(''); // empty completion
    const out = await translateAgentReply({
      agentReply: 'Sí, el jueves funciona',
      buyerLocale: 'en',
      llm,
      agentMarketLocale: 'es',
    });
    // H8/5.2: empty completion is a translation failure — still fail-safe
    // (original text) but signalled so the engine can flag the outbound row
    // and notify the agent.
    expect(out).toEqual({
      text: 'Sí, el jueves funciona',
      translationFailed: true,
    });
  });

  it('falls back to the original text and reports the error when the LLM throws', async () => {
    const errors: unknown[] = [];
    const throwingLlm: LlmClient = {
      async complete() {
        throw new Error('OpenRouter 503');
      },
    };
    const out = await translateAgentReply({
      agentReply: 'Sí, el jueves funciona',
      buyerLocale: 'en',
      llm: throwingLlm,
      agentMarketLocale: 'es',
      onError: (e) => errors.push(e),
    });
    expect(out).toEqual({
      text: 'Sí, el jueves funciona',
      translationFailed: true,
    });
    expect(errors).toHaveLength(1);
  });

  it('returns empty/whitespace replies unchanged without calling the LLM', async () => {
    const llm = new RecordingLlm('x');
    expect(
      await translateAgentReply({ agentReply: '   ', buyerLocale: 'pt', llm }),
    ).toEqual({ text: '   ', translationFailed: false });
    expect(llm.calls).toHaveLength(0);
  });
});
