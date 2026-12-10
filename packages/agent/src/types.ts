import { z } from 'zod';
import { localizeAgentResponse } from './response-localization';

export const AgentActionKindSchema = z.enum([
  'navigate',
  'external',
  'handoff',
  'contact',
]);

export const AgentActionSchema = z.object({
  label: z.string().min(1).max(80),
  href: z.string().min(1).max(500).nullable().optional(),
  kind: AgentActionKindSchema,
  disabled: z.boolean().default(false),
  disabled_reason: z.string().nullable().optional(),
});

export const AgentWorkflowSchema = z
  .object({
    id: z.string().min(1).max(80),
    step_index: z.number().int().min(0).max(20),
    step_total: z.number().int().min(1).max(20),
  })
  .nullable()
  .optional();

export const AgentResponseSchema = z.object({
  answer: z.string().min(1).max(4000),
  steps: z.array(z.string().min(1).max(200)).max(5).default([]),
  actions: z.array(AgentActionSchema).max(5).default([]),
  follow_ups: z.array(z.string().min(1).max(120)).max(5).default([]),
  workflow: AgentWorkflowSchema,
});

export type AgentAction = z.infer<typeof AgentActionSchema>;
export type AgentResponse = z.infer<typeof AgentResponseSchema>;

export const AGENT_RESPONSE_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    answer: { type: 'string' },
    steps: { type: 'array', items: { type: 'string' } },
    actions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          href: { type: ['string', 'null'] },
          kind: {
            type: 'string',
            enum: ['navigate', 'external', 'handoff', 'contact'],
          },
          disabled: { type: 'boolean' },
          disabled_reason: { type: ['string', 'null'] },
        },
        required: ['label', 'kind', 'disabled'],
        additionalProperties: false,
      },
    },
    follow_ups: { type: 'array', items: { type: 'string' } },
    workflow: {
      type: ['object', 'null'],
      properties: {
        id: { type: 'string' },
        step_index: { type: 'integer' },
        step_total: { type: 'integer' },
      },
      required: ['id', 'step_index', 'step_total'],
      additionalProperties: false,
    },
  },
  required: ['answer', 'steps', 'actions', 'follow_ups'],
  additionalProperties: false,
};

export const AgentTurnSchema = z.object({
  tool_calls: z
    .array(
      z.object({
        name: z.string().min(1).max(80),
        arguments: z.record(z.unknown()).default({}),
      }),
    )
    .max(3)
    .default([]),
  answer: z.string().nullable().optional(),
  steps: z.array(z.string()).optional(),
  actions: z.array(z.record(z.unknown())).optional(),
  follow_ups: z.array(z.string()).optional(),
  workflow: z.record(z.unknown()).nullable().optional(),
});

export type AgentTurn = z.infer<typeof AgentTurnSchema>;

export const AGENT_TURN_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    tool_calls: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          arguments: { type: 'object', additionalProperties: true },
        },
        required: ['name', 'arguments'],
        additionalProperties: false,
      },
    },
    answer: { type: ['string', 'null'] },
    steps: { type: 'array', items: { type: 'string' } },
    actions: { type: 'array', items: { type: 'object', additionalProperties: true } },
    follow_ups: { type: 'array', items: { type: 'string' } },
    workflow: {
      type: ['object', 'null'],
      properties: {
        id: { type: 'string' },
        step_index: { type: 'integer' },
        step_total: { type: 'integer' },
      },
      required: ['id', 'step_index', 'step_total'],
      additionalProperties: false,
    },
  },
  required: ['tool_calls'],
  additionalProperties: false,
};

export interface ToolEnvironment {
  locale: string;
  pagePath?: string;
  sessionId?: string;
  userId?: string;
  plan?: string | null;
  subscriptionStatus?: string | null;
  permissions?: OpsAssistantPermissions;
  activeTab?: string | null;
  requestMeta?: Record<string, string>;
}

export interface OpsAssistantPermissions {
  canRead: boolean;
  canWrite: boolean;
  canEscalate: boolean;
  canAccessBilling: boolean;
}

export interface ToolDefinition {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  personas: Array<'ops'>;
}

export type ToolHandler = (
  args: Record<string, unknown>,
  env: ToolEnvironment,
) => Promise<{ summary: string; data?: unknown; denied?: boolean }>;

export interface ToolCallRecord {
  name: string;
  arguments: Record<string, unknown>;
  summary: string;
  status: 'ok' | 'denied' | 'error';
}

export interface AgentLoopResult {
  response: AgentResponse;
  model: string;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  toolCalls: ToolCallRecord[];
  iterations: number;
}

export interface PersonaConfig {
  id: 'ops';
  name: string;
  purpose: string;
  allowedTools: string[];
  maxIterations: number;
  maxMessageLength: number;
  temperature: number;
  resolveSystemPrompt: (locale: string) => string;
}

export const DEFAULT_FAILURE_RESPONSE: AgentResponse = {
  answer:
    "I'm having trouble answering right now. Please try again in a moment, or reach out through our contact page.",
  steps: [],
  actions: [],
  follow_ups: [],
};

export function defaultFailureResponse(locale: string): AgentResponse {
  return localizeAgentResponse(DEFAULT_FAILURE_RESPONSE, locale);
}

export const BUDGET_FAILURE_RESPONSE: AgentResponse = budgetFailureResponse('en');

/** Locale-aware budget-cap response for Sales Concierge (demo CTA href). */
export function budgetFailureResponse(locale: string): AgentResponse {
  const safeLocale = locale.trim() || 'en';
  return localizeAgentResponse({
    answer:
      "We've reached today's chat limit. Book a demo or contact us and a human will follow up shortly.",
    steps: [],
    actions: [
      {
        label: 'Book a demo',
        href: `/${safeLocale}#demo`,
        kind: 'contact',
        disabled: false,
        disabled_reason: null,
      },
    ],
    follow_ups: ['What does Realtor cost?', 'How does the WhatsApp assistant work?'],
  }, safeLocale);
}
