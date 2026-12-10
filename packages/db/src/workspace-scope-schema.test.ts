import { describe, expect, it } from 'vitest';
import { getTableConfig, PgDialect, type PgTable } from 'drizzle-orm/pg-core';
import * as schema from './schema';
import { WORKSPACE_SCOPE_MANIFEST } from './workspace-scope-manifest';

const SCOPED_TABLES = [
  schema.listings,
  schema.videos,
  schema.conversations,
  schema.leads,
  schema.viewings,
  schema.marketingPosts,
  schema.listingImports,
  schema.marketingEvents,
  schema.marketingBrandMemory,
  schema.marketingGenerationLocks,
] as const;

function indexSql(table: PgTable) {
  const dialect = new PgDialect();
  return getTableConfig(table).indexes.map((candidate) => ({
    name: candidate.config.name,
    unique: candidate.config.unique,
    columns: candidate.config.columns.map((column) =>
      'name' in column ? column.name : '<expression>'),
    where: candidate.config.where
      ? dialect.sqlToQuery(candidate.config.where, 'indexes').sql
      : null,
  }));
}

describe('SEC-01 workspace scope schema', () => {
  it('promotes every SEC-01 manifest carrier to present', () => {
    const statuses = WORKSPACE_SCOPE_MANIFEST
      .filter((entry) => 'orgIdStatus' in entry)
      .map((entry) => [entry.table, entry.orgIdStatus]);
    expect(statuses.every(([, status]) => status === 'present')).toBe(true);
  });

  it('adds a nullable org_id with an org_id-leading index to every carrier', () => {
    for (const table of SCOPED_TABLES) {
      const config = getTableConfig(table);
      const orgId = config.columns.find((column) => column.name === 'org_id');
      expect(orgId, config.name).toBeDefined();
      expect(orgId?.notNull, config.name).toBe(false);
      expect(
        indexSql(table).some((candidate) => candidate.columns[0] === 'org_id'),
        config.name,
      ).toBe(true);
    }
  });

  it('uses exact Personal and Team uniqueness for memory and generation locks', () => {
    for (const table of [schema.marketingBrandMemory, schema.marketingGenerationLocks]) {
      const indexes = indexSql(table);
      expect(indexes).toEqual(expect.arrayContaining([
        expect.objectContaining({
          unique: true,
          columns: ['user_id'],
          where: '"org_id" IS NULL',
        }),
        expect.objectContaining({
          unique: true,
          columns: ['org_id', 'user_id'],
          where: '"org_id" IS NOT NULL',
        }),
      ]));
    }
  });

  it('scopes mutable business keys by Personal or Team ownership', () => {
    const contracts: Array<[PgTable, string[], string[]]> = [
      [schema.listings, ['user_id', 'slug'], ['org_id', 'slug']],
      [schema.conversations, ['user_id', 'buyer_jid'], ['org_id', 'buyer_jid']],
      [schema.leads, ['user_id', 'buyer_jid'], ['org_id', 'buyer_jid']],
      [schema.marketingPosts, ['user_id', 'request_id'], ['org_id', 'request_id']],
    ];
    for (const [table, personal, team] of contracts) {
      const indexes = indexSql(table);
      expect(indexes).toEqual(expect.arrayContaining([
        expect.objectContaining({
          unique: true,
          columns: personal,
          where: expect.stringContaining('"org_id" IS NULL'),
        }),
        expect.objectContaining({
          unique: true,
          columns: team,
          where: expect.stringContaining('"org_id" IS NOT NULL'),
        }),
      ]));
    }
  });
});
