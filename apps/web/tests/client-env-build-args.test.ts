import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Guards the open-source single-image runtime-configuration contract:
 *
 *   1. `apps/web/Dockerfile` must declare ZERO build-time `NEXT_PUBLIC_*`
 *      `ARG` or `ENV` values so one published multi-arch image serves any
 *      self-hosted domain with runtime env vars and encrypted `instance_settings`.
 *   2. Client-reachable modules may only read allowlisted optional
 *      `process.env.NEXT_PUBLIC_*` keys that degrade cleanly to built-in
 *      defaults / no-ops when unset (Sentry, basemap tiles). Server-parsed
 *      runtime keys such as `NEXT_PUBLIC_TURNSTILE_SITE_KEY` must NEVER be
 *      read literally from a client module (they stay runtime via `env.ts` /
 *      `instance_settings`).
 *   3. `deploy/docker-compose.yml` implements the consolidated 2-image
 *      architecture (`web` + `worker`, no separate `wa-runner` service) with
 *      explicit shutdown grace periods and zero `NEXT_PUBLIC_*` vars.
 */

const here = dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = resolve(here, '..');
const SRC_ROOT = join(WEB_ROOT, 'src');
const REPO_ROOT = resolve(WEB_ROOT, '../..');
const DOCKERFILE_PATH = join(WEB_ROOT, 'Dockerfile');
const DEPLOY_COMPOSE_PATH = join(REPO_ROOT, 'deploy/docker-compose.yml');

const IMPLICIT_CLIENT_ENTRYPOINTS = ['instrumentation-client.ts'];
const SOURCE_EXT = ['.ts', '.tsx'];

/**
 * Optional client-side `NEXT_PUBLIC_*` reads that safely default to no-op /
 * CARTO Voyager / localhost when absent at build time.
 */
const ALLOWED_OPTIONAL_CLIENT_PUBLIC_VARS = new Set([
  'NEXT_PUBLIC_SENTRY_DSN',
  'NEXT_PUBLIC_SENTRY_RELEASE',
  'NEXT_PUBLIC_MAP_TILE_URL',
  'NEXT_PUBLIC_MAP_TILE_ATTRIBUTION',
  'NEXT_PUBLIC_MAP_TILE_SUBDOMAINS',
  'NEXT_PUBLIC_PUBLIC_HOST',
]);

function isSourceFile(path: string): boolean {
  if (!SOURCE_EXT.some((ext) => path.endsWith(ext))) return false;
  return !/\.(test|spec)\.tsx?$/.test(path);
}

function walkSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.next') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walkSources(full, out);
    else if (isSourceFile(full)) out.push(full);
  }
  return out;
}

function stripComments(source: string): string {
  let out = '';
  let i = 0;
  let quote: string | null = null;

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (quote) {
      if (ch === '\\') {
        out += '  ';
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function hasUseClientDirective(code: string): boolean {
  return /^\s*(['"])use client\1\s*;?/.test(code);
}

function localImportSpecifiers(code: string): string[] {
  const specs: string[] = [];

  const staticRe =
    /^\s*(?:import|export)\s+(?!type\s)(?:[\s\S]*?\sfrom\s+)?['"]([^'"]+)['"]/gm;
  for (const match of code.matchAll(staticRe)) specs.push(match[1]);

  const dynamicRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const match of code.matchAll(dynamicRe)) specs.push(match[1]);

  return specs.filter((spec) => spec.startsWith('@/') || spec.startsWith('.'));
}

function resolveLocal(spec: string, fromFile: string): string | null {
  const base = spec.startsWith('@/')
    ? join(SRC_ROOT, spec.slice(2))
    : resolve(dirname(fromFile), spec);

  const candidates = [
    base,
    ...SOURCE_EXT.map((ext) => `${base}${ext}`),
    ...SOURCE_EXT.map((ext) => join(base, `index${ext}`)),
  ];

  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile() && isSourceFile(candidate)) return candidate;
    } catch {
      // Not on disk (package subpath, asset, or .json/.css import) — skip.
    }
  }
  return null;
}

const sourceCache = new Map<string, string>();
function codeOf(path: string): string {
  let cached = sourceCache.get(path);
  if (cached === undefined) {
    cached = stripComments(readFileSync(path, 'utf8'));
    sourceCache.set(path, cached);
  }
  return cached;
}

function clientReachableModules(): Set<string> {
  const all = walkSources(SRC_ROOT);
  const roots = all.filter(
    (file) =>
      hasUseClientDirective(codeOf(file)) ||
      IMPLICIT_CLIENT_ENTRYPOINTS.some((name) => file.endsWith(join('src', name))),
  );

  const seen = new Set<string>();
  const queue = [...roots];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of localImportSpecifiers(codeOf(file))) {
      const resolved = resolveLocal(spec, file);
      if (resolved && !seen.has(resolved)) queue.push(resolved);
    }
  }
  return seen;
}

function inlinedPublicEnvReads(files: Iterable<string>): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const readRe = /process\.env\.(NEXT_PUBLIC_[A-Z0-9_]+)/g;
  for (const file of files) {
    for (const match of codeOf(file).matchAll(readRe)) {
      const key = match[1];
      const rel = file.slice(REPO_ROOT.length + 1);
      const list = found.get(key);
      if (list) list.push(rel);
      else found.set(key, [rel]);
    }
  }
  return found;
}

function dockerfileArgNames(dockerfile: string): Set<string> {
  const names = new Set<string>();
  const argRe = /^\s*ARG\s+([A-Za-z_][A-Za-z0-9_]*)/gm;
  for (const match of dockerfile.matchAll(argRe)) names.add(match[1]);
  return names;
}

function dockerfileEnvAssignments(dockerfile: string): Map<string, string> {
  const logical = dockerfile
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n')
    .replace(/\\\s*\n\s*/g, ' ');

  const env = new Map<string, string>();
  for (const line of logical.split('\n')) {
    if (!/^\s*ENV\s/.test(line)) continue;
    const body = line.replace(/^\s*ENV\s+/, '');
    for (const match of body.matchAll(/([A-Za-z_][A-Za-z0-9_]*)=(\S*)/g)) {
      env.set(match[1], match[2]);
    }
  }
  return env;
}

function composeServiceBlock(compose: string, service: string): string | null {
  const lines = compose.split('\n');
  const startIdx = lines.findIndex((line) => line === `  ${service}:`);
  if (startIdx === -1) return null;

  const block: string[] = [];
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^  [a-z0-9_-]+:/.test(line) || /^[a-z]+:/.test(line)) break;
    block.push(line);
  }
  return block.join('\n');
}

function durationSeconds(raw: string): number {
  const match = raw.trim().match(/^(\d+(?:\.\d+)?)(ms|s|m|h)?$/);
  expect(match, `unparseable duration: ${raw}`).toBeTruthy();
  const [, value, unit] = match as RegExpMatchArray;
  const scale = { ms: 0.001, s: 1, m: 60, h: 3600 }[unit ?? 's'] ?? 1;
  return Number(value) * scale;
}

function stopGracePeriodSeconds(compose: string, service: string): number | null {
  const block = composeServiceBlock(compose, service);
  expect(block, `deploy/docker-compose.yml has no "${service}" service`).not.toBeNull();
  const match = (block as string).match(/^\s+stop_grace_period:\s*(\S+)/m);
  return match ? durationSeconds(match[1]) : null;
}

const dockerfile = readFileSync(DOCKERFILE_PATH, 'utf8');
const compose = readFileSync(DEPLOY_COMPOSE_PATH, 'utf8');

describe('OSS zero-build-arg NEXT_PUBLIC_* contract', () => {
  const reachable = clientReachableModules();
  const reads = inlinedPublicEnvReads(reachable);
  const args = dockerfileArgNames(dockerfile);
  const envs = dockerfileEnvAssignments(dockerfile);

  it('reaches the known client entrypoints (walker sanity check)', () => {
    expect(reachable.size).toBeGreaterThan(50);
    expect([...reachable].some((f) => f.endsWith('instrumentation-client.ts'))).toBe(true);
    expect([...reachable].some((f) => f.endsWith('lib/map-tiles.ts'))).toBe(true);
  });

  it('declares zero NEXT_PUBLIC_* build ARGs or ENVs in apps/web/Dockerfile', () => {
    const publicArgs = [...args].filter((name) => name.startsWith('NEXT_PUBLIC_'));
    const publicEnvs = [...envs.keys()].filter((name) => name.startsWith('NEXT_PUBLIC_'));

    expect(publicArgs).toEqual([]);
    expect(publicEnvs).toEqual([]);
  });

  it('only reads allowlisted optional NEXT_PUBLIC_* keys in client modules', () => {
    const unexpected = [...reads.entries()]
      .filter(([key]) => !ALLOWED_OPTIONAL_CLIENT_PUBLIC_VARS.has(key))
      .map(([key, files]) => `${key} (read in ${files.join(', ')})`);

    expect(unexpected).toEqual([]);
  });

  it('keeps runtime config (Turnstile, etc.) server-parsed via env.ts and drops SaaS keys', () => {
    for (const key of [
      'NEXT_PUBLIC_TURNSTILE_SITE_KEY',
      'NEXT_PUBLIC_CF_WEB_ANALYTICS_TOKEN',
      'NEXT_PUBLIC_PRICE_SOLO_MONTHLY',
      'NEXT_PUBLIC_PRICE_PRO_MONTHLY',
      'NEXT_PUBLIC_PRICE_SOLO_ANNUAL',
      'NEXT_PUBLIC_PRICE_PRO_ANNUAL',
      'NEXT_PUBLIC_CUSTOM_BOOKING_URL',
    ]) {
      expect(
        reads.has(key),
        `${key} must not be read literally from a client module`,
      ).toBe(false);
    }

    const envSource = readFileSync(join(SRC_ROOT, 'env.ts'), 'utf8');
    expect(envSource).toContain('schema.parse(process.env)');
  });
});

describe('deploy/docker-compose.yml consolidated topology', () => {
  it('ships consolidated web + worker services with no separate wa-runner service', () => {
    const webBlock = composeServiceBlock(compose, 'web');
    const workerBlock = composeServiceBlock(compose, 'worker');
    const waRunnerBlock = composeServiceBlock(compose, 'wa-runner');

    expect(webBlock).not.toBeNull();
    expect(workerBlock).not.toBeNull();
    expect(waRunnerBlock).toBeNull();
    expect(webBlock).not.toMatch(/^\s+NEXT_PUBLIC_/m);
    expect(workerBlock).not.toMatch(/^\s+NEXT_PUBLIC_/m);
  });

  it('declares explicit shutdown grace periods for web and worker', () => {
    const webGrace = stopGracePeriodSeconds(compose, 'web');
    const workerGrace = stopGracePeriodSeconds(compose, 'worker');

    expect(webGrace).not.toBeNull();
    expect(webGrace as number).toBeGreaterThanOrEqual(20);
    expect(workerGrace).not.toBeNull();
    expect(workerGrace as number).toBeGreaterThanOrEqual(30);
  });
});
