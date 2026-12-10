import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pipelineAssetDirs } from './asset-paths';

describe('pipelineAssetDirs', () => {
  afterEach(() => vi.restoreAllMocks());

  it('includes the cwd-relative dir when the web standalone runs from apps/web', () => {
    // Regression: the Next standalone server boots with cwd already at
    // /app/apps/web and ships fonts at <cwd>/fonts. The old candidate list only
    // tried join(cwd, 'apps', 'web', sub) — which doubles to
    // /app/apps/web/apps/web/fonts — so Satori could not load Inter and every
    // poster/overlay render threw (marketing => render_failed, video preview
    // => 500).
    vi.spyOn(process, 'cwd').mockReturnValue('/app/apps/web');
    const dirs = pipelineAssetDirs('fonts');
    expect(dirs).toContain('/app/apps/web/fonts');
  });

  it('honors an explicit override first', () => {
    const dirs = pipelineAssetDirs('fonts', '/custom/fonts');
    expect(dirs[0]).toBe('/custom/fonts');
  });

  it('still offers the legacy repo-relative candidates', () => {
    vi.spyOn(process, 'cwd').mockReturnValue('/app');
    const dirs = pipelineAssetDirs('fonts');
    expect(dirs).toContain(join('/app', 'apps', 'web', 'fonts'));
    expect(dirs).toContain(join('/app', 'packages', 'media', 'fonts'));
  });
});
