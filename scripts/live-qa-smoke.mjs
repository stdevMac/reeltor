// Read-only production smoke sweep. BLOCKED exits zero for ad-hoc evidence and
// nonzero when QA_SMOKE_REQUIRE_LIVE=1; genuine route failures always exit 1.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = path.resolve(scriptDir, '../audit-shots/live-qa-smoke');
const EVIDENCE_ENV = ['PUBLIC_PROFILE_PATH', 'PUBLIC_LISTING_PATH', 'BOOKING_PATH'];

export function normalizeHost(value = 'http://localhost:3000') {
  return String(value).trim().replace(/\/+$/, '') || 'http://localhost:3000';
}

export function buildRoutes({ locale = 'es-AR', env = process.env } = {}) {
  const prefix = `/${locale}`;
  const routes = [
    { id: 'home', class: 'anonymous', path: prefix, required: true },
    { id: 'pricing', class: 'anonymous', path: `${prefix}/pricing`, required: true },
    { id: 'sign-in', class: 'anonymous', path: `${prefix}/sign-in`, required: true, allowRedirect: true },
    { id: 'sign-up', class: 'anonymous', path: `${prefix}/sign-up`, required: true, allowRedirect: true },
    { id: 'demo-hub', class: 'anonymous', path: `${prefix}/demo`, required: true },
    {
      id: 'demo-detail',
      class: 'anonymous',
      path: `${prefix}/demo/demo-palermo-soho-loft`,
      required: true,
    },
    {
      id: 'app-home',
      class: 'authenticated',
      path: `${prefix}/app`,
      required: true,
      checks: ['command-palette', 'language-menu'],
    },
    { id: 'listings', class: 'authenticated', path: `${prefix}/app/listings`, required: true },
    { id: 'marketing', class: 'authenticated', path: `${prefix}/app/marketing`, required: true },
    {
      id: 'admin-denied',
      class: 'authorization',
      path: `${prefix}/app/admin`,
      expectedStatuses: [404],
      required: true,
    },
  ];
  const configured = [
    ['public-profile', 'PUBLIC_PROFILE_PATH'],
    ['public-listing', 'PUBLIC_LISTING_PATH'],
    ['booking', 'BOOKING_PATH'],
  ];
  for (const [id, name] of configured) {
    const value = env[name]?.trim();
    if (value) routes.push({ id, class: 'anonymous', path: value, required: true, checks: id === 'booking' ? ['booking'] : [] });
  }
  return routes.map((route) => ({ expectedStatuses: [200], ...route }));
}

export function isTelemetryRequest(value, { appOrigin } = {}) {
  try {
    const url = new URL(String(value));
    if (url.hostname === 'static.cloudflareinsights.com') return true;
    return Boolean(appOrigin && url.origin === appOrigin && url.pathname === '/cdn-cgi/rum');
  } catch {
    return false;
  }
}

export function isTelemetryConsoleError(message, { appOrigin } = {}) {
  const text = String(message);
  if (!/failed to load resource/i.test(text)) return false;
  const urls = text.match(/https?:\/\/[^\s)\]}>'"]+/gi) ?? [];
  return urls.some((url) => isTelemetryRequest(url, { appOrigin }));
}

export function classifyRequest({ url, method, appOrigin }) {
  if (isTelemetryRequest(url, { appOrigin })) return 'telemetry';
  return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(method).toUpperCase())
    ? 'blocked-mutation'
    : 'allowed';
}

export function isSignInRedirect(value) {
  try {
    return /^\/[A-Za-z]{2}(?:-[A-Za-z]{2})?\/sign-in\/?$/.test(
      new URL(value, 'https://placeholder.invalid').pathname,
    );
  } catch {
    return false;
  }
}

function sameRequestedUrl(route, finalUrl, host) {
  try {
    const requested = new URL(route.path, `${host}/`);
    const final = new URL(finalUrl, `${host}/`);
    return requested.origin === final.origin && requested.pathname === final.pathname && requested.search === final.search;
  } catch {
    return false;
  }
}

export function evaluateRoute(route, result, { host = 'https://placeholder.invalid' } = {}) {
  if (result.skipped === 'missing-storage-state') return { ok: true, failures: [], blocked: false };
  const failures = [];
  if (result.navigationError) failures.push(`navigation error: ${result.navigationError}`);
  if (!route.expectedStatuses.includes(result.status)) {
    failures.push(`unexpected status ${result.status}; expected ${route.expectedStatuses.join(', ')}`);
  }
  if (route.class !== 'anonymous' && isSignInRedirect(result.finalUrl)) {
    failures.push(`authenticated check redirected to sign-in: ${result.finalUrl}`);
  } else if (result.finalUrl && !sameRequestedUrl(route, result.finalUrl, host)) {
    failures.push(`final URL drifted to ${result.finalUrl}`);
  }
  for (const key of ['blockedMutatingRequests', 'consoleErrors', 'failedRequests', 'brokenImages', 'unnamedControls']) {
    if (result[key]?.length) failures.push(`${key}: ${JSON.stringify(result[key].slice(0, 8))}`);
  }
  if (result.commandPalette && !result.commandPalette.opened) failures.push('command palette trigger not found/opened');
  if (result.commandPalette?.error) failures.push(`command palette error: ${result.commandPalette.error}`);
  if (result.commandPalette?.opened && !result.commandPalette.acceptedQuery) failures.push('command palette did not accept a query');
  if (result.commandPalette?.acceptedQuery && result.commandPalette.resultCount === 0) failures.push('command palette returned no results');
  if (result.languageMenu?.error) failures.push(`language menu error: ${result.languageMenu.error}`);
  if (result.languageMenu && result.languageMenu.localeItems < 3) failures.push(`language menu missing locale items (${result.languageMenu.localeItems})`);
  if (result.booking && result.booking.slots === 0) failures.push('no visible booking slots');
  if (result.booking && result.booking.submitInitiallyDisabled !== true) failures.push('booking submit should start disabled');
  return { ok: failures.length === 0, failures, blocked: false };
}

export function summarizeResults(routes, results, env = process.env) {
  const failures = results.flatMap((result) =>
    result.evaluation.ok ? [] : result.evaluation.failures.map((reason) => `${result.id}: ${reason}`),
  );
  const missingEvidence = EVIDENCE_ENV.filter((name) => !env[name]?.trim());
  const skipped = results.filter((result) => result.skipped).length;
  const failed = results.filter((result) => !result.skipped && !result.evaluation.ok).length;
  const missingStorageState = results.filter((result) => result.skipped === 'missing-storage-state').map((result) => result.id);
  const passed = results.filter((result) => !result.skipped && result.evaluation.ok).length;
  const status = failed ? 'FAIL' : missingEvidence.length || missingStorageState.length ? 'BLOCKED' : 'PASS';
  const reason = failures.length
    ? `${failed} route(s) failed with ${failures.length} smoke assertion(s)`
    : missingEvidence.length || missingStorageState.length
      ? [
          missingEvidence.length ? `Required evidence variables absent: ${missingEvidence.join(', ')}` : null,
          missingStorageState.length ? `Missing storage state for: ${missingStorageState.join(', ')}` : null,
        ].filter(Boolean).join('; ')
      : 'All configured smoke routes passed';
  return { status, reason, total: results.length, passed, skipped, failed, failedAssertions: failures.length, missingEvidence, missingStorageState, failures };
}

export function reportExitCode(status, requireLive) {
  return status === 'FAIL' || (status === 'BLOCKED' && requireLive) ? 1 : 0;
}

function fullUrl(host, routePath) {
  return /^https?:\/\//i.test(routePath) ? routePath : new URL(routePath, `${host}/`).href;
}

async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(750);
}

async function inspectPage(page) {
  return page.evaluate(() => {
    const text = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim();
    const hasText = (value) => Boolean(value && value.trim());
    const referencedText = (ids) => ids.split(/\s+/).some((id) => hasText(document.getElementById(id)?.textContent || ''));
    const hidden = (el) => el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true' || Boolean(el.closest('[hidden], [aria-hidden="true"], [inert]'));
    const named = (el) => {
      if (hasText(el.getAttribute('aria-label') || '')) return true;
      const labelledBy = el.getAttribute('aria-labelledby');
      if (labelledBy && referencedText(labelledBy)) return true;
      if (hasText(el.getAttribute('title') || '')) return true;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
        if (el.labels?.length) return true;
        if (hasText(el.placeholder || '')) return true;
      }
      return Boolean(text(el) || el.querySelector?.('img[alt]:not([alt=""])') || hasText(el.querySelector?.('svg title')?.textContent || ''));
    };
    return {
      title: document.title,
      h1: Array.from(document.querySelectorAll('h1')).map(text),
      brokenImages: Array.from(document.images).filter((img) => img.complete && img.naturalWidth === 0).map((img) => img.currentSrc || img.src).filter(Boolean),
      unnamedControls: Array.from(document.querySelectorAll('button, a[href], input, textarea, select')).filter((el) => !hidden(el)).filter((el) => !(el instanceof HTMLInputElement && el.type === 'hidden')).filter((el) => !named(el)).map((el) => ({ tag: el.tagName.toLowerCase(), href: el.getAttribute('href'), testId: el.getAttribute('data-testid') })),
    };
  });
}

async function exerciseCommandPalette(page) {
  const result = { opened: false, acceptedQuery: false, resultCount: 0, error: null };
  const trigger = page.getByTestId('command-palette-trigger');
  if (!(await trigger.count())) return result;
  try {
    await trigger.click(); result.opened = true;
    const input = page.locator('[cmdk-input], [role="combobox"], input[type="search"], input').first();
    if (!(await input.count())) { result.error = 'command palette opened without a fillable input'; return result; }
    await input.fill('video'); result.acceptedQuery = true;
    result.resultCount = await page.locator('[role="option"], [cmdk-item], a[href*="/app/videos"], a[href*="?tab=video"]').count();
  } catch (error) { result.error = String(error); }
  finally { await page.keyboard.press('Escape').catch(() => {}); }
  return result;
}

async function exerciseLanguageMenu(page) {
  const result = { opened: false, localeItems: 0, error: null };
  const trigger = page.getByRole('button', { name: /idioma|language|língua|change/i }).first();
  if (!(await trigger.count())) return result;
  try { await trigger.click(); result.opened = true; result.localeItems = await page.locator('[role="menuitemradio"], [data-locale], a[href^="/en"], a[href^="/es-AR"], a[href^="/pt-BR"]').count(); }
  catch (error) { result.error = String(error); }
  finally { await page.keyboard.press('Escape').catch(() => {}); }
  return result;
}

async function inspectBooking(page) {
  const slots = await page.locator('button').filter({ hasText: /\d{1,2}:\d{2}/ }).count();
  const submit = page.getByRole('button', { name: /^(Request viewing|Pedir visita|Solicitar visita)$/i }).last();
  return { slots, submitInitiallyDisabled: (await submit.count()) ? await submit.isDisabled() : null };
}

function skippedResult(route, reason) {
  return { id: route.id, class: route.class, path: route.path, skipped: reason, skipReason: reason, evaluation: { ok: true, failures: [], blocked: false } };
}

function boundedError(error, limit = 500) {
  const value = String(error);
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

export async function runRouteSequence(routes, { contextFor, execute }) {
  const results = [];
  for (const route of routes) {
    try {
      const context = contextFor(route.class);
      if (!context) {
        results.push(skippedResult(route, 'missing-storage-state'));
        continue;
      }
      results.push(await execute(context, route));
    } catch (error) {
      const failure = `active route ${route.id} failed unexpectedly: ${boundedError(error)}`;
      results.push({
        id: route.id,
        class: route.class,
        path: route.path,
        exception: boundedError(error),
        evaluation: { ok: false, failures: [failure], blocked: false },
      });
      break;
    }
  }
  return results;
}

async function runRoute(context, route, { host, outDir }) {
  const page = await context.newPage();
  const result = { id: route.id, class: route.class, path: route.path, url: fullUrl(host, route.path), status: 0, finalUrl: '', navigationError: null, consoleErrors: [], blockedMutatingRequests: [], failedRequests: [], brokenImages: [], unnamedControls: [], screenshot: path.join(outDir, `${route.id}.png`) };
  const origin = new URL(host).origin;
  await page.route('**/*', async (handler) => {
    const request = handler.request();
    const classification = classifyRequest({ url: request.url(), method: request.method(), appOrigin: origin });
    if (classification === 'blocked-mutation') {
      result.blockedMutatingRequests.push({ method: request.method(), url: request.url(), resourceType: request.resourceType(), appOrigin: new URL(request.url()).origin === origin });
      return handler.abort('blockedbyclient');
    }
    return handler.continue();
  });
  page.on('console', (message) => { if (message.type() === 'error' && !isTelemetryConsoleError(message.text(), { appOrigin: origin })) result.consoleErrors.push(message.text()); });
  page.on('pageerror', (error) => result.consoleErrors.push(String(error)));
  page.on('response', (response) => {
    if (response.status() < 400 || isTelemetryRequest(response.url(), { appOrigin: origin })) return;
    let url; try { url = new URL(response.url()); } catch { return; }
    if (url.origin !== origin || url.pathname.endsWith('/favicon.ico')) return;
    const request = response.request();
    const isMainDocument = request.isNavigationRequest() && request.resourceType() === 'document' && request.frame() === page.mainFrame();
    if (!(isMainDocument && route.expectedStatuses.includes(response.status()))) result.failedRequests.push({ status: response.status(), url: response.url(), resourceType: request.resourceType() });
  });
  try {
    let response;
    try { response = await page.goto(result.url, { waitUntil: 'domcontentloaded', timeout: 30000 }); await settle(page); }
    catch (error) { result.navigationError = String(error); }
    result.status = response?.status() ?? 0;
    result.finalUrl = response?.url() ?? page.url();
    Object.assign(result, await inspectPage(page).catch((error) => { result.consoleErrors.push(String(error)); return {}; }));
    if (route.checks?.includes('command-palette')) result.commandPalette = await exerciseCommandPalette(page);
    if (route.checks?.includes('language-menu')) result.languageMenu = await exerciseLanguageMenu(page);
    if (route.checks?.includes('booking')) result.booking = await inspectBooking(page);
    await page.screenshot({ path: result.screenshot, fullPage: true }).catch((error) => result.consoleErrors.push(`screenshot failed: ${error}`));
    result.evaluation = evaluateRoute(route, result, { host });
    return result;
  } finally {
    try { await page.close(); }
    catch (error) {
      const failure = `active route ${route.id} cleanup failed unexpectedly: ${boundedError(error)}`;
      result.exception = boundedError(error);
      result.evaluation = result.evaluation ?? { ok: false, failures: [], blocked: false };
      result.evaluation.ok = false;
      result.evaluation.failures.push(failure);
    }
  }
}

async function runMain() {
  const host = normalizeHost(process.env.HOST);
  const outDir = path.resolve(process.env.QA_SMOKE_OUT?.trim() || process.env.OUT?.trim() || DEFAULT_OUT);
  const routes = buildRoutes({ locale: process.env.QA_LOCALE?.trim() || 'es-AR', env: process.env });
  mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch();
  const contexts = new Map();
  let results = [];
  const cleanupFailures = [];
  try {
    contexts.set('anonymous', await browser.newContext({ viewport: { width: 1440, height: 900 } }));
    for (const [routeClass, envName] of [['authenticated', 'QA_STORAGE_STATE'], ['authorization', 'QA_NON_ADMIN_STORAGE_STATE']]) {
      const storageState = process.env[envName]?.trim();
      if (storageState && !existsSync(storageState)) contexts.set(routeClass, new Error(`${envName} does not exist: ${storageState}`));
      else if (storageState) {
        try { contexts.set(routeClass, await browser.newContext({ viewport: { width: 1440, height: 900 }, storageState })); }
        catch (error) { contexts.set(routeClass, error); }
      }
    }
    results = await runRouteSequence(routes, {
      contextFor: (routeClass) => {
        const context = contexts.get(routeClass);
        if (context instanceof Error) throw context;
        return context;
      },
      execute: (context, route) => runRoute(context, route, { host, outDir }),
    });
    for (const result of results) {
      console.log(`${result.id.padEnd(16)} ${result.skipped ? 'SKIP' : String(result.status ?? 'ERR').padEnd(4)} ${result.evaluation.ok ? 'OK' : 'FAIL'}`);
    }
  } finally {
    for (const context of [...contexts.values()].filter((value) => !(value instanceof Error))) {
      try { await context.close(); }
      catch (error) { cleanupFailures.push(`browser context cleanup failed: ${boundedError(error)}`); }
    }
    try { await browser.close(); }
    catch (error) { cleanupFailures.push(`browser cleanup failed: ${boundedError(error)}`); }
  }
  if (cleanupFailures.length) {
    results.push({
      id: 'cleanup',
      class: 'runner',
      path: null,
      exception: cleanupFailures.join('; '),
      evaluation: { ok: false, failures: cleanupFailures, blocked: false },
    });
  }
  const summary = summarizeResults(routes, results, process.env);
  const report = { status: summary.status, reason: summary.reason, generatedAt: new Date().toISOString(), host, routes: results, summary };
  const reportPath = path.join(outDir, 'live-qa-smoke.json');
  writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`\n${summary.status}: ${summary.reason}\nReport: ${reportPath}`);
  process.exitCode = reportExitCode(summary.status, process.env.QA_SMOKE_REQUIRE_LIVE === '1');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  runMain().catch((error) => {
    const host = normalizeHost(process.env.HOST);
    const outDir = path.resolve(process.env.QA_SMOKE_OUT?.trim() || process.env.OUT?.trim() || DEFAULT_OUT);
    mkdirSync(outDir, { recursive: true });
    const reason = `Smoke runner failed: ${String(error)}`;
    const report = {
      status: 'FAIL',
      reason,
      generatedAt: new Date().toISOString(),
      host,
      routes: [],
      summary: { status: 'FAIL', reason, total: 0, passed: 0, skipped: 0, failed: 1, failedAssertions: 1, missingEvidence: [], missingStorageState: [], failures: [reason] },
    };
    writeFileSync(path.join(outDir, 'live-qa-smoke.json'), JSON.stringify(report, null, 2));
    console.error(error);
    process.exitCode = 1;
  });
}
