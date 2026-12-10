import { describe, expect, it } from 'vitest';
import enMessages from '../src/messages/en.json' with { type: 'json' };
import esARMessages from '../src/messages/es-AR.json' with { type: 'json' };
import ptBRMessages from '../src/messages/pt-BR.json' with { type: 'json' };

// Em dashes (U+2014) and en dashes (U+2013) are banned in user-facing copy.
// scripts/i18n-dash-sweep.mjs fixes violations; this test keeps them out.
const WHITELIST = new Set<string>([]);
const BANNED = /[–—]/;

function collectViolations(obj: unknown, prefix = ''): string[] {
  if (typeof obj === 'string') {
    return !WHITELIST.has(prefix) && BANNED.test(obj) ? [`${prefix} = ${obj}`] : [];
  }
  if (obj === null || typeof obj !== 'object') return [];
  if (Array.isArray(obj)) {
    const out: string[] = [];
    obj.forEach((value, index) => {
      const path = prefix ? `${prefix}[${index}]` : `[${index}]`;
      out.push(...collectViolations(value, path));
    });
    return out;
  }
  const out: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    out.push(...collectViolations(value, prefix ? `${prefix}.${key}` : key));
  }
  return out;
}

describe('no em/en dashes in message values', () => {
  const catalogs = [
    ['en', enMessages],
    ['es-AR', esARMessages],
    ['pt-BR', ptBRMessages],
  ] as const;

  for (const [locale, messages] of catalogs) {
    it(`${locale} contains no U+2013/U+2014 outside the whitelist`, () => {
      expect(collectViolations(messages)).toEqual([]);
    });
  }

  it('collectViolations recurses into array string values', () => {
    const fixture = {
      compare: {
        manual: {
          rows: ['ok value', 'bad — dash', 'also fine'],
        },
      },
    };
    expect(collectViolations(fixture)).toEqual([
      'compare.manual.rows[1] = bad — dash',
    ]);
  });
});
