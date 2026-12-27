#!/usr/bin/env node
/**
 * Playwright + axe accessibility matrix for launch routes.
 *
 *   HOST=https://example.com node scripts/accessibility-matrix.mjs
 *   HOST=http://localhost:3000 pnpm run qa:a11y
 *
 * Without HOST (or with QA_A11Y_DRY=1), validates the route matrix config and
 * records BLOCKED for live measurements — does not silently pass.
 *
 * Failures: critical/serious axe findings, horizontal overflow, broken visible
 * images, unnamed controls, app-origin console errors.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildAccessibilityReport,
  expandRouteMatrix,
  summarizeAxeViolations,
} from './a11y-budget.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(
  process.env.QA_A11Y_OUT || path.join(__dirname, '../docs/readiness/artifacts'),
);
const HOST = (process.env.HOST || '').replace(/\/+$/, '');
const DRY = process.env.QA_A11Y_DRY === '1' || !HOST;
const OUT_PATH = path.join(OUT_DIR, 'accessibility-matrix.json');

function injectedFailure(stage) {
  return process.env.NODE_ENV === 'test' && process.env.QA_A11Y_TEST_FAILURE === stage;
}

function writeReport(report) {
  mkdirSync(OUT_DIR, { recursive: true });
  const complete = { generatedAt: new Date().toISOString(), ...report };
  writeFileSync(OUT_PATH, JSON.stringify(complete, null, 2));
  return complete;
}

function toUrl(routePath) {
  if (/^https?:\/\//i.test(routePath)) return routePath;
  return `${HOST}${routePath.startsWith('/') ? '' : '/'}${routePath}`;
}

async function runLive() {
  if (injectedFailure('import')) throw new Error('Injected import failure');
  if (injectedFailure('browser')) throw new Error('Injected browser failure');
  const { chromium, AxeBuilder } = injectedFailure('audit')
    ? {}
    : {
        chromium: (await import('playwright')).chromium,
        AxeBuilder: (await import('@axe-core/playwright')).default,
      };

  const browser = injectedFailure('audit')
    ? { close: async () => {} }
    : await chromium.launch({ headless: true });
  try {
    if (injectedFailure('audit')) throw new Error('Injected audit failure');
    const cells = expandRouteMatrix();
    const results = [];
    let failures = 0;

    for (const cell of cells) {
      const context = await browser.newContext({
        viewport: { width: cell.viewport.width, height: cell.viewport.height },
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();
      const consoleErrors = [];
      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });

      const url = toUrl(cell.path);
      let status = 0;
      try {
        const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
        status = res?.status() ?? 0;
      } catch (err) {
        results.push({
          ...cell,
          ok: false,
          error: String(err?.message ?? err),
        });
        failures += 1;
        await context.close();
        continue;
      }

      if (cell.skipOn404 && (status === 404 || status === 0)) {
        results.push({ ...cell, ok: true, skipped: true, status });
        await context.close();
        continue;
      }

      await page.addStyleTag({
        content: `
          *, *::before, *::after {
            animation-duration: 0.001s !important;
            animation-delay: 0s !important;
            transition-duration: 0.001s !important;
            transition-delay: 0s !important;
          }
          .fade-up,
          .hero-loop,
          .reveal-card,
          .reveal-backdrop {
            opacity: 1 !important;
            transform: none !important;
          }
        `,
      });
      await page.waitForTimeout(50);

      // Horizontal overflow
      const overflow = await page.evaluate(() => {
        const doc = document.documentElement;
        return {
          scrollWidth: doc.scrollWidth,
          clientWidth: doc.clientWidth,
        };
      });
      const hasOverflow = overflow.scrollWidth > overflow.clientWidth + 1;

      // Broken visible images
      const brokenImages = await page.evaluate(() =>
        Array.from(document.images)
          .filter((img) => {
            const style = window.getComputedStyle(img);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
            return img.complete && img.naturalWidth === 0;
          })
          .map((img) => img.src),
      );

      // Unnamed controls
      const unnamed = await page.evaluate(() => {
        const controls = Array.from(
          document.querySelectorAll('button, a[href], input, select, textarea'),
        );
        return controls
          .filter((el) => {
            const style = window.getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden') return false;
            const name =
              el.getAttribute('aria-label') ||
              el.getAttribute('aria-labelledby') ||
              el.getAttribute('title') ||
              (el instanceof HTMLInputElement && el.labels?.[0]?.textContent) ||
              el.textContent;
            return !name || !String(name).trim();
          })
          .map((el) => el.outerHTML.slice(0, 120));
      });

      let axeSummary = { ok: true, seriousCount: 0, serious: [] };
      try {
        const axeResults = await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
          .analyze();
        axeSummary = summarizeAxeViolations(axeResults.violations);
      } catch (err) {
        axeSummary = {
          ok: false,
          seriousCount: 1,
          serious: [{ id: 'axe-error', impact: 'serious', help: String(err), nodes: 0 }],
        };
      }

      const appConsoleErrors = consoleErrors.filter(
        (t) => !/favicon|Download the React DevTools|third-party/i.test(t),
      );

      const ok =
        axeSummary.ok &&
        !hasOverflow &&
        brokenImages.length === 0 &&
        unnamed.length === 0 &&
        appConsoleErrors.length === 0;

      if (!ok) failures += 1;
      results.push({
        ...cell,
        ok,
        status,
        hasOverflow,
        overflow,
        brokenImages,
        unnamedCount: unnamed.length,
        unnamed: unnamed.slice(0, 5),
        axe: axeSummary,
        consoleErrors: appConsoleErrors.slice(0, 10),
      });
      await context.close();
    }

    return { results, failures, blocked: false };
  } finally {
    await browser.close();
    if (process.env.NODE_ENV === 'test' && process.env.QA_A11Y_CLEANUP_MARKER) {
      writeFileSync(process.env.QA_A11Y_CLEANUP_MARKER, 'closed');
    }
  }
}

async function main() {
  const matrix = expandRouteMatrix();

  if (DRY) {
    const report = writeReport({
      status: 'BLOCKED',
      reason: HOST
        ? 'QA_A11Y_DRY=1'
        : 'HOST not set — live Playwright/axe matrix not executed',
      cells: matrix.length,
      results: [],
    });
    console.log(`[qa:a11y] BLOCKED — ${report.reason}`);
    console.log(`[qa:a11y] matrix size=${matrix.length} report=${OUT_PATH}`);
    // Config is valid; live run blocked. Non-zero only if CI requires live.
    if (process.env.QA_A11Y_REQUIRE_LIVE === '1') {
      process.exitCode = 1;
    }
    return;
  }

  const { results, failures } = await runLive();
  const report = writeReport(buildAccessibilityReport(HOST, results, failures));
  console.log(`[qa:a11y] ${report.status} failures=${failures} report=${OUT_PATH}`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((err) => {
  const reason = String(err?.message ?? err);
  writeReport({
    status: 'FAIL',
    reason,
    host: HOST || undefined,
    failures: 1,
    cells: 0,
    results: [],
  });
  console.error('[qa:a11y] FAIL', reason);
  process.exitCode = 1;
});
