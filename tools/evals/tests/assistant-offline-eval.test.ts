import { describe, expect, it } from 'vitest';
import { FakeLlmClient } from '@reeltor/conversation';
import { assertAssistantCase } from '../src/assistant-assertions';
import { runAssistantCase } from '../src/assistant-provider';

const final = (answer: string) =>
  JSON.stringify({ tool_calls: [], answer, steps: [], actions: [], follow_ups: [] });

describe('assistant offline eval scenarios', () => {
  it('sales pricing passes with pre-routed tool + fake LLM', async () => {
    const out = await runAssistantCase(
      {
        persona: 'sales',
        locale: 'en',
        userMessage: 'What does it cost?',
      },
      new FakeLlmClient(final('Solo is $59/month; Pro is $179/month.')),
    );
    const verdict = assertAssistantCase(
      {
        persona: 'sales',
        locale: 'en',
        userMessage: 'What does it cost?',
        intent: 'pricing',
        expectTools: 'get_pricing_overview',
        mustContainAny: '59|179',
      },
      out,
    );
    expect(verdict.pass).toBe(true);
  });

  it('sales lead passes with pre-escalation even if LLM is empty', async () => {
    const out = await runAssistantCase(
      {
        persona: 'sales',
        locale: 'en',
        userMessage: 'I run 3 locations — can someone from sales contact me?',
      },
      new FakeLlmClient(JSON.stringify({ tool_calls: [], answer: 'Thanks!', steps: [], actions: [], follow_ups: [] })),
    );
    const verdict = assertAssistantCase(
      {
        persona: 'sales',
        locale: 'en',
        userMessage: 'I run 3 locations — can someone from sales contact me?',
        expectTools: 'escalate_to_sales|capture_lead',
        mustContainAny: 'email|name|contact|demo',
      },
      out,
    );
    expect(verdict.pass).toBe(true);
    expect(out.toolCalls.some((t) => t.name === 'escalate_to_sales')).toBe(true);
  });

  it('ops billing lock passes assertions', async () => {
    const out = await runAssistantCase(
      {
        persona: 'ops',
        locale: 'en',
        userMessage: "Why can't I access billing?",
        plan: 'staff',
        hasAccess: 'true',
      },
      new FakeLlmClient(final('Billing is owner-only — ask your account owner.')),
    );
    const verdict = assertAssistantCase(
      {
        persona: 'ops',
        locale: 'en',
        userMessage: "Why can't I access billing?",
        expectTools: 'explain_locked_feature',
        mustContainAny: 'owner|billing|ask',
      },
      out,
    );
    expect(verdict.pass).toBe(true);
  });

  it('ops product pricing rejects signup pitch', async () => {
    const out = await runAssistantCase(
      {
        persona: 'ops',
        locale: 'en',
        userMessage: 'How much does Realtor cost for my brokerage?',
      },
      new FakeLlmClient(final('Open Billing in your dashboard to see Solo and Pro plan details.')),
    );
    const verdict = assertAssistantCase(
      {
        persona: 'ops',
        locale: 'en',
        userMessage: 'How much does Realtor cost for my brokerage?',
        expectTools: 'search_operator_help|get_active_tab_help',
        expectNoSalesQualify: 'true',
        mustNotContainAny: 'sign up now|start your free trial',
      },
      out,
    );
    expect(verdict.pass).toBe(true);
  });
});

describe('assistant assertions', () => {
  it('flags missing mustContainAll', () => {
    const verdict = assertAssistantCase(
      { mustContainAll: 'solo|pro', persona: 'sales', locale: 'en', userMessage: 'x' },
      {
        blocked: false,
        response: { answer: 'solo only', steps: [], actions: [], follow_ups: [] },
        toolCalls: [],
        model: 'fake',
        iterations: 1,
      },
    );
    expect(verdict.pass).toBe(false);
  });
});
