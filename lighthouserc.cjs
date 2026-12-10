/**
 * Lighthouse CI config (optional companion to scripts/lighthouse-budget.mjs).
 * Budgets mirror saas/scripts/a11y-budget.mjs LIGHTHOUSE_BUDGETS.
 */
module.exports = {
  ci: {
    collect: {
      url: [
        process.env.HOST
          ? `${process.env.HOST.replace(/\/+$/, '')}/en`
          : 'http://localhost:3000/en',
      ],
      numberOfRuns: 1,
      settings: {
        onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
      },
    },
    assert: {
      assertions: {
        'categories:performance': ['error', { minScore: 0.9 }],
        'categories:accessibility': ['error', { minScore: 0.98 }],
        'categories:best-practices': ['error', { minScore: 0.95 }],
        'categories:seo': ['error', { minScore: 0.95 }],
        'largest-contentful-paint': ['error', { maxNumericValue: 2500 }],
        'cumulative-layout-shift': ['error', { maxNumericValue: 0.1 }],
        'total-blocking-time': ['error', { maxNumericValue: 200 }],
        'total-byte-weight': ['error', { maxNumericValue: 600 * 1024 }],
      },
    },
    upload: {
      target: 'filesystem',
      outputDir: './docs/readiness/artifacts/lighthouse-ci',
    },
  },
};
