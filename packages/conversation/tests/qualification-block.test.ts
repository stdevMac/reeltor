import { describe, expect, it } from 'vitest';
import { renderQualificationBlock } from '../src/qualification-block';
import { buildPrompt } from '../src/build-prompt';

const listing = {
  title: 'Recoleta 3 amb',
  status: 'active',
  publicSummary: '- price: USD 280.000',
  privateNotes: null,
};

describe('renderQualificationBlock', () => {
  it('renders only enabled questions, one per line, with a stable header', () => {
    const block = renderQualificationBlock([
      { key: 'barrio', label: 'Which barrio?', enabled: true },
      { key: 'ambientes', label: 'How many ambientes?', enabled: false },
      { key: 'plazo', label: 'When do they move?', enabled: true },
    ]);
    expect(block).toBe(
      'QUALIFICATION QUESTIONS (ask at most one per reply, only when it fits naturally):\n' +
        '- Which barrio?\n' +
        '- When do they move?',
    );
  });

  it('returns null when nothing is enabled', () => {
    expect(renderQualificationBlock([{ key: 'a', label: 'x', enabled: false }])).toBeNull();
    expect(renderQualificationBlock([])).toBeNull();
    expect(renderQualificationBlock(null)).toBeNull();
  });

  it('is bounded so it cannot blow the per-reply token budget', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      key: `k${i}`,
      label: 'x'.repeat(200),
      enabled: true,
    }));
    expect(renderQualificationBlock(many)!.length).toBeLessThanOrEqual(700);
  });
});

describe('buildPrompt qualification block', () => {
  it('is absent by default (byte-identical prompt)', () => {
    const base = {
      agentName: 'C',
      agentBio: null,
      listingContext: listing,
      history: [],
      buyerName: null,
      buyerLocale: 'es' as const,
      buyerMessage: 'hola',
      isFirstContact: false,
    };
    expect(buildPrompt({ ...base, qualificationBlock: null }).system).toBe(
      buildPrompt(base).system,
    );
  });

  it('never lets a qualification question override an escalation rule', () => {
    const { system } = buildPrompt({
      agentName: 'C',
      agentBio: null,
      listingContext: listing,
      history: [],
      buyerName: null,
      buyerLocale: 'es',
      buyerMessage: 'hola',
      isFirstContact: false,
      qualificationBlock: 'QUALIFICATION QUESTIONS (x):\n- Which barrio?',
    });
    expect(system).toContain('Never ask a qualification question instead of answering');
    expect(system).toContain('Price or commission negotiation');
  });
});
