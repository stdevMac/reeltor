import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  buildAccessibilityReport,
  buildLighthouseReport,
} from './a11y-budget.mjs';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const tempDirs = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function run(script, env = {}) {
  const out = mkdtempSync(path.join(tmpdir(), 'reeltor-qa-contract-'));
  tempDirs.push(out);
  const prefix = script === 'accessibility-matrix.mjs' ? 'QA_A11Y' : 'QA_LH';
  const result = spawnSync(process.execPath, [path.join(scriptsDir, script)], {
    env: {
      ...process.env,
      HOST: '',
      NODE_ENV: 'test',
      [`${prefix}_OUT`]: out,
      ...env,
    },
    encoding: 'utf8',
    maxBuffer: 64 * 1024,
  });
  const reportName = script === 'accessibility-matrix.mjs'
    ? 'accessibility-matrix.json'
    : 'lighthouse-budget.json';
  return {
    result,
    out,
    report: JSON.parse(readFileSync(path.join(out, reportName), 'utf8')),
  };
}

for (const [script, prefix] of [
  ['accessibility-matrix.mjs', 'QA_A11Y'],
  ['lighthouse-budget.mjs', 'QA_LH'],
]) {
  describe(script, () => {
    it('writes BLOCKED and exits zero when no live host is configured', () => {
      const { result, report } = run(script);
      assert.equal(result.status, 0);
      assert.equal(report.status, 'BLOCKED');
      assert.ok(report.reason);
      assert.ok(report.generatedAt);
    });

    it('writes BLOCKED and exits nonzero when live execution is required without a host', () => {
      const { result, report } = run(script, { [`${prefix}_REQUIRE_LIVE`]: '1' });
      assert.notEqual(result.status, 0);
      assert.equal(report.status, 'BLOCKED');
      assert.ok(report.reason);
    });

    for (const failure of ['import', 'browser', 'audit']) {
      it(`writes FAIL before exiting nonzero on ${failure} failure`, () => {
        const cleanupMarker = path.join(tmpdir(), `reeltor-${prefix}-${Date.now()}-cleanup`);
        const { result, report } = run(script, {
          HOST: 'http://127.0.0.1:9',
          [`${prefix}_TEST_FAILURE`]: failure,
          ...(failure === 'audit' ? { [`${prefix}_CLEANUP_MARKER`]: cleanupMarker } : {}),
        });
        assert.notEqual(result.status, 0);
        assert.equal(report.status, 'FAIL');
        assert.match(report.reason, new RegExp(failure, 'i'));
        assert.ok(report.generatedAt);
        if (failure === 'audit') {
          assert.equal(existsSync(cleanupMarker), true);
          assert.equal(readFileSync(cleanupMarker, 'utf8'), 'closed');
          rmSync(cleanupMarker, { force: true });
        }
      });
    }

  });
}

describe('live result report construction', () => {
  it('builds accessibility PASS and FAIL reports with reasons', () => {
    const pass = buildAccessibilityReport('http://qa.example.test', [], 0);
    const fail = buildAccessibilityReport(
      'http://qa.example.test',
      [{ ok: false, error: 'finding' }],
      1,
    );
    assert.equal(pass.status, 'PASS');
    assert.ok(pass.reason.trim());
    assert.equal(fail.status, 'FAIL');
    assert.ok(fail.reason.trim());
  });

  it('builds Lighthouse PASS and FAIL reports with reasons', () => {
    const passEvaluation = { ok: true, failures: [] };
    const failEvaluation = { ok: false, failures: [{ metric: 'performance' }] };
    const pass = buildLighthouseReport('http://qa.example.test/en', {}, passEvaluation);
    const fail = buildLighthouseReport('http://qa.example.test/en', {}, failEvaluation);
    assert.equal(pass.status, 'PASS');
    assert.ok(pass.reason.trim());
    assert.equal(fail.status, 'FAIL');
    assert.match(fail.reason, /performance/);
  });
});

describe('accessibility matrix live runner contract', () => {
  it('creates Playwright browser contexts for axe compatibility', () => {
    const script = readFileSync(path.join(scriptsDir, 'accessibility-matrix.mjs'), 'utf8');
    assert.match(script, /browser\.newContext\(\{/);
    assert.match(script, /reducedMotion:\s*'reduce'/);
    assert.match(script, /const page = await context\.newPage\(\)/);
    assert.match(script, /page\.addStyleTag\(\{/);
    assert.doesNotMatch(script, /browser\.newPage\(/);
  });
});

describe('Lighthouse live runner contract', () => {
  it('seeds consent and uses crawler metadata semantics for SEO audits', () => {
    const script = readFileSync(path.join(scriptsDir, 'lighthouse-budget.mjs'), 'utf8');
    assert.match(script, /import\s+\{\s*WebSocket\s*\}\s+from\s+'ws'/);
    assert.match(script, /localStorage\.setItem\('cookie_consent'/);
    assert.match(script, /disableStorageReset:\s*true/);
    assert.match(script, /--force-prefers-reduced-motion/);
    assert.match(script, /facebookexternalhit/);
    assert.match(script, /emulatedUserAgent:\s*EMULATED_USER_AGENT/);
    assert.match(script, /DEFAULT_RUN_COUNT\s*=\s*3/);
    assert.match(script, /medianLighthouseScores/);
  });
});
