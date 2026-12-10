import { beforeEach, describe, expect, it, vi } from 'vitest';

const selectRows: unknown[][] = [];
const notifyImportFailed = vi.fn(async () => ({ sent: true }));

function containsTeamScope(value: unknown): boolean {
  return JSON.stringify(value).includes('org-transitioned');
}

vi.mock('@reeltor/db', () => {
  const select = vi.fn(() => {
    const rows = selectRows.shift() ?? [];
    const chain: Record<string, unknown> = {};
    for (const method of ['from', 'where', 'limit']) {
      chain[method] = vi.fn(() => chain);
    }
    chain.then = (resolve: (value: unknown) => unknown) => resolve(rows);
    return chain;
  });
  const update = vi.fn(() => ({
    set: vi.fn(() => ({
      where: vi.fn((predicate: unknown) => ({
        returning: vi.fn(async () =>
          containsTeamScope(predicate)
            ? [
                {
                  userId: 'owner',
                  orgId: 'org-transitioned',
                  sourceUrl: 'https://example.test/listing',
                },
              ]
            : [],
        ),
      })),
    })),
  }));
  const mockedDb: Record<string, unknown> = {
    select,
    update,
    execute: vi.fn().mockResolvedValue(undefined),
  };
  mockedDb.transaction = vi.fn(
    async (callback: (tx: unknown) => Promise<unknown>) => callback(mockedDb),
  );
  return {
    db: mockedDb,
    listingImports: {
      id: 'import.id',
      userId: 'import.userId',
      orgId: 'import.orgId',
      payload: 'import.payload',
      status: 'import.status',
      sourceUrl: 'import.sourceUrl',
      error: 'import.error',
    },
    organizations: {
      id: 'organization.id',
      ownerUserId: 'organization.ownerUserId',
    },
    users: { id: 'user.id', email: 'user.email', locale: 'user.locale' },
    lockWorkspaceTransition: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('drizzle-orm', () => ({
  and: vi.fn((...values: unknown[]) => ({ and: values })),
  eq: vi.fn((left: unknown, right: unknown) => ({ eq: [left, right] })),
  isNull: vi.fn((value: unknown) => ({ isNull: value })),
  sql: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({
    sql: [Array.from(strings), values],
  })),
}));

import {
  handlePhotoTerminalFailure,
  handleScrapeTerminalFailure,
} from '../src/import-terminal-failure.js';

beforeEach(() => {
  selectRows.length = 0;
  notifyImportFailed.mockClear();
});

describe('import terminal failure transition reconciliation', () => {
  it('settles a photo failure from a stale Personal callback against the owner Team root', async () => {
    selectRows.push(
      [{ userId: 'owner', orgId: 'org-transitioned' }],
      [{ ownerUserId: 'owner' }],
      [{ email: 'owner@example.test', locale: 'en' }],
    );

    await handlePhotoTerminalFailure(
      'import-1',
      { userId: 'owner', orgId: null },
      new Error('provider failed'),
      { notifyImportFailed },
    );

    expect(notifyImportFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'owner@example.test',
        reason: 'provider failed',
      }),
    );
  });

  it('settles a scrape failure from a stale Personal callback against the owner Team root', async () => {
    selectRows.push(
      [{ userId: 'owner', orgId: 'org-transitioned' }],
      [{ ownerUserId: 'owner' }],
      [{ email: 'owner@example.test', locale: 'en' }],
    );

    await handleScrapeTerminalFailure(
      'import-1',
      { userId: 'owner', orgId: null },
      new Error('scrape failed'),
      { notifyImportFailed },
    );

    expect(notifyImportFailed).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'owner@example.test',
        sourceUrl: 'https://example.test/listing',
        reason: 'scrape failed',
      }),
    );
  });
});
