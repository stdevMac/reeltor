/**
 * S2 hardening: LLM spend-cap env knobs (OPS_ASSISTANT_*, CONCIERGE_*) are read
 * directly from process.env at their call sites, so zod's `.positive()` guard in
 * env.ts never runs. A misconfigured value must degrade to the documented
 * default, never to a lockout: a cap of NaN (e.g. "0.5usd") makes every
 * `total + estimate <= cap` comparison false (blocks every turn), and a cap of 0
 * 429s every request. Parse defensively and fall back to the default unless the
 * value is a finite number strictly greater than zero.
 */
export function positiveNumberOr(raw: string | undefined | null, fallback: number): number {
  if (raw == null || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}
