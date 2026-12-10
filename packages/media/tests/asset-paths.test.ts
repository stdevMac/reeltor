import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { pipelineAssetDirs, resolvePipelineAssetFile } from '../src/asset-paths';
import { localMusicAssetPath } from '../src/music';

describe('pipeline asset resolution', () => {
  it('lists an env override first, then package + cwd fallbacks', () => {
    const dirs = pipelineAssetDirs('fonts', '/override/fonts');
    expect(dirs[0]).toBe('/override/fonts');
    // package-root candidate and both cwd fallbacks are present
    expect(dirs.some((d) => d.endsWith('/packages/media/fonts'))).toBe(true);
    expect(dirs).toContain(`${process.cwd()}/apps/web/fonts`);
  });

  it('skips a nonexistent override and finds the committed font on disk', () => {
    const p = resolvePipelineAssetFile('fonts', 'Inter-Regular.ttf', '/no/such/dir');
    expect(existsSync(p)).toBe(true);
    expect(p.endsWith('Inter-Regular.ttf')).toBe(true);
  });

  it('falls back to the first candidate path when the file is missing everywhere', () => {
    const p = resolvePipelineAssetFile('assets/music', 'does-not-exist.mp3');
    // not found anywhere → first candidate (package root), surfaced for a clean ENOENT
    expect(p.endsWith('assets/music/does-not-exist.mp3')).toBe(true);
  });

  it('resolves a committed music track to a real file on disk', () => {
    const p = localMusicAssetPath('elegant-01');
    expect(existsSync(p)).toBe(true);
    expect(p.endsWith('assets/music/elegant-01.mp3')).toBe(true);
  });
});
