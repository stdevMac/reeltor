import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('listing collection REST', () => {
  it('is not a route (CRUD is server actions)', () => {
    expect(existsSync(resolve(__dirname, 'route.ts'))).toBe(false);
    expect(existsSync(resolve(__dirname, '[id]/route.ts'))).toBe(false);
  });

  it('is documented as server actions, not hydrate REST', () => {
    const map = readFileSync(
      resolve(__dirname, '../../../../../../docs/CODEMAPS/backend.md'),
      'utf8',
    );
    const actions = readFileSync(
      resolve(__dirname, '../../[locale]/app/listings/_actions.ts'),
      'utf8',
    );
    expect(map).toContain('apps/web/src/app/[locale]/app/**/_actions.ts');
    expect(actions).toContain('export async function createListingAction');
    expect(map).not.toMatch(
      /GET\s+\/api\/listings\/:id\s+hydrate/,
    );
    expect(map).not.toMatch(/^POST\s+\/api\/listings\s/m);
  });
});
