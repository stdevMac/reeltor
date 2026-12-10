import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipelineAssetDirs } from './asset-paths';

export interface OverlayFonts {
  regular: Buffer;
  bold: Buffer;
  display?: Buffer;
  displayBold?: Buffer;
  modern?: Buffer;
  modernBold?: Buffer;
  impact?: Buffer;
  impactBold?: Buffer;
}

// Overlay/closing-card render with Satori, which needs the Inter TTFs as
// Buffers read from disk at runtime. The font directory must resolve across the
// worker, the webpack-bundled web route, and seed scripts — see asset-paths.ts
// for why `import.meta.url` alone is unreliable. First directory that yields
// both files wins; the result is cached. Set PIPELINE_FONTS_DIR to override.
const FONT_DIR_CANDIDATES: string[] = pipelineAssetDirs(
  'fonts',
  process.env.PIPELINE_FONTS_DIR,
);

let cached: OverlayFonts | null = null;

async function readOptionalFont(
  dir: string,
  fileName: string,
): Promise<Buffer | undefined> {
  try {
    return await readFile(join(dir, fileName));
  } catch {
    return undefined;
  }
}

async function readFromDir(dir: string): Promise<OverlayFonts> {
  const [regular, bold] = await Promise.all([
    readFile(join(dir, 'Inter-Regular.ttf')),
    readFile(join(dir, 'Inter-Bold.ttf')),
  ]);
  const [display, modern, modernBold, impact] = await Promise.all([
    readOptionalFont(dir, 'Prata-Regular.ttf'),
    readOptionalFont(dir, 'BarlowCondensed-Regular.ttf'),
    readOptionalFont(dir, 'BarlowCondensed-Bold.ttf'),
    readOptionalFont(dir, 'ArchivoBlack-Regular.ttf'),
  ]);
  return {
    regular,
    bold,
    display,
    displayBold: display,
    modern,
    modernBold,
    impact,
    impactBold: impact,
  };
}

// Exported for testing: walk the candidate dirs, first one yielding both font
// files wins. Throws with the full attempt list if none resolve.
export async function resolveOverlayFonts(
  candidates: string[] = FONT_DIR_CANDIDATES,
): Promise<OverlayFonts> {
  const errors: string[] = [];
  for (const dir of candidates) {
    try {
      return await readFromDir(dir);
    } catch (err) {
      errors.push(`  ${dir}: ${(err as Error).message}`);
    }
  }
  throw new Error(
    `Could not load overlay fonts (Inter-Regular.ttf / Inter-Bold.ttf). ` +
      `Set PIPELINE_FONTS_DIR to override. Tried:\n${errors.join('\n')}`,
  );
}

export async function loadOverlayFonts(): Promise<OverlayFonts> {
  if (cached) return cached;
  cached = await resolveOverlayFonts();
  return cached;
}
