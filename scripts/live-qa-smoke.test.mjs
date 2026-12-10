import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildRoutes,
  classifyRequest,
  evaluateRoute,
  isSignInRedirect,
  isTelemetryConsoleError,
  isTelemetryRequest,
  reportExitCode,
  runRouteSequence,
  summarizeResults,
} from './live-qa-smoke.mjs';

test('classifies Cloudflare telemetry without treating it as an app mutation', () => {
  const appOrigin = 'https://example.com';
  assert.equal(isTelemetryRequest(`${appOrigin}/cdn-cgi/rum`, { appOrigin }), true);
  assert.equal(
    classifyRequest({ url: `${appOrigin}/cdn-cgi/rum`, method: 'POST', appOrigin }),
    'telemetry',
  );
  assert.equal(isTelemetryRequest('https://static.cloudflareinsights.com/beacon.min.js', { appOrigin }), true);
  assert.equal(
    classifyRequest({ url: 'https://static.cloudflareinsights.com/beacon.min.js', method: 'POST', appOrigin }),
    'telemetry',
  );
  assert.equal(
    classifyRequest({ url: 'https://example.com/api/listings', method: 'POST' }),
    'blocked-mutation',
  );
});

test('telemetry allowlist rejects substring, suffix-host, and cross-origin RUM attacks', () => {
  const appOrigin = 'https://example.com';
  assert.equal(
    isTelemetryRequest('https://evil.test/path/static.cloudflareinsights.com/beacon.js', { appOrigin }),
    false,
  );
  assert.equal(
    isTelemetryRequest('https://static.cloudflareinsights.com.evil.test/beacon.js', { appOrigin }),
    false,
  );
  assert.equal(isTelemetryRequest('https://evil.test/cdn-cgi/rum', { appOrigin }), false);
  assert.equal(isTelemetryRequest(`${appOrigin}/cdn-cgi/rum/extra`, { appOrigin }), false);
});

test('console filtering only recognizes a resource-load error with an approved telemetry URL', () => {
  const appOrigin = 'https://example.com';
  assert.equal(
    isTelemetryConsoleError(
      'Failed to load resource: https://static.cloudflareinsights.com/beacon.min.js',
      { appOrigin },
    ),
    true,
  );
  assert.equal(
    isTelemetryConsoleError(
      'Application invariant failed while mentioning static.cloudflareinsights.com',
      { appOrigin },
    ),
    false,
  );
  assert.equal(
    isTelemetryConsoleError(
      'Failed to load resource: https://static.cloudflareinsights.com.evil.test/beacon.js',
      { appOrigin },
    ),
    false,
  );
});

test('detects locale sign-in redirects', () => {
  assert.equal(isSignInRedirect('https://example.test/es-AR/sign-in?redirect_url=%2Fes-AR%2Fapp'), true);
  assert.equal(isSignInRedirect('/en/sign-in'), true);
  assert.equal(isSignInRedirect('/es-AR/sign-up'), false);
});

test('authenticated route fails when redirected to sign-in', () => {
  const route = { id: 'app-home', class: 'authenticated', path: '/es-AR/app', expectedStatuses: [200] };
  const evaluation = evaluateRoute(route, {
    status: 200,
    finalUrl: 'https://example.test/es-AR/sign-in?redirect_url=%2Fes-AR%2Fapp',
  });
  assert.equal(evaluation.ok, false);
  assert.match(evaluation.failures.join('\n'), /sign-in/);
});

test('anonymous auth routes only allow their intended same-origin URL', () => {
  const host = 'https://example.test';
  const signIn = { id: 'sign-in', class: 'anonymous', path: '/es-AR/sign-in', allowRedirect: true, expectedStatuses: [200] };
  assert.equal(evaluateRoute(signIn, { status: 200, finalUrl: `${host}/es-AR/sign-in` }, { host }).ok, true);
  assert.equal(evaluateRoute(signIn, { status: 200, finalUrl: 'https://evil.test/es-AR/sign-in' }, { host }).ok, false);
  assert.equal(evaluateRoute(signIn, { status: 200, finalUrl: `${host}/es-AR/app` }, { host }).ok, false);
  assert.equal(evaluateRoute(signIn, { status: 200, finalUrl: `${host}/es-AR` }, { host }).ok, false);
});

test('required public route 404 is a failure', () => {
  const route = { id: 'demo-hub', class: 'anonymous', path: '/es-AR/demo', required: true, expectedStatuses: [200] };
  const evaluation = evaluateRoute(route, { status: 404, finalUrl: 'https://example.test/es-AR/demo' });
  assert.equal(evaluation.ok, false);
});

test('missing authenticated state is a structured successful skip', () => {
  const route = { id: 'app-home', class: 'authenticated', path: '/es-AR/app', expectedStatuses: [200] };
  const evaluation = evaluateRoute(route, { skipped: 'missing-storage-state' });
  assert.deepEqual(evaluation, { ok: true, failures: [], blocked: false });
});

test('constructs required demo paths and omits stale optional public defaults', () => {
  const routes = buildRoutes({ locale: 'es-AR', env: {} });
  assert.ok(routes.some((route) => route.path === '/es-AR/demo'));
  assert.ok(routes.some((route) => route.path === '/es-AR/demo/demo-palermo-soho-loft'));
  assert.equal(routes.some((route) => route.path.includes('puerto-madero')), false);
  assert.equal(routes.some((route) => route.id === 'public-profile'), false);
  assert.deepEqual(
    new Set(routes.map((route) => route.class)),
    new Set(['anonymous', 'authenticated', 'authorization']),
  );
});

test('configured public evidence routes are anonymous and required', () => {
  const routes = buildRoutes({
    locale: 'es-AR',
    env: {
      PUBLIC_PROFILE_PATH: '/es-AR/u/real-agent',
      PUBLIC_LISTING_PATH: '/es-AR/u/real-agent/listings/real-home',
      BOOKING_PATH: '/es-AR/p/real-home/book',
    },
  });
  for (const id of ['public-profile', 'public-listing', 'booking']) {
    const route = routes.find((candidate) => candidate.id === id);
    assert.equal(route.class, 'anonymous');
    assert.equal(route.required, true);
  }
});

test('missing optional live evidence makes the overall report BLOCKED unless a route fails', () => {
  const routes = buildRoutes({ locale: 'es-AR', env: {} });
  const passResults = routes.map((route) => ({
    id: route.id,
    evaluation: { ok: true, failures: [], blocked: false },
  }));
  assert.equal(summarizeResults(routes, passResults).status, 'BLOCKED');

  passResults[0].evaluation = { ok: false, failures: ['required route returned 404'], blocked: false };
  assert.equal(summarizeResults(routes, passResults).status, 'FAIL');
});

test('missing auth storage state blocks an otherwise complete evidence run', () => {
  const env = {
    PUBLIC_PROFILE_PATH: '/es-AR/u/agent',
    PUBLIC_LISTING_PATH: '/es-AR/u/agent/listings/home',
    BOOKING_PATH: '/es-AR/p/home/book',
  };
  const routes = buildRoutes({ locale: 'es-AR', env });
  const results = routes.map((route) => ({
    id: route.id,
    skipped: route.class === 'anonymous' ? undefined : 'missing-storage-state',
    evaluation: { ok: true, failures: [], blocked: false },
  }));
  const summary = summarizeResults(routes, results, env);
  assert.equal(summary.status, 'BLOCKED');
  assert.equal(summary.skipped, 4);
  assert.equal(reportExitCode(summary.status, true), 1);
});

test('summary counts failed routes separately from assertion details', () => {
  const routes = [
    { id: 'one' },
    { id: 'two' },
    { id: 'three' },
  ];
  const results = [
    { id: 'one', evaluation: { ok: false, failures: ['bad status', 'console error'] } },
    { id: 'two', evaluation: { ok: true, failures: [] } },
    { id: 'three', skipped: 'missing-storage-state', evaluation: { ok: true, failures: [] } },
  ];
  const env = Object.fromEntries(['PUBLIC_PROFILE_PATH', 'PUBLIC_LISTING_PATH', 'BOOKING_PATH'].map((key) => [key, '/configured']));
  const summary = summarizeResults(routes, results, env);
  assert.equal(summary.failed, 1);
  assert.equal(summary.failedAssertions, 2);
  assert.equal(summary.passed, 1);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.passed + summary.failed + summary.skipped, summary.total);
});

test('route sequence preserves prior results and records a bounded active-route exception', async () => {
  const routes = [{ id: 'first', class: 'anonymous' }, { id: 'boom', class: 'anonymous' }, { id: 'last', class: 'anonymous' }];
  const results = await runRouteSequence(routes, {
    contextFor: () => ({}),
    execute: async (_context, route) => {
      if (route.id === 'boom') throw new Error(`deterministic ${'x'.repeat(2_000)}`);
      return { id: route.id, evaluation: { ok: true, failures: [], blocked: false } };
    },
  });
  assert.deepEqual(results.map((result) => result.id), ['first', 'boom']);
  assert.equal(results[1].evaluation.ok, false);
  assert.match(results[1].evaluation.failures[0], /active route boom/);
  assert.ok(results[1].evaluation.failures[0].length <= 600);
});

test('BLOCKED is nonzero only when QA_SMOKE_REQUIRE_LIVE is enabled', () => {
  assert.equal(reportExitCode('BLOCKED', false), 0);
  assert.equal(reportExitCode('BLOCKED', true), 1);
  assert.equal(reportExitCode('FAIL', false), 1);
  assert.equal(reportExitCode('PASS', true), 0);
});
