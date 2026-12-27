import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Sample-listing and /demo media ship with the web app, so they work on every
 * install without anyone uploading files to storage first. Regenerate them with
 * `packages/media/scripts/gen-sample-media.ts`.
 */
const BUNDLED_KEY = /^seed\/demo\/ar\/((?:[a-z0-9-]+\/)?[a-z0-9-]+\.(?:jpg|png|mp4))$/;

export function isBundledMediaKey(key: string): boolean {
  return BUNDLED_KEY.test(key);
}

/** Path of the bundled file for `key`, or null when this process has none. */
export function bundledMediaPath(key: string): string | null {
  const file = BUNDLED_KEY.exec(key)?.[1];
  if (!file) return null;
  // Web app, repository root, and the worker (next to the web app in a checkout;
  // its image carries its own copy).
  const cwd = process.cwd();
  for (const root of [cwd, join(cwd, 'apps', 'web'), join(cwd, '..', 'web')]) {
    const path = join(root, 'public', 'samples', 'demo', file);
    if (existsSync(path)) return path;
  }
  return null;
}
