import * as fs from 'node:fs';
import * as path from 'node:path';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';

const CASES_DIR = path.resolve(import.meta.dirname, '../marketing-cases');
const LANGS = new Set(['en-US', 'en-GB', 'es-AR', 'es-MX', 'es-ES', 'pt-BR']);
const TEMPLATES = new Set([
  'just_listed',
  'open_house',
  'price_improved',
  'just_sold',
  'brand_card',
]);

interface MarketingCase {
  description?: string;
  vars?: Record<string, unknown>;
}

describe('marketing case structural validity', () => {
  const files = fs
    .readdirSync(CASES_DIR)
    .filter((name) => name.endsWith('.yaml'))
    .map((name) => path.join(CASES_DIR, name));

  expect(files.length).toBeGreaterThan(0);

  for (const filePath of files) {
    const rel = path.relative(CASES_DIR, filePath);
    const cases = yaml.load(fs.readFileSync(filePath, 'utf8')) as MarketingCase[];

    describe(rel, () => {
      it('parses as a non-empty array', () => {
        expect(Array.isArray(cases)).toBe(true);
        expect(cases.length).toBeGreaterThan(0);
      });

      for (const c of cases) {
        const v = c.vars ?? {};
        const label = String(c.description ?? '(unnamed)');

        describe(`case: "${label}"`, () => {
          it('has a supported language and template', () => {
            expect(LANGS.has(String(v.lang))).toBe(true);
            expect(TEMPLATES.has(String(v.template))).toBe(true);
          });

          it('has at least one quality assertion', () => {
            expect(Boolean(v.mustContainAny || v.mustNotContainAny)).toBe(true);
          });
        });
      }
    });
  }
});
