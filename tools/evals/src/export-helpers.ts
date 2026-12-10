import type { Redactor } from './redact';

/**
 * aiMeta is a free-form jsonb; only known telemetry-ish keys are exported,
 * and any string value is run through the redactor. Everything else is
 * dropped — unknown future keys must opt in here, so buyer text can never
 * leak through a blanket spread.
 */
export function safeAiMeta(
  meta: Record<string, unknown> | null,
  r: Redactor,
): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const TELEMETRY_KEYS = new Set([
    'source', 'reason', 'model', 'promptVersion', 'costUsd', 'latencyMs',
    'promptTokens', 'completionTokens', 'reasoningTokens', 'attempts',
    'fallbackUsed', 'schemaViolation', 'confidence',
  ]);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (k === 'transcript') continue; // exported as the turn text, redacted
    if (!TELEMETRY_KEYS.has(k)) continue;
    out[k] = typeof v === 'string' ? r.redact(v) : v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
