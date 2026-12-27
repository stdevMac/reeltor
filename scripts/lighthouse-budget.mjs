#!/usr/bin/env node
/**
 * Lighthouse budget gate for the public homepage.
 *
 *   HOST=https://example.com node scripts/lighthouse-budget.mjs
 *   pnpm run qa:lighthouse
 *
 * Without HOST (or with QA_LH_DRY=1), validates budget config and records
 * BLOCKED for live measurements.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import {
  buildLighthouseReport,
  evaluateLighthouseScores,
  LIGHTHOUSE_BUDGETS,
  medianLighthouseScores,
} from './a11y-budget.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(
  process.env.QA_LH_OUT || path.join(__dirname, '../docs/readiness/artifacts'),
);
const HOST = (process.env.HOST || '').replace(/\/+$/, '');
const DRY = process.env.QA_LH_DRY === '1' || !HOST;
const LOCALE = process.env.QA_LH_LOCALE || 'en';
const CONSENT_LEVEL = process.env.QA_LH_CONSENT_LEVEL || 'essential';
const HTML_LIMITED_BOT_UA =
  'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';
const EMULATED_USER_AGENT = process.env.QA_LH_USER_AGENT || HTML_LIMITED_BOT_UA;
const OUT_PATH = path.join(OUT_DIR, 'lighthouse-budget.json');
const DEFAULT_RUN_COUNT = 3;

function injectedFailure(stage) {
  return process.env.NODE_ENV === 'test' && process.env.QA_LH_TEST_FAILURE === stage;
}

function writeReport(report) {
  mkdirSync(OUT_DIR, { recursive: true });
  const complete = { generatedAt: new Date().toISOString(), ...report };
  writeFileSync(OUT_PATH, JSON.stringify(complete, null, 2));
  return complete;
}

function pickNumeric(audits, id) {
  const v = audits?.[id]?.numericValue;
  return typeof v === 'number' ? v : undefined;
}

function liveRunCount() {
  const count = Number(process.env.QA_LH_RUNS || DEFAULT_RUN_COUNT);
  if (!Number.isSafeInteger(count) || count <= 0 || count % 2 === 0) {
    throw new Error('QA_LH_RUNS must be a positive odd integer');
  }
  return count;
}

async function seedConsent({ port, url }) {
  if (!CONSENT_LEVEL) return;
  const target = await createDevtoolsTarget(port);
  const cdp = await connectCdp(target.webSocketDebuggerUrl);
  try {
    await cdp.send('Network.setUserAgentOverride', { userAgent: EMULATED_USER_AGENT });
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.navigate', { url });
    await cdp.waitFor('Page.domContentEventFired', 45_000);
    await cdp.send('Runtime.evaluate', {
      expression: `window.localStorage.setItem('cookie_consent', ${JSON.stringify(CONSENT_LEVEL)})`,
      awaitPromise: true,
    });
  } finally {
    cdp.close();
    await closeDevtoolsTarget(port, target.id);
  }
}

async function createDevtoolsTarget(port) {
  const res = await fetch(
    `http://127.0.0.1:${port}/json/new?${encodeURIComponent('about:blank')}`,
    { method: 'PUT' },
  );
  if (!res.ok) throw new Error(`failed to create Chrome target: ${res.status}`);
  return res.json();
}

async function closeDevtoolsTarget(port, id) {
  try {
    await fetch(`http://127.0.0.1:${port}/json/close/${encodeURIComponent(id)}`);
  } catch {
    // Best effort only; Lighthouse still owns the browser lifecycle.
  }
}

function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    /** @type {Map<number, { resolve(value: unknown): void, reject(reason?: unknown): void }>} */
    const pending = new Map();
    /** @type {Map<string, ((params: unknown) => void)[]>} */
    const waiters = new Map();

    const cleanup = () => {
      for (const { reject: rejectPending } of pending.values()) {
        rejectPending(new Error('CDP socket closed'));
      }
      pending.clear();
    };

    ws.addEventListener('open', () => {
      resolve({
        send(method, params = {}) {
          const id = nextId;
          nextId += 1;
          return new Promise((resolveSend, rejectSend) => {
            pending.set(id, { resolve: resolveSend, reject: rejectSend });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        waitFor(method, timeoutMs) {
          return new Promise((resolveWait, rejectWait) => {
            const timeout = setTimeout(() => {
              const list = waiters.get(method) ?? [];
              waiters.set(method, list.filter((fn) => fn !== onEvent));
              rejectWait(new Error(`timed out waiting for ${method}`));
            }, timeoutMs);
            function onEvent(params) {
              clearTimeout(timeout);
              resolveWait(params);
            }
            waiters.set(method, [...(waiters.get(method) ?? []), onEvent]);
          });
        },
        close() {
          ws.close();
        },
      });
    });
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (typeof msg.id === 'number') {
        const entry = pending.get(msg.id);
        if (!entry) return;
        pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(msg.error.message ?? 'CDP error'));
        else entry.resolve(msg.result);
        return;
      }
      if (typeof msg.method === 'string') {
        const list = waiters.get(msg.method) ?? [];
        if (list.length === 0) return;
        waiters.delete(msg.method);
        for (const fn of list) fn(msg.params);
      }
    });
    ws.addEventListener('error', reject);
    ws.addEventListener('close', cleanup);
  });
}

async function runLive() {
  if (injectedFailure('import')) throw new Error('Injected import failure');
  if (injectedFailure('browser')) throw new Error('Injected browser failure');
  const { lighthouse, chromeLauncher } = injectedFailure('audit')
    ? {}
    : {
        lighthouse: (await import('lighthouse')).default,
        chromeLauncher: await import('chrome-launcher'),
      };

  const chrome = injectedFailure('audit')
    ? { port: 0, kill: async () => {} }
    : await chromeLauncher.launch({
        chromeFlags: ['--headless', '--no-sandbox', '--force-prefers-reduced-motion'],
      });
  try {
    if (injectedFailure('audit')) throw new Error('Injected audit failure');
    const url = `${HOST}/${LOCALE}`;
    await seedConsent({ port: chrome.port, url });
    const result = await lighthouse(url, {
      port: chrome.port,
      output: 'json',
      logLevel: 'error',
      disableStorageReset: true,
      emulatedUserAgent: EMULATED_USER_AGENT,
      onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
    });
    const lhr = result.lhr;
    const scores = {
      performance: lhr.categories.performance?.score ?? 0,
      accessibility: lhr.categories.accessibility?.score ?? 0,
      'best-practices': lhr.categories['best-practices']?.score ?? 0,
      seo: lhr.categories.seo?.score ?? 0,
      lcpMs: pickNumeric(lhr.audits, 'largest-contentful-paint'),
      cls: pickNumeric(lhr.audits, 'cumulative-layout-shift'),
      tbtMs: pickNumeric(lhr.audits, 'total-blocking-time'),
      totalByteWeight: pickNumeric(lhr.audits, 'total-byte-weight'),
    };
    const evaluation = evaluateLighthouseScores(scores);
    return { url, scores, evaluation, lhr };
  } finally {
    await chrome.kill();
    if (process.env.NODE_ENV === 'test' && process.env.QA_LH_CLEANUP_MARKER) {
      writeFileSync(process.env.QA_LH_CLEANUP_MARKER, 'closed');
    }
  }
}

async function main() {
  if (DRY) {
    const report = writeReport({
      status: 'BLOCKED',
      reason: HOST ? 'QA_LH_DRY=1' : 'HOST not set — live Lighthouse not executed',
      budgets: LIGHTHOUSE_BUDGETS,
      results: {},
    });
    console.log(`[qa:lighthouse] BLOCKED — ${report.reason}`);
    console.log(`[qa:lighthouse] report=${OUT_PATH}`);
    if (process.env.QA_LH_REQUIRE_LIVE === '1') process.exitCode = 1;
    return;
  }

  const samples = [];
  const runCount = liveRunCount();
  for (let index = 0; index < runCount; index += 1) {
    console.log(`[qa:lighthouse] sample ${index + 1}/${runCount}`);
    samples.push(await runLive());
  }

  const url = samples[0].url;
  const scores = medianLighthouseScores(samples.map((sample) => sample.scores));
  const evaluation = evaluateLighthouseScores(scores);
  const report = writeReport({
    ...buildLighthouseReport(url, scores, evaluation),
    sampleCount: samples.length,
    samples: samples.map((sample) => sample.scores),
  });
  // Keep every raw run for diagnosis and the median-TBT run at the legacy path.
  for (const [index, sample] of samples.entries()) {
    writeFileSync(
      path.join(OUT_DIR, `lighthouse-lhr-${index + 1}.json`),
      JSON.stringify(sample.lhr, null, 2),
    );
  }
  const representative = samples.reduce((closest, sample) => (
    Math.abs(sample.scores.tbtMs - scores.tbtMs) <
      Math.abs(closest.scores.tbtMs - scores.tbtMs)
      ? sample
      : closest
  ));
  writeFileSync(
    path.join(OUT_DIR, 'lighthouse-lhr.json'),
    JSON.stringify(representative.lhr, null, 2),
  );
  console.log(`[qa:lighthouse] ${report.status} url=${url}`);
  console.log(JSON.stringify(scores, null, 2));
  if (!evaluation.ok) {
    console.error('[qa:lighthouse] failures', evaluation.failures);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  const reason = String(err?.message ?? err);
  writeReport({
    status: 'FAIL',
    reason,
    host: HOST || undefined,
    budgets: LIGHTHOUSE_BUDGETS,
    results: {},
  });
  console.error('[qa:lighthouse] FAIL', reason);
  process.exitCode = 1;
});
