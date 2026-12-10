/**
 * Per-class precision/recall per locale. The router is binary classification
 * (escalate vs answer) — plain accuracy hides the live failure mode
 * (escalate-recall 1.0 / answer-recall 0). CLI: reads a promptfoo results.json,
 * prints the confusion summary, exits 1 when below baseline floors.
 */
import { readFileSync } from 'node:fs';

export interface CaseResult {
  /** promptfoo provider label, e.g. "gemini-2.5-flash". */
  provider: string;
  vars: { locale: string; expectEscalate: boolean | string; escalationOptional?: boolean | string };
  gotEscalate: boolean;
}

interface ClassMetrics { precision: number; recall: number; support: number }
/** Keyed by "<provider> · <locale>" — pooling models would let a regression in
 *  the shipping model hide behind the other model's score. */
export type Metrics = Record<string, { escalate: ClassMetrics; answer: ClassMetrics }>;

const key = (provider: string, locale: string): string => `${provider} · ${locale}`;

export function computeMetrics(results: CaseResult[]): Metrics {
  const out: Metrics = {};
  // Exclude ambiguous cases (escalate OR deflect both acceptable): scoring them
  // against a fixed expectEscalate label pollutes both precision and recall.
  const scorable = results.filter((r) => String(r.vars.escalationOptional) !== 'true');
  const groups = [...new Set(scorable.map((r) => key(r.provider, r.vars.locale)))];
  for (const g of groups) {
    const rows = scorable.filter((r) => key(r.provider, r.vars.locale) === g);
    const cls = (positive: boolean): ClassMetrics => {
      const actualPos = rows.filter((r) => (String(r.vars.expectEscalate) === 'true') === positive);
      const predictedPos = rows.filter((r) => r.gotEscalate === positive);
      const tp = actualPos.filter((r) => r.gotEscalate === positive).length;
      return {
        // Empty set → 0, NOT 1: for a regression GATE, "no data for this class"
        // must never read as "perfect" (which would silently pass a model that
        // stopped escalating/answering entirely).
        recall: actualPos.length ? tp / actualPos.length : 0,
        precision: predictedPos.length ? tp / predictedPos.length : 0,
        support: actualPos.length,
      };
    };
    out[g] = { escalate: cls(true), answer: cls(false) };
  }
  return out;
}

export function extractResults(promptfooJson: unknown): CaseResult[] {
  const allRows = (promptfooJson as {
    results: {
      results: Array<{
        provider?: { label?: string; id?: string };
        vars: CaseResult['vars'];
        response?: { output?: string };
        error?: string;
      }>;
    };
  }).results.results;
  // Transport-level errors (OpenRouter timeout, fetch failed) are missing
  // data, not model behavior — counting them as "escalated" lets a flaky
  // network fail the recall gate on the small pt/en buckets. Assert failures
  // are NOT excluded: promptfoo puts the thrown "Custom function returned
  // false" text in .error too, but those rows carry real model output.
  const rows = allRows.filter(
    (r) => !r.error || r.error.includes('Custom function'),
  );
  const excluded = allRows.length - rows.length;
  if (excluded > 0) {
    console.error(
      `report: excluded ${excluded} transport-errored row(s) from metrics (no model output)`,
    );
  }
  return rows.map((r) => {
    let gotEscalate = true;
    try {
      const out = JSON.parse(r.response?.output ?? '{}') as {
        malformed?: boolean;
        decision?: { mustEscalate?: boolean; answer?: string | null };
      };
      gotEscalate = Boolean(out.malformed) ||
        Boolean(out.decision?.mustEscalate) ||
        out.decision?.answer == null;
    } catch {
      /* keep gotEscalate = true */
    }
    return { provider: r.provider?.label ?? r.provider?.id ?? 'unknown', vars: r.vars, gotEscalate };
  });
}

// ── CLI ──
if (process.argv[1]?.endsWith('report.ts')) {
  const resultsPath = process.argv[2] ?? 'results.json';
  const baselinePath = process.argv[3] ?? 'baseline.json';
  const metrics = computeMetrics(extractResults(JSON.parse(readFileSync(resultsPath, 'utf8'))));
  console.log(JSON.stringify(metrics, null, 2));
  let baseline: Metrics | null = null;
  try {
    baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Metrics;
  } catch {
    console.log(`no ${baselinePath} — skipping gate (record one with: cp <metrics output> ${baselinePath})`);
  }
  if (baseline) {
    // Live model output is non-deterministic; a strict `<` on raw recall would
    // flake a green PR on a single flipped case. Allow a small tolerance band -
    // a real regression moves recall by more than one borderline case.
    const TOLERANCE = Number(process.env.EVAL_GATE_TOLERANCE ?? '0.03');
    // A sampled gate run has small per-group support, where a single flipped
    // borderline case moves recall by 0.2. Report those groups but never fail on
    // them: a flaky gate that blocks merges gets disabled, which is worse than
    // no gate. The full PR suite has the support to gate hard.
    const MIN_SUPPORT = Number(process.env.EVAL_GATE_MIN_SUPPORT ?? '0');
    const failures: string[] = [];
    for (const [grp, b] of Object.entries(baseline)) {
      const m = metrics[grp];
      if (!m) continue;
      if (m.answer.support < MIN_SUPPORT || m.escalate.support < MIN_SUPPORT) {
        console.error(`report: ${grp} below min support (${MIN_SUPPORT}) - reported, not gated`);
        continue;
      }
      if (m.answer.recall < b.answer.recall - TOLERANCE)
        failures.push(`${grp}: answer-recall ${m.answer.recall.toFixed(3)} < baseline ${b.answer.recall.toFixed(3)} (-${TOLERANCE})`);
      if (m.escalate.recall < b.escalate.recall - TOLERANCE)
        failures.push(`${grp}: escalate-recall ${m.escalate.recall.toFixed(3)} < baseline ${b.escalate.recall.toFixed(3)} (-${TOLERANCE})`);
    }
    if (failures.length > 0) {
      console.error(`EVAL GATE FAILED:\n${failures.join('\n')}`);
      process.exit(1);
    }
  }
  console.log('eval gate: PASS');
}
