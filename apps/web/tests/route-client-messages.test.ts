import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  clientNamespacesForRoute,
  GLOBAL_CLIENT_NAMESPACES,
  type ClientRoute,
} from '@/lib/client-messages';

/**
 * A client component can only translate namespaces that a RouteMessagesProvider
 * above it ships. Miss one and visitors see raw keys such as
 * "setup.welcome.title", with nothing failing at build time.
 */
const SRC = resolve(__dirname, '../src');
const APP = join(SRC, 'app/[locale]');
const ENTRY = /^(page|layout|error|not-found|loading)\.tsx$/;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );
}

function resolveImport(spec: string, from: string): string | null {
  const base = spec.startsWith('@/')
    ? join(SRC, spec.slice(2))
    : spec.startsWith('.')
      ? resolve(dirname(from), spec)
      : null;
  if (!base) return null;
  return (
    [`${base}.tsx`, `${base}.ts`, join(base, 'index.tsx'), join(base, 'index.ts')].find(
      existsSync,
    ) ?? null
  );
}

function reachable(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen;
  seen.add(file);
  const code = readFileSync(file, 'utf8');
  for (const m of code.matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)) {
    const next = resolveImport(m[1]!, file);
    if (next) reachable(next, seen);
  }
  return seen;
}

function providedBy(file: string): string[] {
  if (!existsSync(file)) return [];
  return [
    ...readFileSync(file, 'utf8').matchAll(/<RouteMessagesProvider\s+route="(\w+)"/g),
  ].flatMap((m) => clientNamespacesForRoute(m[1] as ClientRoute));
}

function missingNamespaces(entry: string): string[] {
  const provided = new Set<string>([...GLOBAL_CLIENT_NAMESPACES, ...providedBy(entry)]);
  for (let dir = dirname(entry); dir.startsWith(APP); dir = dirname(dir)) {
    providedBy(join(dir, 'layout.tsx')).forEach((ns) => provided.add(ns));
  }
  const missing: string[] = [];
  for (const file of reachable(entry)) {
    const code = readFileSync(file, 'utf8');
    if (!/^['"]use client['"]/m.test(code)) continue;
    for (const m of code.matchAll(/useTranslations\(\s*['"](\w+)/g)) {
      if (!provided.has(m[1]!)) missing.push(`${m[1]} (${relative(SRC, file)})`);
    }
  }
  return missing;
}

describe('client messages reach the components that use them', () => {
  const entries = files(APP).filter((f) => ENTRY.test(f.split('/').pop()!));

  it.each(entries.map((f) => [relative(APP, f), f]))('%s', (_name, file) => {
    expect(missingNamespaces(file)).toEqual([]);
  });
});
