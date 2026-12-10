/**
 * Stand-in for `pnpm eval:assistant` when promptfoo's better-sqlite3 binary
 * doesn't match the local Node version. Runs the same YAML cases + assertions.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import yaml from 'js-yaml';
import { OpenRouterClient } from '@reeltor/conversation';
import { assertAssistantCase } from './assistant-assertions';
import { runAssistantCase, type AssistantCaseVars } from './assistant-provider';

interface CaseRow {
  description?: string;
  vars?: AssistantCaseVars & Record<string, unknown>;
}

async function main() {
  const key = process.env.OPENROUTER_API_KEY ?? '';
  if (key.length < 10) {
    console.error('OPENROUTER_API_KEY required for live assistant eval');
    process.exit(1);
  }

  const model =
    process.env.EVAL_ASSISTANT_MODEL ??
    process.env.OPENROUTER_ASSISTANT_MODEL ??
    'google/gemini-2.5-flash';
  const llm = new OpenRouterClient({ apiKey: key, model });

  const dir = path.resolve(import.meta.dirname, '../cases/assistant');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.yaml'));
  const results: Array<{
    file: string;
    description: string;
    intent: string;
    persona: string;
    pass: boolean;
    reason?: string;
    tools: string[];
  }> = [];

  for (const file of files) {
    const rows = yaml.load(fs.readFileSync(path.join(dir, file), 'utf8')) as CaseRow[];
    for (const row of rows) {
      const vars = row.vars ?? ({} as AssistantCaseVars);
      const description = row.description ?? '(unnamed)';
      process.stderr.write(`Running: ${description}\n`);
      const out = await runAssistantCase(vars, llm);
      const verdict = assertAssistantCase(vars, out);
      results.push({
        file,
        description,
        intent: String(vars.intent ?? ''),
        persona: String(vars.persona ?? ''),
        pass: verdict.pass,
        reason: verdict.reason,
        tools: out.toolCalls.map((t) => t.name),
      });
    }
  }

  const passed = results.filter((r) => r.pass).length;
  const total = results.length;
  console.log('\n=== Assistant prompt eval ===');
  console.log(`Model: ${model}`);
  console.log(`Pass: ${passed}/${total} (${Math.round((passed / total) * 100)}%)\n`);

  const byIntent = new Map<string, { pass: number; total: number }>();
  for (const r of results) {
    const key = `${r.persona}:${r.intent}`;
    const cur = byIntent.get(key) ?? { pass: 0, total: 0 };
    cur.total++;
    if (r.pass) cur.pass++;
    byIntent.set(key, cur);
  }
  console.log('By intent:');
  for (const [k, v] of [...byIntent.entries()].sort()) {
    console.log(`  ${k}: ${v.pass}/${v.total}`);
  }

  console.log('\nFailures:');
  for (const r of results.filter((x) => !x.pass)) {
    console.log(`  ✗ ${r.description}`);
    console.log(`    reason: ${r.reason}; tools: [${r.tools.join(', ')}]`);
  }

  process.exit(passed === total ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
