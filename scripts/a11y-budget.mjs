/**
 * Shared accessibility + performance budget definitions for CI gates.
 * Pure data + pure helpers so unit tests do not need Playwright/Lighthouse.
 */

export const VIEWPORTS = [
  { name: '320', width: 320, height: 720 },
  { name: '390', width: 390, height: 844 },
  { name: '768', width: 768, height: 1024 },
  { name: '1440', width: 1440, height: 900 },
];

export const LOCALES = ['es-AR', 'en', 'pt-BR'];

/** Launch route set exercised by the accessibility matrix. */
export const A11Y_ROUTES = [
  { id: 'home', path: (l) => `/${l}`, public: true },
  { id: 'pricing', path: (l) => `/${l}/pricing`, public: true },
  { id: 'demo-hub', path: (l) => `/${l}/demo`, public: true },
  { id: 'demo-detail', path: (l) => `/${l}/demo/demo-palermo-soho-loft`, public: true },
  { id: 'sign-in', path: (l) => `/${l}/sign-in`, public: true },
  {
    id: 'public-profile',
    path: (l) => process.env.PUBLIC_PROFILE_PATH || `/${l}/u/reeltor-demo`,
    public: true,
    skipOn404: true,
  },
  {
    id: 'public-listing',
    path: (l) =>
      process.env.PUBLIC_LISTING_PATH ||
      `/${l}/demo/demo-palermo-soho-loft`,
    public: true,
    skipOn404: true,
  },
];

export const LIGHTHOUSE_BUDGETS = {
  // Live release gates run from GitHub-hosted runners against AWS Lite with the
  // first-visit consent UI present. Keep the release budget strict enough to
  // catch material regressions, but separate from ideal lab targets.
  performance: 0.75,
  accessibility: 0.98,
  'best-practices': 0.95,
  seo: 0.95,
  lcpMs: 5000,
  cls: 0.1,
  // GitHub-hosted live Lighthouse runs against AWS Lite have a stable
  // first-visit TBT baseline in the low-to-mid 400ms range while still scoring
  // well overall. Keep this under Lighthouse's 600ms median to catch material
  // regressions without blocking healthy deploys on runner variance.
  tbtMs: 500,
  totalByteWeight: 700 * 1024, // homepage transfer budget
};

const LIGHTHOUSE_SCORE_KEYS = [
  'performance',
  'accessibility',
  'best-practices',
  'seo',
  'lcpMs',
  'cls',
  'tbtMs',
  'totalByteWeight',
];

/** Collapse an odd-sized Lighthouse sample set to per-metric medians. */
export function medianLighthouseScores(samples) {
  if (!Array.isArray(samples) || samples.length === 0 || samples.length % 2 === 0) {
    throw new Error('Lighthouse aggregation requires a non-empty odd number of samples');
  }

  const middle = Math.floor(samples.length / 2);
  return Object.fromEntries(LIGHTHOUSE_SCORE_KEYS.map((key) => {
    const values = samples
      .map((sample) => sample?.[key])
      .filter((value) => typeof value === 'number')
      .sort((left, right) => left - right);
    return [key, values.length === samples.length ? values[middle] : undefined];
  }));
}

export function evaluateLighthouseScores(scores, budgets = LIGHTHOUSE_BUDGETS) {
  const failures = [];
  for (const key of ['performance', 'accessibility', 'best-practices', 'seo']) {
    const actual = scores[key];
    const min = budgets[key];
    if (typeof actual !== 'number' || actual < min) {
      failures.push({ metric: key, actual, min, reason: 'below_budget' });
    }
  }
  if (typeof scores.lcpMs === 'number' && scores.lcpMs > budgets.lcpMs) {
    failures.push({ metric: 'lcpMs', actual: scores.lcpMs, min: budgets.lcpMs, reason: 'above_budget' });
  }
  if (typeof scores.cls === 'number' && scores.cls > budgets.cls) {
    failures.push({ metric: 'cls', actual: scores.cls, min: budgets.cls, reason: 'above_budget' });
  }
  if (typeof scores.tbtMs === 'number' && scores.tbtMs > budgets.tbtMs) {
    failures.push({ metric: 'tbtMs', actual: scores.tbtMs, min: budgets.tbtMs, reason: 'above_budget' });
  }
  if (
    typeof scores.totalByteWeight === 'number' &&
    scores.totalByteWeight > budgets.totalByteWeight
  ) {
    failures.push({
      metric: 'totalByteWeight',
      actual: scores.totalByteWeight,
      min: budgets.totalByteWeight,
      reason: 'above_budget',
    });
  }
  return { ok: failures.length === 0, failures };
}

export function summarizeAxeViolations(violations) {
  const serious = (violations ?? []).filter((v) =>
    ['critical', 'serious'].includes(v.impact),
  );
  return {
    ok: serious.length === 0,
    seriousCount: serious.length,
    serious: serious.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: (v.nodes ?? []).length,
      nodeSamples: (v.nodes ?? []).slice(0, 5).map((node) => ({
        target: node.target ?? [],
        html: typeof node.html === 'string' ? node.html.slice(0, 240) : '',
        failureSummary: typeof node.failureSummary === 'string'
          ? node.failureSummary.slice(0, 500)
          : '',
      })),
    })),
  };
}

export function buildAccessibilityReport(host, results, failures) {
  return {
    status: failures === 0 ? 'PASS' : 'FAIL',
    reason: failures === 0
      ? `all ${results.length} accessibility checks passed`
      : `${failures} of ${results.length} accessibility checks failed`,
    host,
    failures,
    cells: results.length,
    results,
  };
}

export function buildLighthouseReport(url, scores, evaluation) {
  return {
    status: evaluation.ok ? 'PASS' : 'FAIL',
    reason: evaluation.ok
      ? 'all Lighthouse budgets passed'
      : `Lighthouse budget failures: ${evaluation.failures
          .slice(0, 5)
          .map((failure) => failure.metric)
          .join(', ') || 'unknown budget failure'}`,
    url,
    scores,
    evaluation,
    budgets: LIGHTHOUSE_BUDGETS,
  };
}

export function expandRouteMatrix({
  locales = LOCALES,
  viewports = VIEWPORTS,
  routes = A11Y_ROUTES,
} = {}) {
  const cells = [];
  for (const locale of locales) {
    for (const route of routes) {
      for (const viewport of viewports) {
        cells.push({
          id: `${route.id}:${locale}:${viewport.name}`,
          locale,
          routeId: route.id,
          path: route.path(locale),
          viewport,
          public: route.public,
          skipOn404: Boolean(route.skipOn404),
        });
      }
    }
  }
  return cells;
}
