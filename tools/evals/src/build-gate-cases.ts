/**
 * Deterministic sampler for the CHEAP push-to-main eval gate.
 *
 * The full suite (promptfooconfig.yaml, ~120 cases x 2 providers) stays on
 * pull_request. This builds a small, stable, all-three-locale subset for the
 * push gate so a direct merge to main can never ship an unevaluated prompt.
 *
 * DETERMINISM: cases are bucketed by (locale, family) and taken in file order,
 * never shuffled. A green gate run is exactly reproducible, and adding a case to
 * a family does not silently rotate which cases are gated.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

export interface GateCase {
  description?: string;
  vars: Record<string, unknown> & { locale?: string; tags?: unknown[] };
}

/** Cases taken per (locale, family) bucket. */
export const GATE_PER_BUCKET = 3;

/**
 * Families that are ALWAYS taken in full: the newest behaviour has no live
 * track record, so sampling it would mean shipping it on faith all over again.
 */
const ALWAYS_FULL = new Set(['portfolio']);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CASES_DIR = path.resolve(HERE, '../cases');

function familyOf(file: string): string {
  return path.basename(file, '.yaml');
}

export function buildGateCases(): GateCase[] {
  const out: GateCase[] = [];
  for (const locale of ['es', 'pt', 'en']) {
    const dir = path.join(CASES_DIR, locale);
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.yaml')).sort()) {
      const cases = (yaml.load(fs.readFileSync(path.join(dir, file), 'utf8')) ??
        []) as GateCase[];
      // Assistant cases live under cases/assistant and use a different schema;
      // they are gated by the assistant harness, not this one.
      const concierge = cases.filter((c) => c.vars?.expectEscalate !== undefined);
      const family = familyOf(file);
      const take = ALWAYS_FULL.has(family) ? concierge.length : GATE_PER_BUCKET;
      out.push(...concierge.slice(0, take));
    }
  }
  return out;
}

// ── CLI: write the sampled set for promptfoo to consume ──
const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry.endsWith('build-gate-cases.ts') || entry.endsWith('build-gate-cases.js')) {
  const target = process.argv[2] ?? 'gate-cases.yaml';
  const cases = buildGateCases();
  fs.writeFileSync(target, yaml.dump(cases), 'utf8');
  console.log(`gate: wrote ${cases.length} case(s) to ${target}`);
}
