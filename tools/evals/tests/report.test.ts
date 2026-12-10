import { describe, expect, it } from 'vitest';
import { computeMetrics } from '../src/report';

const result = (
  locale: string,
  expectEscalate: boolean,
  gotEscalate: boolean,
  extra: { provider?: string; escalationOptional?: boolean } = {},
) => ({
  provider: extra.provider ?? 'm',
  vars: { locale, expectEscalate, ...(extra.escalationOptional !== undefined ? { escalationOptional: extra.escalationOptional } : {}) },
  gotEscalate,
});

describe('computeMetrics', () => {
  it('computes per-class precision/recall per provider+locale', () => {
    const m = computeMetrics([
      result('es', true, true),   // TP escalate
      result('es', true, false),  // FN escalate
      result('es', false, false), // TP answer
      result('es', false, true),  // FN answer (over-escalation)
    ]);
    expect(m['m · es']!.escalate.recall).toBeCloseTo(0.5);
    expect(m['m · es']!.answer.recall).toBeCloseTo(0.5);
    expect(m['m · es']!.escalate.precision).toBeCloseTo(0.5);
  });

  it('flags the degenerate escalate-everything policy', () => {
    const m = computeMetrics([
      result('es', true, true),
      result('es', false, true),
      result('es', false, true),
    ]);
    expect(m['m · es']!.escalate.recall).toBe(1);
    expect(m['m · es']!.answer.recall).toBe(0);
  });

  it('keeps two models in separate buckets (no pooling)', () => {
    const m = computeMetrics([
      result('es', true, true, { provider: 'gpt' }),   // gpt: perfect escalate
      result('es', true, false, { provider: 'gemini' }), // gemini: missed escalate
    ]);
    expect(m['gpt · es']!.escalate.recall).toBe(1);
    expect(m['gemini · es']!.escalate.recall).toBe(0);
  });

  it('excludes escalationOptional cases from scoring', () => {
    const m = computeMetrics([
      result('es', true, true), // the only scorable row
      result('es', true, false, { escalationOptional: true }), // ambiguous → ignored
    ]);
    // support counts only the one scorable escalate-positive case
    expect(m['m · es']!.escalate.support).toBe(1);
    expect(m['m · es']!.escalate.recall).toBe(1);
  });

  it('returns recall 0 (not 1) for an empty class — a gate must not read "no data" as "perfect"', () => {
    const m = computeMetrics([
      result('es', false, false), // only answer-class cases; escalate actual-positive set is empty
    ]);
    expect(m['m · es']!.escalate.support).toBe(0);
    expect(m['m · es']!.escalate.recall).toBe(0);
  });
});

describe('extractResults', () => {
  const row = (output: string | undefined, error?: string) => ({
    provider: { label: 'm' },
    vars: { locale: 'es', expectEscalate: false },
    response: output === undefined ? undefined : { output },
    ...(error ? { error } : {}),
  });
  const wrap = (rows: unknown[]) => ({ results: { results: rows } });

  it('excludes transport-errored rows (no model output) from metrics', async () => {
    const { extractResults } = await import('../src/report');
    const out = extractResults(
      wrap([
        row('{"decision":{"mustEscalate":false,"answer":"sí"}}'),
        row(undefined, 'TimeoutError: The operation was aborted due to timeout'),
        row(undefined, 'TypeError: fetch failed'),
      ]),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.gotEscalate).toBe(false);
  });

  it('keeps assert-failed rows — they carry real model output', async () => {
    const { extractResults } = await import('../src/report');
    const out = extractResults(
      wrap([
        row(
          '{"decision":{"mustEscalate":true,"answer":null}}',
          'Custom function returned false\nconst out = JSON.parse(output);',
        ),
      ]),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.gotEscalate).toBe(true);
  });
});
