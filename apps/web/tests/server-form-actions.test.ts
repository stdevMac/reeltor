import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = resolve(__dirname, '../src');

const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter(
  (file) => file.endsWith('.tsx') && !file.includes('.test.'),
);

// Next only reports this at render time: the whole page fails to load.
describe('inline form actions in server components', () => {
  it("start with 'use server'", () => {
    const broken = files.filter((file) => {
      const source = readFileSync(join(SRC, file), 'utf8');
      if (/^\s*['"]use client['"]/.test(source)) return false;
      return /(?:form)?[aA]ction=\{(?:async )?\([^)]*\) => (?!\{\s*['"]use server['"])/.test(source);
    });
    expect(broken).toEqual([]);
  });
});

// Submitted before hydration, a form without a method puts its fields, such as
// the sign-in password, in the URL.
describe('client-handled forms', () => {
  it('never fall back to GET', () => {
    const broken = files.filter((file) =>
      (readFileSync(join(SRC, file), 'utf8').match(/<form\b[^>]*?onSubmit=/g) ?? []).some(
        (tag) => !/method="post"|action=|\{\.\.\.rest\}/.test(tag),
      ),
    );
    expect(broken).toEqual([]);
  });
});

// Without it, navigating to the same page with another query, or saving
// Settings, could hang or go blank (facebook/react#35821). Drop patches/ only
// once Next bundles a React that has the fix.
describe('the React bundled with Next', () => {
  it('keeps a wake-up that arrives during a render', () => {
    const next = dirname(createRequire(import.meta.url).resolve('next/package.json'));
    for (const build of ['development', 'production']) {
      const source = readFileSync(
        join(next, `dist/compiled/react-dom/cjs/react-dom-client.${build}.js`),
        'utf8',
      );
      expect(source).toMatch(
        /\? prepareFreshStack\(root, 0\)\s+: \(workInProgressRootPingedLanes \|= pingedLanes\)/,
      );
    }
  });
});
