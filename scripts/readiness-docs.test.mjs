import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const ROOT = new URL('../docs/readiness/', import.meta.url);
const read = (name) => readFile(new URL(name, ROOT), 'utf8');
const section = (doc, heading) => {
  const match = doc.match(
    new RegExp(`^## ${heading}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm'),
  );
  assert.ok(match, `missing section: ${heading}`);
  return match[1];
};

const evidenceFields = [
  'timestamp UTC',
  'environment',
  'operator',
  'releaseSha',
  'releaseManifestDigest',
  'expected',
  'actual',
  'status',
  'redactedExternalIds',
];

function assertRunbookContract(doc, { guard, safeCommand, applicableEvidence = [] }) {
  const prerequisites = section(doc, 'Exact prerequisites');
  assert.ok(prerequisites.trim(), 'prerequisites must not be empty');
  const safe = section(doc, 'Safe dry-run or list command');
  assert.ok(safe.includes(safeCommand), `missing exact safe command: ${safeCommand}`);
  const authorization = section(doc, 'Authorized state-changing action');
  assert.ok(authorization.includes(guard), `missing authorization guard ${guard}`);
  const vocabulary = section(doc, 'Result vocabulary');
  assert.match(vocabulary, /\bPASS\b[\s\S]*\bFAIL\b[\s\S]*\bBLOCKED\b/);
  const evidence = section(doc, 'Evidence template');
  for (const field of [...evidenceFields, ...applicableEvidence]) {
    assert.ok(evidence.includes(`- ${field}:`), `missing evidence field ${field}`);
  }
  const redaction = section(doc, 'Secret redaction rules');
  assert.match(redaction, /Never record.*secret|Never store.*secret/i);
}

test('billing external gate is test-mode-only, guarded, and honestly blocked without a runner', async () => {
  const doc = await read('billing-matrix.md');
  assertRunbookContract(doc, {
    guard: 'STRIPE_TEST_ALLOW=1',
    safeCommand: 'corepack pnpm -C saas -F web run test:billing',
    applicableEvidence: ['artifact paths'],
  });
  assert.match(doc, /No supported live-matrix runner exists[\s\S]*BLOCKED/);
  assert.match(doc, /Stripe test mode only/i);
});

test('async failure gate uses the supported chaos list action and CHAOS_ALLOW', async () => {
  const doc = await read('async-failure-matrix.md');
  assertRunbookContract(doc, {
    guard: 'CHAOS_ALLOW=1',
    safeCommand: 'node saas/scripts/chaos-drill.mjs --action list',
    applicableEvidence: ['artifact paths'],
  });
  assert.match(doc, /releaseSha[\s\S]*releaseManifestDigest/);
  assert.match(doc, /scaffold only[\s\S]*BLOCKED/i);
});

test('erasure gate has safe automated proof and blocks live mutation without a supported runner', async () => {
  const doc = await read('data-erasure-drill.md');
  assertRunbookContract(doc, {
    guard: 'ERASURE_DRILL_ALLOW=1',
    safeCommand: 'corepack pnpm -C saas -F web exec vitest run tests/account-deletion.test.ts',
    applicableEvidence: ['artifact paths'],
  });
  assert.match(doc, /No supported live erasure runner exists[\s\S]*BLOCKED/);
  assert.match(doc, /BLOCKED prerequisite: implement and review a staging-safe erasure CLI/);
  assert.doesNotMatch(
    doc,
    /(?:Vitest|test runner|test helpers?|fixtures?)[\s\S]{0,240}(?:staging|production) (?:DSN|DATABASE_URL)|(?:staging|production) (?:DSN|DATABASE_URL)[\s\S]{0,240}(?:Vitest|test runner|test helpers?|fixtures?)/i,
  );
});

test('restore gate exposes VERIFY_ONLY and guards the isolated restore', async () => {
  const doc = await read('backup-restore-drill.md');
  assertRunbookContract(doc, {
    guard: 'RESTORE_ALLOW=1',
    safeCommand: 'VERIFY_ONLY=1 sh saas/scripts/restore-backup.sh',
    applicableEvidence: ['artifact paths', 'RPO', 'RTO'],
  });
  assert.match(doc, /TARGET_DATABASE=reeltor_restore_/);
  assert.match(doc, /DESTRUCTIVE/i);
  const prerequisites = section(doc, 'Exact prerequisites');
  assert.match(prerequisites, /RESTORE_ENVIRONMENT/);
  assert.match(prerequisites, /staging|prod-isolated/);
  assert.match(prerequisites, /RESTORE_EXPECTED_HOST/);
  assert.match(prerequisites, /exactly match/);
  assert.match(prerequisites, /SKIP_CREATE_DB is unsupported/);
  assert.match(prerequisites, /always creates a fresh target/);
  const safe = section(doc, 'Safe dry-run or list command');
  assert.match(safe, /sh saas\/scripts\/restore-backup\.test\.sh/);
  const mutation = section(doc, 'Authorized state-changing action');
  const block = mutation.match(/```bash\n([\s\S]*?)```/);
  assert.ok(block, 'restore mutation section must contain a shell command block');
  const guard = block[1].indexOf('[ "${RESTORE_ALLOW:-}" = 1 ]');
  const invoke = block[1].indexOf('sh saas/scripts/restore-backup.sh');
  assert.ok(guard >= 0, 'restore command block must enforce RESTORE_ALLOW=1');
  assert.ok(invoke > guard, 'restore guard must execute immediately before the restore script');
  assert.match(block[1], /RESTORE_ENVIRONMENT=(staging|prod-isolated)/);
  assert.match(block[1], /RESTORE_EXPECTED_HOST/);
});

test('chaos gate lists only supported actions and guards every state change', async () => {
  const doc = await read('chaos-and-rollback.md');
  assertRunbookContract(doc, {
    guard: 'CHAOS_ALLOW=1',
    safeCommand: 'node saas/scripts/chaos-drill.mjs --action list',
    applicableEvidence: ['artifact paths', 'RTO'],
  });
  assert.match(doc, /--action pause-redis --duration-sec 30/);
  assert.match(doc, /scaffold only[\s\S]*BLOCKED/i);
});

test('soak gate is observational and binds a named operator to exact release identity', async () => {
  const doc = await read('launch-soak.md');
  assertRunbookContract(doc, {
    guard: 'Observation only; no state-changing authorization variable applies.',
    safeCommand: "curl -fsS \"$SOAK_BASE_URL/api/health\"",
    applicableEvidence: ['artifact paths', 'RPO', 'RTO'],
  });
  assert.match(doc, /named operator/i);
  assert.match(doc, /exact deployed releaseSha/i);
  assert.match(doc, /exact deployed releaseManifestDigest/i);
});

test('program ledger keeps external gates partial or blocked and never claims 10/10', async () => {
  const doc = await read('PROGRAM-LEDGER.md');
  assert.doesNotMatch(doc, /\b10\/10\b/);
  for (const gate of ['Paid funnel', 'Trust', 'Correctness', 'Operational proof']) {
    assert.match(doc, new RegExp(`${gate}[^\\n]+(?:PARTIAL|BLOCKED)`));
  }
  assert.match(
    doc,
    /(?:implementation code tasks[^\n]*progress|remediation implementation[^\n]*code-side verification[^\n]*complete)/i,
  );
  assert.match(doc, /external provider\/drill evidence[^\n]*BLOCKED/i);
});

test('the one-off prod remediation script is not committed', async () => {
  const { existsSync } = await import('node:fs');
  const path = new URL('../remediate-prod.sh', import.meta.url);
  assert.equal(
    existsSync(path),
    false,
    'saas/remediate-prod.sh is a one-off 2026-06 backfill whose own header says it must not be committed. Running it today rewrites live listing markets.',
  );
});

test('operator docs name the Sentry DSN vars the code actually reads', async () => {
  const { readFile } = await import('node:fs/promises');
  const files = ['../README.md', '../docs/deploy.md'];
  for (const rel of files) {
    const doc = await readFile(new URL(rel, import.meta.url), 'utf8');
    // No bare SENTRY_DSN= anywhere: no code reads that name.
    assert.equal(
      /(^|[^_A-Z])SENTRY_DSN\s*=/m.test(doc),
      false,
      `${rel} still tells operators to set SENTRY_DSN, which no code reads`,
    );
    for (const name of ['SENTRY_DSN_WEB', 'SENTRY_DSN_WORKER', 'SENTRY_DSN_WA_RUNNER']) {
      assert.ok(doc.includes(name), `${rel} is missing ${name}`);
    }
  }
});

test('rollback runbook exists and deploy.sh implements --rollback-to', async () => {
  const { readFile } = await import('node:fs/promises');
  const doc = await readFile(new URL('../docs/runbooks/rollback.md', import.meta.url), 'utf8');
  for (const heading of [
    '## When to roll back',
    '## Code rollback (no schema change)',
    '## Rollback after a migration',
    '## Result vocabulary',
    '## Evidence template',
  ]) {
    assert.ok(doc.includes(heading), `rollback.md missing section: ${heading}`);
  }
  assert.match(doc, /\.\/deploy\.sh --rollback-to <sha>/);
  assert.match(doc, /forward-only/i, 'must state the no-down-migration policy explicitly');

  const sh = await readFile(new URL('../deploy.sh', import.meta.url), 'utf8');
  assert.match(sh, /--rollback-to/, 'deploy.sh must accept --rollback-to');
});

test('uptime runbook names the three monitors and the SMS escalation', async () => {
  const { readFile } = await import('node:fs/promises');
  const doc = await readFile(new URL('../docs/runbooks/uptime-monitoring.md', import.meta.url), 'utf8');
  assert.match(doc, /\/api\/health/);
  assert.match(doc, /\/api\/ready/);
  assert.match(doc, /es-AR\/pricing/);
  assert.match(doc, /SMS to the operator/i);
  assert.match(doc, /node saas\/scripts\/uptime-probe\.mjs/);
});
