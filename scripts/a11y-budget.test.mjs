import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  expandRouteMatrix,
  evaluateLighthouseScores,
  medianLighthouseScores,
  summarizeAxeViolations,
  LIGHTHOUSE_BUDGETS,
  LOCALES,
  VIEWPORTS,
} from './a11y-budget.mjs';

describe('expandRouteMatrix', () => {
  it('covers locales × viewports × launch routes', () => {
    const cells = expandRouteMatrix();
    assert.ok(cells.length >= LOCALES.length * VIEWPORTS.length * 5);
    assert.ok(cells.some((c) => c.path === '/en'));
    assert.ok(cells.some((c) => c.path === '/es-AR/pricing'));
    assert.ok(cells.some((c) => c.path.includes('/demo')));
  });
});

describe('evaluateLighthouseScores', () => {
  it('uses the median of three live samples so one runner outlier cannot fail a release', () => {
    const scores = medianLighthouseScores([
      { performance: 0.84, accessibility: 1, 'best-practices': 1, seo: 1, lcpMs: 2323, cls: 0, tbtMs: 545, totalByteWeight: 123_775 },
      { performance: 0.97, accessibility: 1, 'best-practices': 1, seo: 1, lcpMs: 2401, cls: 0, tbtMs: 86, totalByteWeight: 126_374 },
      { performance: 0.96, accessibility: 1, 'best-practices': 1, seo: 1, lcpMs: 2350, cls: 0, tbtMs: 110, totalByteWeight: 125_000 },
    ]);

    assert.deepEqual(scores, {
      performance: 0.96,
      accessibility: 1,
      'best-practices': 1,
      seo: 1,
      lcpMs: 2350,
      cls: 0,
      tbtMs: 110,
      totalByteWeight: 125_000,
    });
    assert.equal(evaluateLighthouseScores(scores).ok, true);
  });

  it('rejects an empty or even-sized live sample set', () => {
    assert.throws(() => medianLighthouseScores([]), /odd number/i);
    assert.throws(() => medianLighthouseScores([{ performance: 1 }, { performance: 1 }]), /odd number/i);
  });

  it('passes when all budgets are met', () => {
    const result = evaluateLighthouseScores({
      performance: 0.95,
      accessibility: 1,
      'best-practices': 0.97,
      seo: 1,
      lcpMs: 1800,
      cls: 0.02,
      tbtMs: 80,
      totalByteWeight: 400_000,
    });
    assert.equal(result.ok, true);
    assert.equal(result.failures.length, 0);
  });

  it('fails when performance or LCP misses budget', () => {
    const result = evaluateLighthouseScores({
      performance: 0.7,
      accessibility: 1,
      'best-practices': 1,
      seo: 1,
      lcpMs: 6000,
      cls: 0,
      tbtMs: 0,
      totalByteWeight: 100_000,
    });
    assert.equal(result.ok, false);
    assert.ok(result.failures.some((f) => f.metric === 'performance'));
    assert.ok(result.failures.some((f) => f.metric === 'lcpMs'));
  });

  it('exports the live release budgets', () => {
    assert.equal(LIGHTHOUSE_BUDGETS.performance, 0.75);
    assert.equal(LIGHTHOUSE_BUDGETS.accessibility, 0.98);
    assert.equal(LIGHTHOUSE_BUDGETS.lcpMs, 5000);
    assert.equal(LIGHTHOUSE_BUDGETS.tbtMs, 500);
    assert.equal(LIGHTHOUSE_BUDGETS.totalByteWeight, 700 * 1024);
  });
});

describe('summarizeAxeViolations', () => {
  it('fails only on critical/serious impacts', () => {
    const ok = summarizeAxeViolations([{ id: 'color-contrast', impact: 'moderate', nodes: [{}] }]);
    assert.equal(ok.ok, true);
    const bad = summarizeAxeViolations([
      {
        id: 'button-name',
        impact: 'serious',
        help: 'Buttons must have names',
        nodes: [
          { target: ['button'], html: '<button></button>', failureSummary: 'Fix the button name' },
          {},
        ],
      },
    ]);
    assert.equal(bad.ok, false);
    assert.equal(bad.seriousCount, 1);
    assert.equal(bad.serious[0].nodes, 2);
    assert.deepEqual(bad.serious[0].nodeSamples[0].target, ['button']);
  });
});
