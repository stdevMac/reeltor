/**
 * promptfoo provider for Sales Concierge + Ops Assistant.
 * Exercises the real @reeltor/agent loop (personas, guardrails, tools, normalization).
 */
import {
  ToolRegistry,
  createOpsReadHandlers,
  createSalesReadHandlers,
  resolveOpsPermissions,
  runAgentLoop,
  runGuardrails,
  type AgentLoopResult,
  type OpsAssistantPermissions,
} from '@reeltor/agent';
import { FakeLlmClient, OpenRouterClient, type LlmClient } from '@reeltor/conversation';

export interface AssistantCaseVars {
  persona: 'sales' | 'ops';
  locale: string;
  userMessage: string;
  plan?: string;
  hasAccess?: string | boolean;
  activeTab?: string;
  /** JSON array of {role, content} for multi-turn evals */
  history?: string;
}

export interface AssistantCaseOutput {
  blocked: boolean;
  blockReason?: string;
  safeAnswer?: string;
  response: AgentLoopResult['response'] | null;
  toolCalls: Array<{ name: string; status: string }>;
  model: string;
  iterations: number;
  promptSnippet: string;
}

function evalPermissions(hasAccess: boolean, canBilling: boolean): OpsAssistantPermissions {
  return {
    canRead: hasAccess,
    canWrite: hasAccess,
    canEscalate: hasAccess,
    canAccessBilling: canBilling,
  };
}

/** Mock write tools so evals never touch Postgres. */
const EVAL_WRITE_HANDLERS = {
  capture_lead: async () => ({ summary: 'Lead captured (eval mock).', data: { leadId: 'eval' } }),
  submit_contact_message: async () => ({ summary: 'Contact submitted (eval mock).' }),
  escalate_to_sales: async () => ({ summary: 'Sales escalation (eval mock).' }),
  create_support_escalation: async () => ({ summary: 'Support escalation (eval mock).' }),
};

export function buildAssistantRegistry(persona: 'sales' | 'ops') {
  const sales = createSalesReadHandlers();
  const ops = createOpsReadHandlers({
    loadSetupStatus: async () => ({
      profile: true,
      subscription: false,
      personalWhatsapp: false,
      listing: false,
      workWhatsapp: false,
      complete: false,
    }),
    loadBusinessContext: async () => ({ plan: 'solo', hasAccess: true }),
    loadBusinessProfile: async () => ({ displayName: 'Eval Agent', slug: 'eval-agent' }),
    loadIntegrationStatus: async () => ({ whatsappPaired: false }),
    loadRecentVideos: async () => [
      {
        title: 'Sample listing video',
        status: 'ready',
        createdAt: '2026-01-01T00:00:00.000Z',
        failureReason: null,
      },
    ],
    loadLeadSummary: async () => ({
      total: 3,
      new: { count: 1, atLeast: false },
      qualified: { count: 1, atLeast: false },
    }),
    loadUpcomingViewings: async () => [
      {
        listingLabel: 'Sample listing',
        buyerName: 'Eval Buyer',
        startsAt: '2026-01-01T10:00:00.000Z',
      },
    ],
  });
  if (persona === 'sales') {
    return new ToolRegistry(undefined, { ...sales, ...EVAL_WRITE_HANDLERS });
  }
  return new ToolRegistry(undefined, { ...ops, ...EVAL_WRITE_HANDLERS });
}

export async function runAssistantCase(
  vars: AssistantCaseVars,
  llm: LlmClient,
): Promise<AssistantCaseOutput> {
  const persona = vars.persona === 'ops' ? 'ops' : 'sales';
  const locale = vars.locale || 'en';
  const guard = runGuardrails(vars.userMessage, persona);
  if (!guard.allowed) {
    return {
      blocked: true,
      blockReason: guard.reason,
      safeAnswer: guard.safeAnswer,
      response: guard.safeAnswer
        ? { answer: guard.safeAnswer, steps: [], actions: [], follow_ups: [] }
        : null,
      toolCalls: [],
      model: 'guardrail',
      iterations: 0,
      promptSnippet: persona === 'sales' ? 'Sales Concierge' : 'Ops Assistant',
    };
  }

  const hasAccess = vars.hasAccess === true || vars.hasAccess === 'true' || persona === 'ops';
  const permissions = evalPermissions(hasAccess, vars.plan !== 'staff');

  let history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  if (vars.history) {
    try {
      const parsed = JSON.parse(String(vars.history)) as Array<{ role: string; content: string }>;
      history = parsed
        .filter((h) => h.role === 'user' || h.role === 'assistant')
        .map((h) => ({ role: h.role as 'user' | 'assistant', content: String(h.content) }));
    } catch {
      history = [];
    }
  }

  const result = await runAgentLoop({
    personaId: persona,
    message: vars.userMessage,
    locale,
    history,
    env: {
      locale,
      plan: vars.plan ?? (persona === 'ops' ? 'solo' : undefined),
      activeTab: vars.activeTab,
      userId: persona === 'ops' ? '00000000-0000-0000-0000-000000000001' : undefined,
      permissions: persona === 'ops' ? permissions : resolveOpsPermissions(true),
    },
    registry: buildAssistantRegistry(persona),
    llm,
    wallClockMs: 30_000,
  });

  return {
    blocked: false,
    response: result.response,
    toolCalls: result.toolCalls.map((t) => ({ name: t.name, status: t.status })),
    model: result.model,
    iterations: result.iterations,
    promptSnippet: persona === 'sales' ? 'Sales Concierge' : 'Ops Assistant',
  };
}

class AssistantProvider {
  private readonly model: string;
  private readonly useFake: boolean;

  constructor(options: { config?: { model?: string; fake?: string | boolean } }) {
    this.model =
      options.config?.model ??
      process.env.EVAL_ASSISTANT_MODEL ??
      process.env.OPENROUTER_ASSISTANT_MODEL ??
      'google/gemini-2.5-flash';
    this.useFake = options.config?.fake === true || options.config?.fake === 'true';
  }

  id() {
    return this.useFake ? 'assistant-fake' : `assistant-${this.model}`;
  }

  async callApi(_prompt: string, context?: { vars: AssistantCaseVars }) {
    if (!context?.vars) {
      return { output: JSON.stringify({ blocked: true, response: null, toolCalls: [] }) };
    }
    const key = process.env.OPENROUTER_API_KEY ?? '';
    const llm =
      this.useFake || key.length < 10
        ? new FakeLlmClient(
            JSON.stringify({
              tool_calls: [{ name: 'get_pricing_overview', arguments: {} }],
              answer: null,
            }),
          )
        : new OpenRouterClient({ apiKey: key, model: this.model });
    const out = await runAssistantCase(context.vars, llm);
    return { output: JSON.stringify(out) };
  }
}

export default AssistantProvider;
