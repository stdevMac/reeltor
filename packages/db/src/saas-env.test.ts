import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

import { loadSaasEnv, saasRootFromModuleUrl } from './saas-env';

describe('SaaS environment loading', () => {
  it('resolves saas/.env from the module anchor regardless of process.cwd()', () => {
    const expectedSaasRoot = resolve('workspace', 'saas');
    const moduleUrl = pathToFileURL(
      join(expectedSaasRoot, 'packages', 'db', 'src', 'saas-env.ts'),
    ).href;
    const unrelatedCwd = resolve('unrelated', 'working', 'directory');
    const originalCwd = process.cwd;
    const loadedPaths: string[] = [];

    process.cwd = () => unrelatedCwd;
    try {
      const saasRoot = saasRootFromModuleUrl(moduleUrl);
      loadSaasEnv({
        moduleUrl,
        dotenvConfig: (options) => {
          loadedPaths.push(options?.path as string);
          return { parsed: {} };
        },
      });

      expect(saasRoot).toBe(expectedSaasRoot);
      expect(loadedPaths).toEqual([join(expectedSaasRoot, '.env')]);
    } finally {
      process.cwd = originalCwd;
    }
  });

  it('configures dotenv not to replace environment variables exported by the caller', () => {
    let override: boolean | undefined;
    const expectedSaasRoot = resolve('workspace', 'saas');

    loadSaasEnv({
      moduleUrl: pathToFileURL(
        join(expectedSaasRoot, 'packages', 'db', 'src', 'saas-env.ts'),
      ).href,
      dotenvConfig: (options) => {
        override = options?.override;
        return { parsed: { DATABASE_URL: 'postgres://dotenv/database' } };
      },
    });

    expect(override).toBe(false);
  });
});
