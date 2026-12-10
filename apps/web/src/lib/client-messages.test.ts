import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { getMessages, locales, type Messages } from '@reeltor/i18n';
import {
  GLOBAL_CLIENT_NAMESPACES,
  ROUTE_CLIENT_NAMESPACES,
  ROOT_CLIENT_MESSAGES_BUDGET_BYTES,
  SETUP_CLIENT_MESSAGES_BUDGET_BYTES,
  clientNamespacesForRoute,
  messagesByteSize,
  pickClientMessages,
} from './client-messages';

const en = getMessages('en') as Messages;

describe('pickClientMessages', () => {
  it('returns only requested namespaces', () => {
    const picked = pickClientMessages(en, ['setup', 'common']);
    expect(Object.keys(picked).sort()).toEqual(['common', 'setup']);
    expect(picked.setup).toEqual(en.setup);
    expect(picked.settings).toBeUndefined();
  });

  it('root global catalogue serializes under 20 KiB', () => {
    const root = pickClientMessages(en, [...GLOBAL_CLIENT_NAMESPACES]);
    const bytes = messagesByteSize(root);
    expect(bytes).toBeLessThan(ROOT_CLIENT_MESSAGES_BUDGET_BYTES);
    expect(bytes).toBeGreaterThan(0);
  });

  it('full catalogue is well above the root budget (documents the regression we fixed)', () => {
    expect(messagesByteSize(en)).toBeGreaterThan(ROOT_CLIENT_MESSAGES_BUDGET_BYTES);
  });

  it('setup route bundle includes setup and localeSwitcher within budget', () => {
    const ns = clientNamespacesForRoute('setup');
    expect(ns).toEqual(expect.arrayContaining(['common', 'setup', 'localeSwitcher']));
    const bag = pickClientMessages(en, ns);
    expect(bag.setup).toBeTruthy();
    const bytes = messagesByteSize(bag);
    expect(bytes).toBeLessThan(SETUP_CLIENT_MESSAGES_BUDGET_BYTES);
    expect(bytes).toBeGreaterThan(0);
  });

  it('setup and public route bags include locale switcher messages for every supported locale', () => {
    for (const route of ['setup', 'public'] as const) {
      const namespaces = clientNamespacesForRoute(route);
      for (const locale of locales) {
        const messages = getMessages(locale) as Messages;
        const bag = pickClientMessages(messages, namespaces);
        expect(bag.localeSwitcher, `${route}:${locale}`).toEqual(messages.localeSwitcher);
        expect(Object.keys(bag.localeSwitcher ?? {}), `${route}:${locale}`).toEqual(
          expect.arrayContaining(['label', 'current', 'switchTo']),
        );
      }
    }
  });

  it('each route declares required namespaces and serializes a finite bag', () => {
    for (const route of Object.keys(ROUTE_CLIENT_NAMESPACES) as Array<
      keyof typeof ROUTE_CLIENT_NAMESPACES
    >) {
      const ns = clientNamespacesForRoute(route);
      expect(ns.length).toBeGreaterThan(GLOBAL_CLIENT_NAMESPACES.length);
      const bag = pickClientMessages(en, ns);
      expect(Object.keys(bag).length).toBe(ns.length);
      expect(messagesByteSize(bag)).toBeGreaterThan(0);
      // Every route still includes global chrome namespaces.
      for (const g of GLOBAL_CLIENT_NAMESPACES) {
        expect(bag[g]).toBeTruthy();
      }
    }
  });

  it('setup/auth/demo/public bundles exclude heavy app-only namespaces', () => {
    for (const route of ['setup', 'auth', 'demo', 'public'] as const) {
      const bag = pickClientMessages(en, clientNamespacesForRoute(route));
      expect(bag.settings).toBeUndefined();
      expect(bag.admin).toBeUndefined();
      expect(bag.appError).toBeUndefined();
    }
  });

  it('appError ships only on the authenticated app route', () => {
    expect(ROUTE_CLIENT_NAMESPACES.app).toContain('appError');
    expect(GLOBAL_CLIENT_NAMESPACES).not.toContain('appError');
    expect(GLOBAL_CLIENT_NAMESPACES).not.toContain('notFound');
    const bag = pickClientMessages(en, clientNamespacesForRoute('app'));
    expect(bag.appError).toEqual(en.appError);
  });

  it('public and app routes include messaging namespace, and app includes imports', () => {
    expect(ROUTE_CLIENT_NAMESPACES.public).toContain('messaging');
    expect(ROUTE_CLIENT_NAMESPACES.app).toContain('messaging');
    expect(ROUTE_CLIENT_NAMESPACES.app).toContain('imports');
  });
});

/**
 * Regression sweep: every namespace an /app-route CLIENT component pulls via
 * useTranslations('<ns>') must ship in ROUTE_CLIENT_NAMESPACES.app.
 *
 * Why this exists: the 'team' namespace was added with a full set of client
 * components but never added to the app bundle, so production rendered raw
 * keys (team.members.roleLabel) and flooded the console with MISSING_MESSAGE
 * in every locale. Component unit tests CANNOT catch this class of bug: they
 * mount their own messages provider (or mock next-intl), so the missing
 * bundle namespace is only observable in the real app shell. This static
 * sweep is the guard.
 */
describe('app client components vs ROUTE_CLIENT_NAMESPACES.app (regression sweep)', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const appDir = resolve(here, '../app/[locale]/app');

  function walk(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
        out.push(full);
      }
    }
    return out;
  }

  const isClientFile = (f: string) =>
    /^\s*(['"])use client\1/m.test(readFileSync(f, 'utf8'));

  /**
   * Follow relative imports out of the app tree (e.g. billing/page.tsx pulling
   * `../../(marketing)/_components/pricing-card-grid`). Those shared client
   * components render inside the app shell, so their namespaces must ship in
   * the app bundle too — the in-app paywall shipped raw `marketing.pricing.*`
   * keys because the original sweep only looked at files physically under app/.
   */
  function resolveImport(from: string, spec: string): string | null {
    const base = spec.startsWith('@/')
      ? resolve(here, '..', spec.slice(2))
      : resolve(dirname(from), spec);
    for (const candidate of [
      `${base}.tsx`,
      `${base}.ts`,
      join(base, 'index.tsx'),
      join(base, 'index.ts'),
    ]) {
      if (existsSync(candidate)) return candidate;
    }
    return null;
  }

  const appFiles = walk(appDir);
  const reachable = new Set<string>();
  const queue = [...appFiles];
  while (queue.length) {
    const file = queue.pop()!;
    if (reachable.has(file)) continue;
    reachable.add(file);
    const src = readFileSync(file, 'utf8');
    for (const match of src.matchAll(/from\s+(['"])((?:\.{1,2}\/|@\/)[^'"]+)\1/g)) {
      const target = resolveImport(file, match[2]!);
      if (target && !reachable.has(target) && /\.tsx$/.test(target) && !/\.test\./.test(target)) {
        queue.push(target);
      }
    }
  }
  const clientFiles = [...reachable].filter(isClientFile);

  it('finds client components to sweep (glob sanity)', () => {
    expect(clientFiles.length).toBeGreaterThan(5);
  });

  it('every useTranslations namespace in an app client component ships in the app bundle', () => {
    const shipped = new Set(clientNamespacesForRoute('app'));
    const violations: string[] = [];
    for (const file of clientFiles) {
      const src = readFileSync(file, 'utf8');
      for (const match of src.matchAll(/useTranslations\(\s*(['"])([^'"]+)\1\s*\)/g)) {
        // next-intl accepts dotted sub-namespaces; the bundle ships whole
        // top-level namespaces, so only the first segment matters.
        const ns = match[2]!.split('.')[0]!;
        if (!shipped.has(ns as (typeof ROUTE_CLIENT_NAMESPACES.app)[number])) {
          violations.push(`${file.slice(resolve(here, '..').length + 1)} -> '${ns}'`);
        }
      }
      // A dynamic/non-literal namespace would evade the sweep; force it to be
      // handled explicitly here instead of silently passing.
      const totalCalls = (src.match(/useTranslations\(/g) ?? []).length;
      const literalCalls = [
        ...src.matchAll(/useTranslations\(\s*(['"])[^'"]+\1\s*\)/g),
      ].length;
      if (totalCalls !== literalCalls) {
        violations.push(
          `${file.slice(resolve(here, '..').length + 1)} -> non-literal useTranslations() call (sweep cannot verify it)`,
        );
      }
    }
    expect(violations, violations.join('\n')).toEqual([]);
  });

  it("'team' ships to the client (the original P1)", () => {
    expect(ROUTE_CLIENT_NAMESPACES.app).toContain('team');
    const bag = pickClientMessages(en, clientNamespacesForRoute('app'));
    expect(bag.team).toEqual(en.team);
  });
});
