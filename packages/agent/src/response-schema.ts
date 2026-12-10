import { z } from 'zod';
import {
  AgentActionSchema,
  AgentResponseSchema,
  AgentTurnSchema,
  type AgentResponse,
  type AgentTurn,
} from './types';

const ALLOWED_ACTION_KINDS = new Set(['navigate', 'external', 'handoff', 'contact']);

function coerceString(v: unknown, max = 4000): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!t) return null;
  return t.slice(0, max);
}

function coerceStringArray(v: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    const s = coerceString(item, maxLen);
    if (s) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizeAction(raw: Record<string, unknown>): z.infer<typeof AgentActionSchema> | null {
  const label = coerceString(raw.label, 80);
  if (!label) return null;
  const kindRaw = coerceString(raw.kind, 40) ?? coerceString(raw.type, 40) ?? 'navigate';
  const kind = ALLOWED_ACTION_KINDS.has(kindRaw) ? kindRaw : 'navigate';
  const href =
    coerceString(raw.href, 500) ??
    coerceString(raw.url, 500) ??
    (kind === 'navigate' ? '/' : null);
  const disabled = raw.disabled === true;
  const disabled_reason =
    raw.disabled_reason === null || raw.disabled_reason === undefined
      ? null
      : coerceString(raw.disabled_reason, 200);
  return {
    label,
    href: href ?? null,
    kind: kind as 'navigate' | 'external' | 'handoff' | 'contact',
    disabled,
    disabled_reason,
  };
}

function normalizeWorkflow(raw: unknown): AgentResponse['workflow'] {
  if (!raw || typeof raw !== 'object') return undefined;
  const w = raw as Record<string, unknown>;
  const id = coerceString(w.id, 80);
  const step_index = typeof w.step_index === 'number' ? w.step_index : Number(w.step_index);
  const step_total = typeof w.step_total === 'number' ? w.step_total : Number(w.step_total);
  if (!id || !Number.isFinite(step_index) || !Number.isFinite(step_total)) return undefined;
  return {
    id,
    step_index: Math.max(0, Math.min(20, Math.floor(step_index))),
    step_total: Math.max(1, Math.min(20, Math.floor(step_total))),
  };
}

/** Parse model JSON (or prose wrapper) into a validated AgentResponse. */
export function normalizeAgentResponse(raw: unknown, userMessage?: string): AgentResponse {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        parsed = JSON.parse(jsonMatch[0]) as unknown;
      } catch {
        parsed = { answer: trimmed };
      }
    } else {
      parsed = { answer: trimmed };
    }
  }

  if (!parsed || typeof parsed !== 'object') {
    parsed = { answer: coerceString(raw, 4000) ?? 'Sorry, I could not parse that response.' };
  }

  const obj = parsed as Record<string, unknown>;
  let answer = coerceString(obj.answer, 4000);
  if (!answer && typeof obj.reply === 'string') answer = coerceString(obj.reply, 4000);
  if (!answer && typeof obj.message === 'string') answer = coerceString(obj.message, 4000);
  if (!answer) answer = 'Sorry, I could not produce an answer.';
  if (userMessage && answer.trim() === userMessage.trim()) {
    answer = 'Could you tell me a bit more about what you are trying to do?';
  }

  const steps = coerceStringArray(obj.steps, 5, 200);
  const follow_ups = coerceStringArray(obj.follow_ups ?? obj.followUps, 5, 120);
  const actionsRaw = Array.isArray(obj.actions) ? obj.actions : [];
  const actions = actionsRaw
    .map((a) => (a && typeof a === 'object' ? normalizeAction(a as Record<string, unknown>) : null))
    .filter((a): a is NonNullable<typeof a> => a !== null)
    .slice(0, 5);
  const workflow = normalizeWorkflow(obj.workflow);

  const candidate = {
    answer,
    steps,
    actions,
    follow_ups,
    workflow,
  };
  const result = AgentResponseSchema.safeParse(candidate);
  if (result.success) return result.data;
  return {
    answer: candidate.answer,
    steps: candidate.steps,
    actions: candidate.actions,
    follow_ups: candidate.follow_ups,
  };
}

export function parseAgentTurn(raw: string): AgentTurn {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.trim());
  } catch {
    return { tool_calls: [], answer: raw.trim() };
  }
  const result = AgentTurnSchema.safeParse(parsed);
  if (result.success) return result.data;
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    return {
      tool_calls: [],
      answer: coerceString(obj.answer, 4000) ?? coerceString(obj.reply, 4000),
    };
  }
  return { tool_calls: [], answer: raw.trim() };
}

export function turnToResponse(turn: AgentTurn): AgentResponse {
  return normalizeAgentResponse({
    answer: turn.answer,
    steps: turn.steps,
    actions: turn.actions,
    follow_ups: turn.follow_ups,
    workflow: turn.workflow,
  });
}
