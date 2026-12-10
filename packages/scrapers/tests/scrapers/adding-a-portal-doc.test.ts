import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ScraperRegistry } from '../../src/scrapers/registry';

const DOC = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../../src/scrapers/ADDING-A-PORTAL.md'),
  'utf8',
);

describe('ADDING-A-PORTAL.md', () => {
  it('lists every registered source id in its portal table', () => {
    for (const source of ScraperRegistry.supportedSources()) {
      expect(DOC, `${source} is registered but missing from ADDING-A-PORTAL.md`).toContain(
        `| \`${source}\` |`,
      );
    }
  });

  it('names every file the checklist requires touching', () => {
    for (const file of [
      'registry.ts',
      'posture.ts',
      'to-import-payload.ts',
      'pin-photo-host.ts',
      'supported-portals.ts',
    ]) {
      expect(DOC).toContain(file);
    }
  });

  it('uses no em dash or en dash (repo copy rule)', () => {
    expect(DOC).not.toMatch(/[—–]/);
  });
});
