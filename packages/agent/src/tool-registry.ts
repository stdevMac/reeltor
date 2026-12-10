import type { ToolDefinition, ToolEnvironment, ToolHandler } from './types';
import {
  getFeatureById,
  listFeatureCategories,
  searchProductKnowledge,
} from './knowledge/features';
import {
  getActiveTabHelp,
  getWorkflow,
  listAccessibleTabs,
  searchOperatorHelp,
  OPS_PLAYBOOKS,
} from './playbooks';

const emptyObj = { type: 'object', properties: {}, additionalProperties: false } as const;

export const OPS_TAB_IDS = [
  'overview',
  'settings',
  'whatsapp',
  'listings',
  'inbox',
  'leads',
  'availability',
  'marketing',
  'analytics',
  'support',
  'team',
  'videos',
  'reports',
  'agenda',
] as const;

function clampLimit(raw: unknown, fallback: number, max: number): number {
  const parsed = Math.floor(Number(raw));
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'list_feature_categories',
    label: 'Feature categories',
    description: 'List product feature categories',
    parameters: emptyObj,
    personas: ['ops'],
  },
  {
    name: 'get_feature_by_id',
    label: 'Feature detail',
    description: 'Get a feature by id',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
    personas: ['ops'],
  },
  {
    name: 'search_product_knowledge',
    label: 'Search product',
    description: 'Search shipped features and categories',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
    personas: ['ops'],
  },
  {
    name: 'get_business_context',
    label: 'Business context',
    description: 'Read-only workspace summary',
    parameters: emptyObj,
    personas: ['ops'],
  },
  {
    name: 'get_setup_status',
    label: 'Setup status',
    description: 'Activation checklist gaps',
    parameters: emptyObj,
    personas: ['ops'],
  },
  {
    name: 'get_active_tab_help',
    label: 'Active tab help',
    description: 'Help for current dashboard area',
    parameters: emptyObj,
    personas: ['ops'],
  },
  {
    name: 'navigate_to_tab',
    label: 'Navigate to tab',
    description: `Deep link to an app area. tab_id must be one of: ${OPS_TAB_IDS.join(', ')}`,
    parameters: {
      type: 'object',
      properties: { tab_id: { type: 'string', enum: [...OPS_TAB_IDS] } },
      required: ['tab_id'],
    },
    personas: ['ops'],
  },
  {
    name: 'navigate_to_settings',
    label: 'Open settings',
    description: 'Deep link to settings',
    parameters: emptyObj,
    personas: ['ops'],
  },
  {
    name: 'list_accessible_tabs',
    label: 'List tabs',
    description: 'Tabs available in the dashboard',
    parameters: emptyObj,
    personas: ['ops'],
  },
  {
    name: 'explain_locked_feature',
    label: 'Explain lock',
    description: 'Why a feature or tab is locked',
    parameters: {
      type: 'object',
      properties: { feature: { type: 'string' } },
      required: ['feature'],
    },
    personas: ['ops'],
  },
  {
    name: 'search_operator_help',
    label: 'Search help',
    description: 'Search ops playbooks',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
    personas: ['ops'],
  },
  {
    name: 'get_workflow',
    label: 'Get workflow',
    description: 'Procedural playbook by id',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
    personas: ['ops'],
  },
  {
    name: 'get_plugin_or_integration_status',
    label: 'Integration status',
    description: 'Messaging connection status',
    parameters: emptyObj,
    personas: ['ops'],
  },
  {
    name: 'get_business_profile',
    label: 'Business profile',
    description: 'Read-only agent profile fields',
    parameters: emptyObj,
    personas: ['ops'],
  },
  {
    name: 'delegate_to_strategy_or_analytics',
    label: 'Strategy handoff',
    description: 'Hand off analytics/strategy questions',
    parameters: {
      type: 'object',
      properties: { prompt: { type: 'string' } },
      required: ['prompt'],
    },
    personas: ['ops'],
  },
  {
    name: 'get_recent_videos',
    label: 'Recent videos',
    description: 'Recent video jobs with status (queued/processing/ready/failed)',
    parameters: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 10 } },
      additionalProperties: false,
    },
    personas: ['ops'],
  },
  {
    name: 'get_lead_summary',
    label: 'Lead summary',
    description: 'Read-only lead counts for the active workspace',
    parameters: emptyObj,
    personas: ['ops'],
  },
  {
    name: 'get_upcoming_viewings',
    label: 'Upcoming viewings',
    description: 'Upcoming approved viewings',
    parameters: emptyObj,
    personas: ['ops'],
  },
  {
    name: 'create_support_escalation',
    label: 'Support ticket',
    description: 'Create a support escalation',
    parameters: {
      type: 'object',
      properties: {
        issue: { type: 'string' },
        transcript_summary: { type: 'string' },
      },
      required: ['issue'],
    },
    personas: ['ops'],
  },
];

export class ToolRegistry {
  private readonly handlers = new Map<string, ToolHandler>();
  private readonly definitions = new Map<string, ToolDefinition>();

  constructor(
    definitions: ToolDefinition[] = TOOL_DEFINITIONS,
    handlers: Record<string, ToolHandler> = {},
  ) {
    for (const def of definitions) {
      if (this.definitions.has(def.name)) {
        throw new Error(`Duplicate tool registered: ${def.name}`);
      }
      this.definitions.set(def.name, def);
    }
    for (const [name, handler] of Object.entries(handlers)) {
      this.registerHandler(name, handler);
    }
  }

  registerHandler(name: string, handler: ToolHandler): void {
    if (!this.definitions.has(name)) {
      throw new Error(`Unknown tool handler: ${name}`);
    }
    if (this.handlers.has(name)) {
      throw new Error(`Duplicate tool handler: ${name}`);
    }
    this.handlers.set(name, handler);
  }

  getDefinition(name: string): ToolDefinition | undefined {
    return this.definitions.get(name);
  }

  listForPersona(persona: 'ops'): ToolDefinition[] {
    return [...this.definitions.values()].filter((d) => d.personas.includes(persona));
  }

  async execute(
    name: string,
    args: Record<string, unknown>,
    env: ToolEnvironment,
    allowedTools: string[],
  ): Promise<{ summary: string; data?: unknown; status: 'ok' | 'denied' | 'error' }> {
    if (!allowedTools.includes(name)) {
      return { summary: `Tool ${name} is not allowed for this persona.`, status: 'denied' };
    }
    const def = this.definitions.get(name);
    if (!def) {
      return { summary: `Unknown tool: ${name}`, status: 'error' };
    }
    const handler = this.handlers.get(name);
    if (!handler) {
      return { summary: `Tool ${name} is not implemented.`, status: 'error' };
    }
    try {
      const result = await handler(args, env);
      return {
        summary: result.summary,
        data: result.data,
        status: result.denied ? 'denied' : 'ok',
      };
    } catch (err) {
      return {
        summary: err instanceof Error ? err.message : 'Tool execution failed',
        status: 'error',
      };
    }
  }
}

export function createProductKnowledgeHandlers(): Record<string, ToolHandler> {
  return {
    list_feature_categories: async () => ({
      summary: 'Listed feature categories.',
      data: listFeatureCategories(),
    }),
    get_feature_by_id: async (args) => {
      const id = String(args.id ?? '');
      const feature = getFeatureById(id);
      return {
        summary: feature ? `Feature ${id} found.` : `Feature ${id} not found.`,
        data: feature,
      };
    },
    search_product_knowledge: async (args) => ({
      summary: 'Searched product knowledge.',
      data: searchProductKnowledge(String(args.query ?? ''), 5),
    }),
  };
}

export function createOpsReadHandlers(
  deps: {
    loadSetupStatus?: (userId: string) => Promise<Record<string, boolean>>;
    loadBusinessContext?: (userId: string) => Promise<Record<string, unknown>>;
    loadBusinessProfile?: (userId: string) => Promise<Record<string, unknown>>;
    loadIntegrationStatus?: (userId: string) => Promise<Record<string, unknown>>;
    loadRecentVideos?: (
      userId: string,
      limit: number,
    ) => Promise<Array<Record<string, unknown>>>;
    loadLeadSummary?: (userId: string) => Promise<Record<string, unknown>>;
    loadUpcomingViewings?: (userId: string) => Promise<Array<Record<string, unknown>>>;
  } = {},
): Record<string, ToolHandler> {
  return {
    ...createProductKnowledgeHandlers(),
    get_active_tab_help: async (_args, env) => {
      const help = getActiveTabHelp(env.activeTab);
      return { summary: help ? `Help for ${help.title}.` : 'No tab help found.', data: help };
    },
    navigate_to_tab: async (args, env) => {
      const tabId = String(args.tab_id ?? '');
      const playbook = getWorkflow(tabId) ?? OPS_PLAYBOOKS.find((p) => p.id === tabId);
      if (!playbook) return { summary: `Unknown tab ${tabId}`, data: null };
      return {
        summary: `Navigate to ${playbook.title}.`,
        data: { href: `/${env.locale}${playbook.destination}`, title: playbook.title },
      };
    },
    navigate_to_settings: async (_args, env) => ({
      summary: 'Navigate to settings.',
      data: { href: `/${env.locale}/app/settings` },
    }),
    list_accessible_tabs: async (_args, env) => ({
      summary: 'Listed accessible tabs.',
      data: listAccessibleTabs(env.locale, env.plan),
    }),
    explain_locked_feature: async () => ({
      summary: 'No lock detected for that feature.',
      data: { locked: false },
    }),
    search_operator_help: async (args) => ({
      summary: 'Searched operator help.',
      data: searchOperatorHelp(String(args.query ?? ''), 5),
    }),
    get_workflow: async (args) => {
      const wf = getWorkflow(String(args.id ?? ''));
      return {
        summary: wf ? `Workflow ${wf.id}.` : 'Workflow not found.',
        data: wf,
      };
    },
    get_setup_status: async (_args, env) => {
      if (!env.userId || !deps.loadSetupStatus) {
        return { summary: 'Setup status unavailable.', data: null };
      }
      const status = await deps.loadSetupStatus(env.userId);
      return { summary: 'Returned setup checklist.', data: status };
    },
    get_business_context: async (_args, env) => {
      if (!env.userId || !deps.loadBusinessContext) {
        return { summary: 'Business context unavailable.', data: null };
      }
      const ctx = await deps.loadBusinessContext(env.userId);
      return { summary: 'Returned business context.', data: ctx };
    },
    get_business_profile: async (_args, env) => {
      if (!env.userId || !deps.loadBusinessProfile) {
        return { summary: 'Profile unavailable.', data: null };
      }
      const profile = await deps.loadBusinessProfile(env.userId);
      return { summary: 'Returned business profile.', data: profile };
    },
    get_plugin_or_integration_status: async (_args, env) => {
      if (!env.userId || !deps.loadIntegrationStatus) {
        return { summary: 'Integration status unavailable.', data: null };
      }
      const status = await deps.loadIntegrationStatus(env.userId);
      return { summary: 'Returned integration status.', data: status };
    },
    get_recent_videos: async (args, env) => {
      if (!env.userId || !deps.loadRecentVideos) {
        return { summary: 'Recent videos unavailable.', data: null };
      }
      const videos = await deps.loadRecentVideos(env.userId, clampLimit(args.limit, 5, 10));
      return { summary: 'Returned recent video jobs.', data: videos };
    },
    get_lead_summary: async (_args, env) => {
      if (!env.userId || !deps.loadLeadSummary) {
        return { summary: 'Lead summary unavailable.', data: null };
      }
      const summary = await deps.loadLeadSummary(env.userId);
      return { summary: 'Returned lead summary.', data: summary };
    },
    get_upcoming_viewings: async (_args, env) => {
      if (!env.userId || !deps.loadUpcomingViewings) {
        return { summary: 'Upcoming viewings unavailable.', data: null };
      }
      const viewings = await deps.loadUpcomingViewings(env.userId);
      return { summary: 'Returned upcoming viewings.', data: viewings };
    },
    delegate_to_strategy_or_analytics: async (args, env) => {
      const prompt = String(args.prompt ?? '');
      return {
        summary: 'Prepared strategy/analytics handoff (not auto-submitted).',
        data: {
          handoffKey: 'reeltor:ops-strategy-handoff',
          targetHref: `/${env.locale}/app/reports`,
          prompt: prompt.slice(0, 500),
          autoSubmit: false,
        },
      };
    },
  };
}

export function resolveOpsPermissions(
  hasAccess: boolean,
  role: string | null = 'owner',
): import('./types').OpsAssistantPermissions {
  const isOwner = role === null || role === 'owner';
  return {
    canRead: true,
    canWrite: hasAccess,
    canEscalate: hasAccess,
    canAccessBilling: hasAccess && isOwner,
  };
}
