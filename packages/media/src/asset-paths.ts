import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Pipeline ships static assets (the Inter fonts, the music catalog MP3s) that
// are read from disk at runtime. Locating them is surprisingly fragile because
// the same modules run in three very different execution contexts:
//
//   1. worker / local dev / seed scripts — the pipeline runs from source via
//      tsx, so `import.meta.url` is the real file URL and `<pkgRoot>/<sub>` is
//      correct.
//   2. web prod (Next standalone) — pipeline modules get webpack-bundled into
//      the API routes, and webpack INLINES `import.meta.url` as the absolute
//      *build-time* source path (e.g. `/repo/packages/pipeline/src/...`). That
//      path does not exist at runtime — the container runs from `/app`. So a
//      bare `import.meta.url`-relative path 404s in prod (this is exactly the
//      font ENOENT that broke the video-preview route).
//
// To survive all three we try a list of candidate directories and use the
// first that actually holds the file: an optional env override, then the
// package root (correct when unbundled), then cwd-relative locations the
// Dockerfile and the standalone trace populate.
export function pipelineAssetDirs(sub: string, overrideDir?: string): string[] {
  const pkgRoot = join(__dirname, '..'); // this file lives in src/, so .. == package root
  return [
    overrideDir,
    join(pkgRoot, sub),
    // The Next standalone server boots with cwd already at apps/web and ships
    // its assets at <cwd>/<sub> (e.g. apps/web/fonts). This must come before the
    // join(cwd, 'apps', 'web', sub) guess, which doubles to
    // apps/web/apps/web/fonts and never resolves in prod.
    join(process.cwd(), sub),
    join(process.cwd(), 'apps', 'web', sub),
    join(process.cwd(), 'packages', 'media', sub),
  ].filter((d): d is string => Boolean(d));
}

// Resolve `file` (e.g. 'elegant-01.mp3') within the first candidate dir for
// `sub` (e.g. 'assets/music') that contains it. Falls back to the first
// candidate path when none exist, so callers surface a sensible ENOENT on the
// real read rather than an undefined path.
export function resolvePipelineAssetFile(
  sub: string,
  file: string,
  overrideDir?: string,
): string {
  const dirs = pipelineAssetDirs(sub, overrideDir);
  let firstPath: string | undefined;
  for (const dir of dirs) {
    const p = join(dir, file);
    firstPath ??= p;
    if (existsSync(p)) return p;
  }
  return firstPath ?? join(process.cwd(), sub, file);
}
