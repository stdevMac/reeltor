import type { LlmClient } from '@reeltor/conversation';
import { runGuardrails, trimHistory } from './guardrails';
import { resolvePersona } from './personas';
import { parseAgentTurn, turnToResponse, normalizeAgentResponse } from './response-schema';
import { resolvePreRouteCalls } from './intent-routing';
import { synthesizeFallback } from './synthesize-fallback';
import { localizeAgentResponse } from './response-localization';
import {
  AGENT_RESPONSE_JSON_SCHEMA,
  AGENT_TURN_JSON_SCHEMA,
  DEFAULT_FAILURE_RESPONSE,
  type AgentLoopResult,
  type AgentResponse,
  type PersonaConfig,
  type ToolEnvironment,
} from './types';
import type { ToolRegistry } from './tool-registry';

const MAX_TOOL_ROUNDS = 2;

export function buildSystemPrompt(
  persona: PersonaConfig,
  locale: string,
  registry: ToolRegistry,
): string {
  const base = persona.resolveSystemPrompt(locale);
  const tools = registry
    .listForPersona(persona.id)
    .filter((t) => persona.allowedTools.includes(t.name))
    .map((t) => `- ${t.name}: ${t.description}`)
    .join('\n');
  return [
    base,
    '',
    'Intent routing (call at most ONE tool per turn, then answer on the next turn):',
    [
      '- where to click / how to do X → search_operator_help, get_workflow, or navigate_to_tab',
      '- setup checklist gaps → get_setup_status',
      '- connect/pair WhatsApp → get_workflow (id=whatsapp) or get_plugin_or_integration_status',
      '- revenue/analytics/strategy → delegate_to_strategy_or_analytics (never invent metrics)',
      '- feature capability ("does Realtor do X") → search_product_knowledge (or get_feature_by_id)',
      '- workspace data (video status / lead counts / agenda) → get_recent_videos, get_lead_summary, or get_upcoming_viewings',
      '- support bug → create_support_escalation',
    ].join('\n'),
    '',
    'Allowed tools — use these EXACT names in tool_calls.name (never invent names):',
    tools,
    '',
    'After tools return, your NEXT turn MUST set tool_calls to [] and include a complete answer.',
  ].join('\n');
}

export interface AgentLoopInput {
  personaId: 'ops';
  message: string;
  locale: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  env: ToolEnvironment;
  registry: ToolRegistry;
  /** Optional LLM client. When omitted, pre-route tools + deterministic fallback answer cleanly. */
  llm?: LlmClient | null;
  fallbackLlm?: LlmClient;
  wallClockMs?: number;
  iterationTimeoutMs?: number;
}

function buildUserPayload(
  message: string,
  history: Array<{ role: 'user' | 'assistant'; content: string }>,
  toolResults: Array<{ name: string; summary: string }>,
  finalTurn = false,
): string {
  const parts: string[] = [];
  const trimmed = trimHistory(
    history.map((h) => ({ role: h.role, content: h.content })),
    12,
  );
  if (trimmed.length > 0) {
    parts.push('Recent conversation:');
    for (const h of trimmed) {
      parts.push(`${h.role.toUpperCase()}: ${h.content}`);
    }
  }
  if (toolResults.length > 0) {
    parts.push('Tool results:');
    for (const tr of toolResults) {
      parts.push(`- ${tr.name}: ${tr.summary}`);
    }
  }
  parts.push(`USER: ${message}`);
  if (finalTurn) {
    parts.push(
      'INSTRUCTION: Produce the final JSON now. Set tool_calls to []. Include answer (required), optional steps and actions grounded in tool results above.',
    );
  }
  return parts.join('\n');
}

async function callLlm(
  llm: LlmClient,
  fallback: LlmClient | undefined,
  system: string,
  user: string,
  temperature: number,
  schema: Record<string, unknown>,
): Promise<Awaited<ReturnType<LlmClient['complete']>>> {
  try {
    return await llm.complete({
      system,
      user,
      temperature,
      maxTokens: 800,
      responseSchema: schema,
    });
  } catch (primaryErr) {
    if (!fallback) throw primaryErr;
    return fallback.complete({
      system,
      user,
      temperature,
      maxTokens: 800,
      responseSchema: schema,
    });
  }
}

function hasAnswer(turn: ReturnType<typeof parseAgentTurn>): boolean {
  return Boolean(turn.answer && turn.answer.trim().length > 0);
}

function isWeakAnswer(answer: string): boolean {
  const trimmed = answer.trim().toLowerCase();
  if (trimmed.length < 12) return true;
  return trimmed.includes('could not produce an answer');
}

async function recordToolExecution(
  registry: ToolRegistry,
  name: string,
  args: Record<string, unknown>,
  env: ToolEnvironment,
  allowedTools: string[],
  toolResults: Array<{ name: string; summary: string }>,
  toolCallRecords: AgentLoopResult['toolCalls'],
  seenToolKeys: Set<string>,
): Promise<void> {
  const dedupeKey = `${name}:${JSON.stringify(args)}`;
  if (seenToolKeys.has(dedupeKey)) return;
  seenToolKeys.add(dedupeKey);

  const exec = await registry.execute(name, args, env, allowedTools);
  toolResults.push({ name, summary: exec.summary });
  toolCallRecords.push({
    name,
    arguments: args,
    summary: exec.summary,
    status: exec.status,
  });
  if (exec.status === 'ok' && exec.data) {
    toolResults.push({
      name: `${name}:data`,
      // 500 truncated a default workspace payload (5 recent videos, 5 upcoming
      // viewings) mid-JSON, so the model read broken records. 1200 clears a
      // full default payload with the per-field caps the loaders apply, while
      // still bounding one tool result.
      summary: JSON.stringify(exec.data).slice(0, 1200),
    });
  }
}

export async function runAgentLoop(input: AgentLoopInput): Promise<AgentLoopResult> {
  const started = Date.now();
  const persona = resolvePersona(input.personaId);
  const guard = runGuardrails(input.message, input.personaId);
  if (!guard.allowed) {
    const response: AgentResponse = guard.safeAnswer
      ? normalizeAgentResponse({ answer: guard.safeAnswer })
      : DEFAULT_FAILURE_RESPONSE;
    return {
      response: localizeAgentResponse(response, input.locale),
      model: 'guardrail',
      latencyMs: Date.now() - started,
      promptTokens: 0,
      completionTokens: 0,
      costUsd: 0,
      toolCalls: [],
      iterations: 0,
    };
  }

  const wallClockMs = input.wallClockMs ?? 25_000;
  const toolResults: Array<{ name: string; summary: string }> = [];
  const toolCallRecords: AgentLoopResult['toolCalls'] = [];
  const seenToolKeys = new Set<string>();
  let totalPrompt = 0;
  let totalCompletion = 0;
  let totalCost = 0;
  let model = 'unknown';
  let lastTurn = parseAgentTurn('{}');
  const systemPrompt = buildSystemPrompt(persona, input.locale, input.registry);

  for (const pre of resolvePreRouteCalls(input.personaId, input.message)) {
    await recordToolExecution(
      input.registry,
      pre.name,
      pre.args,
      input.env,
      persona.allowedTools,
      toolResults,
      toolCallRecords,
      seenToolKeys,
    );
  }

  if (!input.llm) {
    const fallback =
      synthesizeFallback(
        toolCallRecords,
        toolResults,
        input.personaId,
        input.locale,
        input.message,
      ) ??
      normalizeAgentResponse({
        answer:
          input.locale.startsWith('es')
            ? 'No hay ningún modelo de IA configurado en esta instancia. Configurá un proveedor en Ajustes → Integraciones.'
            : input.locale.startsWith('pt')
              ? 'Nenhum modelo de IA está configurado nesta instância. Configure um provedor em Configurações → Integrações.'
              : 'No AI model is configured on this instance yet. Configure an LLM provider in Settings → Integrations.',
      });
    return {
      response: localizeAgentResponse(fallback, input.locale),
      model: 'no_model_fallback',
      latencyMs: Date.now() - started,
      promptTokens: 0,
      completionTokens: 0,
      costUsd: 0,
      toolCalls: toolCallRecords,
      iterations: 0,
    };
  }

  for (let i = 0; i < MAX_TOOL_ROUNDS; i++) {
    if (Date.now() - started > wallClockMs) break;

    const llmResult = await callLlm(
      input.llm,
      input.fallbackLlm,
      systemPrompt,
      buildUserPayload(input.message, input.history, toolResults),
      persona.temperature,
      AGENT_TURN_JSON_SCHEMA,
    );
    model = llmResult.model;
    totalPrompt += llmResult.promptTokens;
    totalCompletion += llmResult.completionTokens;
    totalCost += llmResult.costUsd;

    lastTurn = parseAgentTurn(llmResult.text);
    if (hasAnswer(lastTurn)) break;
    if (!lastTurn.tool_calls?.length) break;

    for (const call of lastTurn.tool_calls) {
      if (Date.now() - started > wallClockMs) break;
      const args = (call.arguments ?? {}) as Record<string, unknown>;
      await recordToolExecution(
        input.registry,
        call.name,
        args,
        input.env,
        persona.allowedTools,
        toolResults,
        toolCallRecords,
        seenToolKeys,
      );
    }
  }

  let response: AgentResponse;
  if (hasAnswer(lastTurn)) {
    response = turnToResponse(lastTurn);
  } else if (toolResults.length > 0 || toolCallRecords.length > 0) {
    const synthSystem = `${systemPrompt}\n\nFINAL TURN: Do not call more tools. Set tool_calls to [].`;
    const synthResult = await callLlm(
      input.llm,
      input.fallbackLlm,
      synthSystem,
      buildUserPayload(input.message, input.history, toolResults, true),
      persona.temperature,
      AGENT_RESPONSE_JSON_SCHEMA,
    );
    model = synthResult.model;
    totalPrompt += synthResult.promptTokens;
    totalCompletion += synthResult.completionTokens;
    totalCost += synthResult.costUsd;
    response = normalizeAgentResponse(synthResult.text, input.message);
    if (isWeakAnswer(response.answer)) {
      const fallback = synthesizeFallback(
        toolCallRecords,
        toolResults,
        input.personaId,
        input.locale,
        input.message,
      );
      if (fallback) response = fallback;
    }
  } else {
    response = normalizeAgentResponse(lastTurn, input.message);
  }

  const actionFallback = synthesizeFallback(
    toolCallRecords,
    toolResults,
    input.personaId,
    input.locale,
    input.message,
  );
  if (
    actionFallback &&
    !response.actions.some((a) => a.kind === 'navigate' && a.href) &&
    actionFallback.actions.some((a) => a.kind === 'navigate' && a.href)
  ) {
    response = {
      ...response,
      actions: [...response.actions, ...actionFallback.actions].slice(0, 5),
    };
  }

  return {
    response: localizeAgentResponse(response, input.locale),
    model,
    latencyMs: Date.now() - started,
    promptTokens: totalPrompt,
    completionTokens: totalCompletion,
    costUsd: totalCost,
    toolCalls: toolCallRecords,
    iterations: toolCallRecords.length + 1,
  };
}

export function validateMessage(message: string, persona: PersonaConfig): string | null {
  const trimmed = message.trim();
  if (!trimmed) return 'empty';
  if (trimmed.length > persona.maxMessageLength) return 'too_long';
  return null;
}
