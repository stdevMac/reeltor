import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bundledMediaPath } from '../src/bundled-media';

const KEY = 'seed/demo/ar/demo-loft/photo-1.jpg';
let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'bundled-')));
  const dir = join(root, 'apps/web/public/samples/demo/demo-loft');
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, 'apps/worker'), { recursive: true });
  writeFileSync(join(dir, 'photo-1.jpg'), 'x');
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe('bundledMediaPath', () => {
  // The worker renders demo listings too, and `pnpm worker` runs in apps/worker.
  it.each(['', 'apps/web', 'apps/worker'])('finds the sample media from "%s"', (cwd) => {
    vi.spyOn(process, 'cwd').mockReturnValue(join(root, cwd));
    expect(bundledMediaPath(KEY)).toBe(join(root, 'apps/web/public/samples/demo/demo-loft/photo-1.jpg'));
  });

  it('ignores keys outside the bundled folder', () => {
    vi.spyOn(process, 'cwd').mockReturnValue(root);
    expect(bundledMediaPath('seed/demo/ar/../../../etc/passwd')).toBeNull();
    expect(bundledMediaPath('users/1/photo-1.jpg')).toBeNull();
  });
});
