/**
 * Client components must not import the @reeltor/listings package barrel.
 *
 * The barrel re-exports agent/contact/services which pull @reeltor/db /
 * Postgres. Webpack then fails the production Docker build with
 * "Can't resolve 'tls' / 'fs' / 'perf_hooks'". Use client-safe subpaths:
 *   @reeltor/listings/markets
 *   @reeltor/listings/money
 *   @reeltor/listings/public-title
 *   @reeltor/listings/qualification
 *
 * Regression: rental-requirements-card.tsx → barrel → Docker build fail
 * (release run 30190428703).
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const WEB_SRC = join(__dirname, '../src');

const USE_CLIENT = /^\s*(['"])use client\1\s*;?/;
/** Value import (not `import type`) from the listings package root. */
const BARREL_VALUE_IMPORT =
  /(?:^|\n)\s*import\s+(?!type\b)[^'";]*\bfrom\s+['"]@reeltor\/listings['"]/;

function walkTsx(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (name === 'node_modules' || name === '.next') continue;
      walkTsx(full, out);
    } else if (/\.(tsx|ts|jsx|js)$/.test(name) && !name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('client components must not import @reeltor/listings barrel', () => {
  it('no use-client file value-imports the package root', () => {
    const offenders: string[] = [];
    for (const file of walkTsx(WEB_SRC)) {
      const code = readFileSync(file, 'utf8');
      if (!USE_CLIENT.test(code)) continue;
      if (BARREL_VALUE_IMPORT.test(code)) {
        offenders.push(relative(WEB_SRC, file));
      }
    }
    expect(
      offenders,
      `Client files must use @reeltor/listings/{markets,money,qualification,...} subpaths, not the barrel:\n${offenders.join('\n')}`,
    ).toEqual([]);
  });
});
