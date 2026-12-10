import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EN_HELP } from './en';
import { HELP_SLUGS, HELP_SURFACES, type HelpSurface } from './types';

// apps/web/src/content/help -> apps/web
const WEB_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');

/**
 * The contract this test exists to enforce: an article is only useful if the
 * agent can reach it FROM the screen that raised the question. Every surface
 * names exactly one source file that must carry an inbound link.
 */
const SURFACE_FILES: Record<HelpSurface, string> = {
  'app.whatsapp': 'src/app/[locale]/app/whatsapp/page.tsx',
  'app.listings.import': 'src/app/[locale]/app/listings/new/page.tsx',
  'app.settings.escalation': 'src/app/[locale]/app/settings/page.tsx',
  'app.inbox.conversation': 'src/app/[locale]/app/inbox/[id]/page.tsx',
};

describe('help reachability', () => {
  it('declares a file for every surface', () => {
    expect(Object.keys(SURFACE_FILES).sort()).toEqual([...HELP_SURFACES].sort());
  });

  it('every surface file exists', () => {
    for (const file of Object.values(SURFACE_FILES)) {
      expect(existsSync(resolve(WEB_ROOT, file)), `missing ${file}`).toBe(true);
    }
  });

  it('every article is linked from the surface that provokes it', () => {
    for (const slug of HELP_SLUGS) {
      const file = SURFACE_FILES[EN_HELP[slug].surface];
      const source = readFileSync(resolve(WEB_ROOT, file), 'utf8');
      expect(source, `${slug} is not referenced in ${file}`).toContain(`'${slug}'`);
      expect(
        /HelpLink|helpHref/.test(source),
        `${file} references ${slug} but renders no help link`,
      ).toBe(true);
    }
  });

  it('no two articles claim the same surface', () => {
    const used = HELP_SLUGS.map((slug) => EN_HELP[slug].surface);
    expect(new Set(used).size).toBe(used.length);
  });
});
