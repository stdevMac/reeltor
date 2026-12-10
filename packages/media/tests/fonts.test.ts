import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadOverlayFonts, resolveOverlayFonts } from '../src/fonts';

const REAL_FONTS_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'fonts',
);

describe('overlay fonts', () => {
  it('loads Inter and marketing preset TTFs as non-empty buffers', async () => {
    const fonts = await loadOverlayFonts();
    expect(fonts.regular.byteLength).toBeGreaterThan(10_000);
    expect(fonts.bold.byteLength).toBeGreaterThan(10_000);
    expect(fonts.display?.byteLength).toBeGreaterThan(10_000);
    expect(fonts.displayBold?.byteLength).toBeGreaterThan(10_000);
    expect(fonts.modern?.byteLength).toBeGreaterThan(10_000);
    expect(fonts.modernBold?.byteLength).toBeGreaterThan(10_000);
    expect(fonts.impact?.byteLength).toBeGreaterThan(10_000);
    expect(fonts.impactBold?.byteLength).toBeGreaterThan(10_000);
  });

  it('bundles license text for each added marketing font family', async () => {
    for (const fileName of [
      'OFL-ArchivoBlack.txt',
      'OFL-BarlowCondensed.txt',
      'OFL-Prata.txt',
    ]) {
      const license = await readFile(join(REAL_FONTS_DIR, fileName), 'utf8');
      expect(license).toContain('SIL OPEN FONT LICENSE');
    }
  });

  it('falls through a broken primary path to a working candidate', async () => {
    // Reproduces the prod bug: when bundled into the Next route, webpack inlines
    // import.meta.url as a build-time path (/repo/...) that does not exist at
    // runtime. Resolution must skip it and use a later candidate.
    const fonts = await resolveOverlayFonts([
      '/repo/packages/pipeline/fonts', // nonexistent at runtime (the bug)
      REAL_FONTS_DIR, // the fallback that must win
    ]);
    expect(fonts.regular.byteLength).toBeGreaterThan(10_000);
    expect(fonts.bold.byteLength).toBeGreaterThan(10_000);
    expect(fonts.display?.byteLength).toBeGreaterThan(10_000);
  });

  it('throws a descriptive error listing every attempted dir', async () => {
    await expect(
      resolveOverlayFonts(['/no/such/a', '/no/such/b']),
    ).rejects.toThrow(/\/no\/such\/a[\s\S]*\/no\/such\/b/);
  });
});
