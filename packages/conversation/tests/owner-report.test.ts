import { describe, expect, it, vi } from 'vitest';
import { FakeLlmClient, type LlmClient, type LlmResult } from '../src/llm-client';
import {
  OWNER_REPORT_MAX_COST_USD,
  OWNER_REPORT_MAX_TOKENS,
  buildOwnerReportPrompt,
  generateOwnerReportCommentary,
  sanitizeOwnerCommentary,
  type OwnerReportStats,
} from '../src/owner-report';

const STATS: OwnerReportStats = {
  listingLabel: 'Thames 1450, Palermo',
  views: 214,
  enquiries: 11,
  answeredByAssistant: 10,
  viewingsBooked: 3,
  periodLabel: '13 to 19 July',
};

describe('buildOwnerReportPrompt', () => {
  it('passes every number verbatim and forbids inventing more', () => {
    const p = buildOwnerReportPrompt(STATS, 'es-AR');
    expect(p.user).toContain('214');
    expect(p.user).toContain('Thames 1450, Palermo');
    expect(p.system.toLowerCase()).toContain('es-ar');
    expect(p.system).toMatch(/only the numbers/i);
  });
});

describe('sanitizeOwnerCommentary', () => {
  it('removes dashes the repo bans and caps the length', () => {
    expect(sanitizeOwnerCommentary('Buena semana — subieron las visitas')).toBe(
      'Buena semana. subieron las visitas',
    );
    expect(sanitizeOwnerCommentary('x'.repeat(2000))?.length).toBeLessThanOrEqual(900);
    expect(sanitizeOwnerCommentary('   ')).toBeNull();
  });
});

describe('generateOwnerReportCommentary', () => {
  it('caps the completion and reports the cost', async () => {
    const llm = new FakeLlmClient('La semana estuvo activa.');
    const res = await generateOwnerReportCommentary(llm, { stats: STATS, locale: 'es-AR' });
    expect(res.commentary).toBe('La semana estuvo activa.');
    expect(llm.calls[0]?.maxTokens).toBe(OWNER_REPORT_MAX_TOKENS);
    expect(res.costUsd).toBe(0);
  });

  it('drops the commentary rather than the report when the LLM throws', async () => {
    const llm: LlmClient = { complete: vi.fn(async () => { throw new Error('502'); }) };
    const res = await generateOwnerReportCommentary(llm, { stats: STATS, locale: 'en' });
    expect(res).toEqual({ commentary: null, costUsd: 0, reason: 'llm_failed' });
  });

  it('refuses commentary that cost more than the per-report ceiling', async () => {
    const expensive: LlmResult = {
      text: 'a very expensive paragraph',
      model: 'x',
      costUsd: OWNER_REPORT_MAX_COST_USD * 4,
      promptTokens: 1,
      completionTokens: 1,
      reasoningTokens: 0,
      attempts: 1,
      fallbackUsed: false,
    };
    const llm: LlmClient = { complete: vi.fn(async () => expensive) };
    const res = await generateOwnerReportCommentary(llm, { stats: STATS, locale: 'en' });
    expect(res.commentary).toBeNull();
    expect(res.reason).toBe('over_budget');
    expect(res.costUsd).toBe(expensive.costUsd);
  });
});
