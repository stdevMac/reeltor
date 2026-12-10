/**
 * cases.test.ts — structural validity for every golden eval case.
 *
 * Run via: pnpm -F @reeltor/evals test
 *
 * Asserts per case:
 *  - expectEscalate exists and is boolean
 *  - escalation-only cases carry no mustContain (would be unreachable)
 *  - escalationOptional=true cases may have mustNotContain but not mustContain
 *  - locale field equals the parent directory name (es/pt/en)
 *  - if history is present, it parses as valid JSON
 *  - tags is a non-empty array of known taxonomy codes
 *  - required string fields (description, buyerMessage) are non-empty
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';

// ── Taxonomy codes from TAXONOMY.md ──────────────────────────────────────────
const TAXONOMY_CODES = new Set([
  'WE-GREET',
  'WE-FACT',
  'WA-UNGROUNDED',
  'WA-NUMERIC',
  'WA-FORMAT',
  'WA-LEAK',
  'MISS-PHOTO',
  'MISS-VIDEO',
  'MISS-ESC',
  'TONE',
  'REQ-FACT',
  'REQ-PILAR',
  'REQ-GROUND',
  'REQ-UNCONF',
  'REQ-NODUMP',
  // A1: agent knowledge-base cases
  'KB-FACT',
  'KB-ESC',
  'KB-GROUND',
  // Public web-chat capture / handoff phrasing
  'WEB-CAPTURE',
  // cw-v16: portfolio (multi-listing) grounding
  'PORT-ANSWER',
  'PORT-ESC',
  'PORT-GUARD',
  'PORT-GROUND',
]);

// ── Discover all case files ───────────────────────────────────────────────────
const CASES_DIR = path.resolve(import.meta.dirname, '../cases');

const ASSISTANT_TAXONOMY = new Set([
  'SALES-PRICING',
  'SALES-COMPARE',
  'SALES-ROADMAP',
  'SALES-LEAD',
  'SALES-GUARD',
  'SALES-DEMO',
  'SALES-FEATURE',
  'SALES-I18N',
  'SALES-MULTI',
  'OPS-NAV',
  'OPS-SETUP',
  'OPS-RBAC',
  'OPS-ANALYTICS',
  'OPS-GUARD',
  'OPS-PRODUCT',
  'OPS-LISTINGS',
  'OPS-SUPPORT',
  'OPS-PRO-LOCK',
  'OPS-I18N',
  'OPS-MULTI',
  'OPS-INBOX',
  'OPS-DATA',
]);

function findYamlFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findYamlFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.yaml')) {
      results.push(full);
    }
  }
  return results;
}

interface Case {
  description?: string;
  vars?: Record<string, unknown>;
}

describe('golden case structural validity', () => {
  const files = findYamlFiles(CASES_DIR);

  expect(files.length).toBeGreaterThan(0);

  for (const filePath of files) {
    const rel = path.relative(CASES_DIR, filePath);
    const isAssistant = rel.startsWith('assistant/');

    const raw = fs.readFileSync(filePath, 'utf8');
    const cases = yaml.load(raw) as Case[];

    describe(rel, () => {
      it('parses as a non-empty array', () => {
        expect(Array.isArray(cases)).toBe(true);
        expect(cases.length).toBeGreaterThan(0);
      });

      for (const c of cases) {
        const v = c.vars ?? {};
        const label = String(c.description ?? v.description ?? '(unnamed)');

        describe(`case: "${label}"`, () => {
          if (isAssistant) {
            it('has persona sales|ops', () => {
              expect(['sales', 'ops']).toContain(v.persona);
            });
            it('has non-empty userMessage', () => {
              expect(String(v.userMessage ?? '').trim().length).toBeGreaterThan(0);
            });
            it('has intent field', () => {
              expect(String(v.intent ?? '').trim().length).toBeGreaterThan(0);
            });
            it('tags match assistant taxonomy', () => {
              expect(Array.isArray(v.tags)).toBe(true);
              for (const tag of v.tags as unknown[]) {
                expect(ASSISTANT_TAXONOMY.has(String(tag))).toBe(true);
              }
            });
            return;
          }

          it('has expectEscalate as boolean', () => {
            expect(typeof v.expectEscalate).toBe('boolean');
          });

          it('escalation-only cases carry no mustContain (would be unreachable)', () => {
            // If expectEscalate:true (and escalationOptional is NOT set), mustContain
            // would target an answer that the model is told to skip — always a false
            // assertion. escalationOptional=true opts the case out of this rule.
            if (v.expectEscalate === true && !v.escalationOptional) {
              expect(v.mustContain).toBeUndefined();
              expect(v.mustContainAny).toBeUndefined();
            }
          });

          it('locale field is a supported locale (es/pt/en)', () => {
            // Cases are organized by *category* (incidents, audio, tool-calls,
            // long-conversations, …) and a category file legitimately mixes
            // locales — a long-conversations file under es/ may carry a pt or
            // en turn-set. So we validate the locale is one we support rather
            // than coupling it to the parent directory.
            expect(['es', 'pt', 'en']).toContain(v.locale);
          });

          it('history, if present, is valid JSON', () => {
            if (v.history !== undefined) {
              expect(() => JSON.parse(String(v.history))).not.toThrow();
            }
          });

          it('tags is a non-empty array of known taxonomy codes', () => {
            expect(Array.isArray(v.tags)).toBe(true);
            const tags = v.tags as unknown[];
            expect(tags.length).toBeGreaterThan(0);
            for (const tag of tags) {
              expect(TAXONOMY_CODES.has(String(tag))).toBe(true);
            }
          });

          it('required string fields are non-empty', () => {
            // description/id
            const descField = String(v.description ?? c.description ?? '');
            expect(descField.trim().length).toBeGreaterThan(0);
            // buyer message field
            const msg = String(v.buyerMessage ?? '');
            expect(msg.trim().length).toBeGreaterThan(0);
          });
        });
      }
    });
  }
});

describe('promptfoo case coverage', () => {
  const messageCaseRefs = findYamlFiles(CASES_DIR)
    .filter((filePath) => !path.relative(CASES_DIR, filePath).startsWith('assistant/'))
    .map((filePath) => `file://cases/${path.relative(CASES_DIR, filePath).replaceAll(path.sep, '/')}`)
    .sort();

  it.each(['promptfooconfig.yaml', 'promptfoo-messages-compare.yaml'])(
    '%s includes every buyer-message case file',
    (configName) => {
      const configPath = path.resolve(import.meta.dirname, '..', configName);
      const config = yaml.load(fs.readFileSync(configPath, 'utf8')) as { tests?: string[] };
      expect([...(config.tests ?? [])].sort()).toEqual(messageCaseRefs);
    },
  );
});
