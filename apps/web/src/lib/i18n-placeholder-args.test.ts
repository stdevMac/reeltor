import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { getMessages, type Messages } from '@reeltor/i18n';

/**
 * Static sweep: a message that contains an ICU placeholder (`{count}`,
 * `{value}`, plural/select blocks) must never be fetched with a bare
 * `t('key')`. next-intl logs a FORMATTING_ERROR and returns the key path, so
 * the UI shows `reports.noShowSample` instead of "3 viewings…". Components
 * that interpolate on the client themselves must fetch the template via
 * `t.raw('key')` or `t('key', { count: '{count}' })`.
 */

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '..');
const en = getMessages('en') as Messages;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(path);
  }
  return out;
}

function lookup(namespace: string, key: string): unknown {
  let cur: unknown = en;
  for (const part of `${namespace}.${key}`.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

const TRANSLATOR_DECL =
  /(?:const|let)\s+(\w+)\s*=\s*(?:await\s+)?(?:getTranslations\(\s*\{[^}]*?namespace:\s*'([^']+)'[^}]*\}\s*\)|useTranslations\(\s*'([^']+)'\s*\))/g;

function bareCallsWithPlaceholders(file: string): string[] {
  const src = readFileSync(file, 'utf8');
  const translators = new Map<string, string>();
  for (const m of src.matchAll(TRANSLATOR_DECL)) {
    translators.set(m[1]!, (m[2] ?? m[3])!);
  }
  const offenders: string[] = [];
  for (const [name, namespace] of translators) {
    // `name('key')` with nothing else inside the parens; `name.raw(` and
    // `name('key', {...})` deliberately do not match.
    const bareCall = new RegExp(`(?<![\\w.])${name}\\(\\s*'([^']+)'\\s*\\)`, 'g');
    for (const m of src.matchAll(bareCall)) {
      const value = lookup(namespace, m[1]!);
      if (typeof value === 'string' && /\{\w+/.test(value)) {
        const line = src.slice(0, m.index).split('\n').length;
        offenders.push(
          `${file.replace(`${srcDir}/`, '')}:${line} ${name}('${m[1]}') -> ${JSON.stringify(value)}`,
        );
      }
    }
  }
  return offenders;
}

describe('i18n placeholder messages are never fetched with a bare t(key)', () => {
  it('finds no offenders under apps/web/src', () => {
    const offenders = walk(srcDir).flatMap(bareCallsWithPlaceholders);
    expect(offenders).toEqual([]);
  });

  it('would flag a bare call to a placeholder message (sanity check)', () => {
    expect(lookup('reports', 'noShowSample')).toMatch(/\{count\}/);
    expect(lookup('reports', 'unit.seconds')).toMatch(/\{value\}/);
  });
});
