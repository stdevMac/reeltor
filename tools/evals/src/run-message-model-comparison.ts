/**
 * No-sqlite fallback for `promptfoo eval -c promptfoo-messages-compare.yaml`.
 * It reads the same YAML config, runs the same provider path, and writes a
 * promptfoo-shaped results file so src/report.ts can compute the usual metrics.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import yaml from 'js-yaml';
import { OpenRouterClient } from '../../../packages/conversation/src/llm-client';
import { assertMessageCase } from './message-assertions';
import { runCase, type CaseVars } from './provider';

interface PromptfooConfig {
  providers: Array<{
    id: string;
    label: string;
    config: {
      model: string;
      noSchema?: boolean | string;
      requireParametersForSchema?: boolean | string;
      reasoning?: Record<string, unknown>;
      timeoutMs?: number | string;
      totalDeadlineMs?: number | string;
      maxAttempts?: number | string;
    };
  }>;
  tests: string[];
}

interface CaseRow {
  description?: string;
  vars?: CaseVars & Record<string, unknown>;
}

interface PromptfooResultRow {
  provider: { id: string; label: string };
  vars: CaseVars & Record<string, unknown>;
  response?: { output: string };
  error?: string;
}

const CONFIG_PATH = path.resolve(import.meta.dirname, '../promptfoo-messages-compare.yaml');
const OUTPUT_PATH = path.resolve(
  import.meta.dirname,
  '..',
  process.env.EVAL_OUTPUT_PATH ?? 'messages-compare-results.json',
);

function fileRefToPath(ref: string): string {
  if (!ref.startsWith('file://')) throw new Error(`Unsupported test ref: ${ref}`);
  return path.resolve(import.meta.dirname, '..', ref.slice('file://'.length));
}

function positiveInt(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Expected a positive integer, got ${String(value)}`);
  }
  return n;
}

function loadCases(config: PromptfooConfig): CaseRow[] {
  const rows: CaseRow[] = [];
  for (const ref of config.tests) {
    const cases = yaml.load(fs.readFileSync(fileRefToPath(ref), 'utf8')) as CaseRow[];
    rows.push(...cases);
  }
  const filter = process.env.EVAL_CASE_FILTER ? new RegExp(process.env.EVAL_CASE_FILTER, 'iu') : null;
  const filtered = filter
    ? rows.filter((row) => filter.test(row.description ?? String(row.vars?.buyerMessage ?? '')))
    : rows;
  const limit = Number(process.env.EVAL_CASE_LIMIT ?? '0');
  if (Number.isFinite(limit) && limit > 0) return filtered.slice(0, limit);
  return filtered;
}

async function main() {
  const key = process.env.OPENROUTER_API_KEY ?? '';
  if (key.length < 10) {
    console.error('OPENROUTER_API_KEY required for live message model comparison');
    process.exit(1);
  }

  const config = yaml.load(fs.readFileSync(CONFIG_PATH, 'utf8')) as PromptfooConfig;
  const cases = loadCases(config);
  const providerFilter = process.env.EVAL_PROVIDER_FILTER
    ? new RegExp(process.env.EVAL_PROVIDER_FILTER, 'iu')
    : null;
  const providers = providerFilter
    ? config.providers.filter(
        (provider) => providerFilter.test(provider.label) || providerFilter.test(provider.config.model),
      )
    : config.providers;
  const rows: PromptfooResultRow[] = [];
  const failures: Array<{ provider: string; description: string; reason: string }> = [];

  console.log(`Running ${cases.length} case(s) against ${providers.length} provider(s)`);

  for (const provider of providers) {
    const requireParametersForSchema =
      provider.config.requireParametersForSchema === undefined
        ? undefined
        : provider.config.requireParametersForSchema === true ||
          provider.config.requireParametersForSchema === 'true';
    const timeoutMs = positiveInt(
      process.env.EVAL_OPENROUTER_TIMEOUT_MS ?? provider.config.timeoutMs,
    );
    const totalDeadlineMs = positiveInt(
      process.env.EVAL_OPENROUTER_TOTAL_DEADLINE_MS ?? provider.config.totalDeadlineMs,
    );
    const maxAttempts = positiveInt(
      process.env.EVAL_OPENROUTER_MAX_ATTEMPTS ?? provider.config.maxAttempts,
    );
    const llm = new OpenRouterClient({
      apiKey: key,
      model: provider.config.model,
      ...(provider.config.reasoning ? { reasoning: provider.config.reasoning } : {}),
      ...(requireParametersForSchema === undefined ? {} : { requireParametersForSchema }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(totalDeadlineMs === undefined ? {} : { totalDeadlineMs }),
      ...(maxAttempts === undefined ? {} : { maxAttempts }),
    });
    for (const row of cases) {
      const vars = row.vars ?? ({} as CaseVars & Record<string, unknown>);
      const description = row.description ?? String(vars.description ?? '(unnamed)');
      process.stderr.write(`Running ${provider.label}: ${description}\n`);
      try {
        const out = await runCase(vars, llm, {
          noSchema: provider.config.noSchema === true || provider.config.noSchema === 'true',
        });
        const output = JSON.stringify(out);
        const verdict = assertMessageCase(vars, out);
        rows.push({
          provider: { id: provider.id, label: provider.label },
          vars,
          response: { output },
          ...(verdict.pass
            ? {}
            : { error: `Custom function returned false: ${verdict.reason ?? 'assertion failed'}` }),
        });
        if (!verdict.pass) {
          failures.push({
            provider: provider.label,
            description,
            reason: verdict.reason ?? 'assertion failed',
          });
        }
      } catch (err) {
        rows.push({
          provider: { id: provider.id, label: provider.label },
          vars,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  fs.writeFileSync(OUTPUT_PATH, JSON.stringify({ results: { results: rows } }, null, 2));

  const total = rows.length;
  const transportErrors = rows.filter((r) => r.error && !r.error.includes('Custom function')).length;
  const passed = total - failures.length - transportErrors;
  console.log(`\nWrote ${path.relative(process.cwd(), OUTPUT_PATH)}`);
  console.log(`Pass: ${passed}/${total}; assertion failures: ${failures.length}; transport errors: ${transportErrors}`);

  for (const provider of providers) {
    const providerRows = rows.filter((r) => r.provider.label === provider.label);
    const providerFailures = failures.filter((f) => f.provider === provider.label);
    const providerTransport = providerRows.filter(
      (r) => r.error && !r.error.includes('Custom function'),
    ).length;
    const usage = providerRows.reduce(
      (acc, row) => {
        const parsed = row.response
          ? (JSON.parse(row.response.output) as {
              meta?: {
                costUsd?: number;
                promptTokens?: number;
                completionTokens?: number;
                reasoningTokens?: number;
              };
            })
          : {};
        acc.costUsd += parsed.meta?.costUsd ?? 0;
        acc.promptTokens += parsed.meta?.promptTokens ?? 0;
        acc.completionTokens += parsed.meta?.completionTokens ?? 0;
        acc.reasoningTokens += parsed.meta?.reasoningTokens ?? 0;
        return acc;
      },
      { costUsd: 0, promptTokens: 0, completionTokens: 0, reasoningTokens: 0 },
    );
    console.log(
      `${provider.label}: ${providerRows.length - providerFailures.length - providerTransport}/${providerRows.length} pass, $${usage.costUsd.toFixed(6)}, prompt=${usage.promptTokens}, completion=${usage.completionTokens}, reasoning=${usage.reasoningTokens}`,
    );
  }

  if (failures.length > 0) {
    console.log('\nFailures:');
    for (const f of failures) {
      console.log(`  ${f.provider}: ${f.description}`);
      console.log(`    ${f.reason}`);
    }
  }

  process.exit(failures.length === 0 && transportErrors === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
