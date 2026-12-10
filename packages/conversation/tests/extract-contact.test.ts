import { describe, expect, it } from 'vitest';
import { extractContact } from '../src/extract-contact';
import { FakeLlmClient, type LlmClient, type LlmInput } from '../src/llm-client';

const history = [
  { who: 'ai' as const, text: 'Want Marcos to follow up? What is your name and WhatsApp?' },
  { who: 'buyer' as const, text: 'Soy Ana, mi numero es 11 5555 1234' },
];

describe('extractContact', () => {
  it('parses name + normalizes phone to E.164', async () => {
    const llm = new FakeLlmClient('{"name":"Ana","phone":"+5491155551234"}');
    expect(await extractContact({ history, llm })).toEqual({
      name: 'Ana',
      phoneE164: '+5491155551234',
    });
  });

  it('returns nulls when nothing was shared', async () => {
    const llm = new FakeLlmClient('{"name":null,"phone":null}');
    expect(await extractContact({ history: [], llm })).toEqual({
      name: null,
      phoneE164: null,
    });
  });

  it('rejects malformed phones instead of guessing', async () => {
    const llm = new FakeLlmClient('{"name":"Ana","phone":"12345"}');
    expect(await extractContact({ history, llm })).toEqual({
      name: 'Ana',
      phoneE164: null,
    });
  });

  it('strips markdown fences (same hardening as extractLeadPreferences)', async () => {
    const boHistory = [
      { who: 'ai' as const, text: 'What is your name and number?' },
      { who: 'buyer' as const, text: "Hi I'm Bo, my number is 415-555-0123" },
    ];
    const llm = new FakeLlmClient('```json\n{"name":"Bo","phone":"+14155550123"}\n```');
    expect(await extractContact({ history: boHistory, llm })).toEqual({
      name: 'Bo',
      phoneE164: '+14155550123',
    });
  });

  // Anti-hallucination: a format-valid number the buyer NEVER typed must not
  // promote the chat to a (wrong-number) lead.
  it('rejects a phone whose digits the buyer never typed', async () => {
    const noNumber = [
      { who: 'ai' as const, text: 'What is your name and WhatsApp?' },
      { who: 'buyer' as const, text: 'Soy Ana, después te paso el número' },
    ];
    const llm = new FakeLlmClient('{"name":"Ana","phone":"+5491155551234"}');
    expect(await extractContact({ history: noNumber, llm })).toEqual({
      name: 'Ana',
      phoneE164: null,
    });
  });

  it('rejects a transposed/wrong number that does not match the transcript', async () => {
    // Buyer typed ...5555 1234, the model returned ...5555 9999.
    const llm = new FakeLlmClient('{"name":"Ana","phone":"+5491155559999"}');
    expect(await extractContact({ history, llm })).toEqual({
      name: 'Ana',
      phoneE164: null,
    });
  });

  it('resolves to nulls when the LLM throws (never rejects)', async () => {
    const llm: LlmClient = {
      complete: async (_input: LlmInput) => {
        throw new Error('upstream 500');
      },
    };
    expect(await extractContact({ history, llm })).toEqual({
      name: null,
      phoneE164: null,
    });
  });

  it('resolves to nulls when the LLM returns non-JSON garbage', async () => {
    const llm = new FakeLlmClient('totally not json at all');
    expect(await extractContact({ history, llm })).toEqual({
      name: null,
      phoneE164: null,
    });
  });
});
