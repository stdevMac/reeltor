import { describe, expect, it } from 'vitest';
import { getTableColumns, getTableName, is, sql, Table } from 'drizzle-orm';
import {
  getTableConfig,
  index,
  PgDialect,
  pgTable,
  text,
  type PgColumn,
  type PgTable,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import * as schema from './schema';
import {
  WORKSPACE_SCOPE_MANIFEST,
  type WorkspaceScopeManifestEntry,
} from './workspace-scope-manifest';

interface SchemaTableMeta {
  exportName: string;
  tableName: string;
  columnNames: string[];
  table: PgTable;
}

function listSchemaTables(): SchemaTableMeta[] {
  const tables: SchemaTableMeta[] = [];

  for (const [exportName, value] of Object.entries(schema)) {
    if (!is(value, Table)) continue;

    const table = value as PgTable;
    tables.push({
      exportName,
      tableName: getTableName(table),
      columnNames: Object.values(getTableColumns(table)).map((column) => column.name),
      table,
    });
  }

  return tables;
}

function schemaTablesByName(): ReadonlyMap<string, SchemaTableMeta> {
  const tables = listSchemaTables();
  const names = tables.map((table) => table.tableName);
  if (new Set(names).size !== names.length) {
    throw new Error('physical SQL table names must be unique before indexing by name');
  }
  return new Map(tables.map((table) => [table.tableName, table]));
}

const PENDING_SEC_01_SCOPE_TABLES = [] as const;

const expressionPrefixIndexFixture = pgTable(
  '__workspace_scope_expression_prefix_fixture',
  {
    orgId: uuid('org_id'),
    userId: uuid('user_id').notNull(),
    label: text('label').notNull(),
  },
  (table) => ({
    scopeIdx: index('__scope_expression_prefix_idx').on(
      sql`lower(${table.label})`,
      table.orgId,
    ),
    scopeUnique: uniqueIndex('__scope_expression_prefix_unique').on(
      sql`lower(${table.label})`,
      table.orgId,
      table.userId,
    ).where(sql`${table.orgId} IS NOT NULL`),
  }),
);

interface PresentWorkspaceScopeShape {
  orgColumn?: { notNull: boolean; sqlType: string };
  foreignTable?: PgTable;
  foreignColumns: PgColumn[];
  onDelete?: string;
  indexKeys: IndexKeyShape[][];
}

type IndexKeyShape =
  | { kind: 'column'; name: string }
  | { kind: 'expression' };

function inspectIndexKey(column: object): IndexKeyShape {
  return 'name' in column && typeof column.name === 'string'
    ? { kind: 'column', name: column.name }
    : { kind: 'expression' };
}

function inspectPresentWorkspaceScope(table: PgTable): PresentWorkspaceScopeShape {
  const config = getTableConfig(table);
  const orgColumn = config.columns.find((column) => column.name === 'org_id');
  const foreignKey = config.foreignKeys.find((candidate) => {
    const reference = candidate.reference();
    return reference.columns.length === 1
      && reference.columns[0] === orgColumn;
  });
  const reference = foreignKey?.reference();

  return {
    orgColumn: orgColumn && {
      notNull: orgColumn.notNull,
      sqlType: orgColumn.getSQLType(),
    },
    foreignTable: reference?.foreignTable,
    foreignColumns: reference?.foreignColumns ?? [],
    onDelete: foreignKey?.onDelete,
    indexKeys: config.indexes.map((index) =>
      index.config.columns.map(inspectIndexKey)),
  };
}

function presentWorkspaceScopeProblems(
  shape: PresentWorkspaceScopeShape,
  organizationsTable: PgTable,
  organizationsId: PgColumn,
): string[] {
  const problems: string[] = [];
  if (!shape.orgColumn) problems.push('missing org_id');
  if (shape.orgColumn?.notNull !== false) problems.push('org_id must be nullable');
  if (shape.orgColumn?.sqlType !== 'uuid') problems.push('org_id must be UUID');
  if (
    shape.foreignTable !== organizationsTable
    || shape.foreignColumns.length !== 1
    || shape.foreignColumns[0] !== organizationsId
  ) {
    problems.push('org_id must reference organizations.id');
  }
  if (shape.onDelete !== 'restrict') problems.push('org_id FK must use ON DELETE RESTRICT');
  if (!shape.indexKeys.some(
    (keys) => keys[0]?.kind === 'column' && keys[0].name === 'org_id',
  )) {
    problems.push('org_id must be the first key of an index');
  }
  return problems;
}

interface ScopeKeyContract {
  personal: {
    columns: readonly string[];
    predicate: 'org-id-is-null';
  };
  organization: {
    columns: readonly string[];
    predicate: 'org-id-is-not-null';
  };
}

type ScopeStatusEntry = Extract<
  WorkspaceScopeManifestEntry,
  { orgIdStatus: 'present' | 'pending-sec-01' }
>;

interface UniqueIndexShape {
  keys: IndexKeyShape[];
  predicate?: 'org-id-is-null' | 'org-id-is-not-null' | 'other';
  unique: boolean;
}

function inspectUniqueIndexes(table: PgTable): UniqueIndexShape[] {
  const dialect = new PgDialect();
  return getTableConfig(table).indexes.map((index) => {
    const sql = index.config.where
      ? dialect.sqlToQuery(index.config.where, 'indexes').sql
      : undefined;
    const predicate = sql === '"org_id" IS NULL'
      ? 'org-id-is-null'
      : sql === '"org_id" IS NOT NULL'
        ? 'org-id-is-not-null'
        : sql
          ? 'other'
          : undefined;
    return {
      keys: index.config.columns.map(inspectIndexKey),
      predicate,
      unique: index.config.unique,
    };
  });
}

function scopeAwareUniqueKeyProblems(
  indexes: readonly UniqueIndexShape[],
  contract: ScopeKeyContract,
): string[] {
  const problems: string[] = [];
  for (const [scope, expected] of Object.entries(contract) as Array<
    [keyof ScopeKeyContract, ScopeKeyContract[keyof ScopeKeyContract]]
  >) {
    const matches = indexes.some((index) =>
      index.unique
      && index.predicate === expected.predicate
      && index.keys.length === expected.columns.length
      && index.keys.every(
        (key, index) => key.kind === 'column'
          && key.name === expected.columns[index],
      ),
    );
    if (!matches) problems.push(`missing ${scope} scope-aware unique key`);
  }
  return problems;
}

interface InheritedScopeDeclaration {
  table: string;
  via: string;
  parentTable: string;
  parentKey: string;
}

function inheritedScopeProblems(
  entry: InheritedScopeDeclaration,
  schemaByName: ReadonlyMap<string, SchemaTableMeta>,
): string[] {
  const child = schemaByName.get(entry.table);
  const parent = schemaByName.get(entry.parentTable);
  if (!child) return [`missing inherited table ${entry.table}`];
  if (!parent) return [`missing parent table ${entry.parentTable}`];

  const childConfig = getTableConfig(child.table);
  const viaColumn = childConfig.columns.find((column) => column.name === entry.via);
  const parentKey = getTableConfig(parent.table).columns.find(
    (column) => column.name === entry.parentKey,
  );
  const problems: string[] = [];

  if (!viaColumn) problems.push(`missing child column ${entry.via}`);
  if (viaColumn?.notNull !== true) problems.push(`${entry.via} must be NOT NULL`);
  if (!parentKey) problems.push(`missing parent column ${entry.parentKey}`);

  const foreignKey = childConfig.foreignKeys.find((candidate) => {
    const reference = candidate.reference();
    return reference.columns.length === 1 && reference.columns[0] === viaColumn;
  });
  const reference = foreignKey?.reference();
  if (
    reference?.foreignTable !== parent.table
    || reference.foreignColumns.length !== 1
    || reference.foreignColumns[0] !== parentKey
  ) {
    problems.push(
      `${entry.via} must reference ${entry.parentTable}.${entry.parentKey}`,
    );
  }

  return problems;
}

describe('WORKSPACE_SCOPE_MANIFEST', () => {
  it('preserves SQL-expression positions while inspecting index keys', () => {
    expect(
      inspectPresentWorkspaceScope(expressionPrefixIndexFixture).indexKeys,
    ).toEqual([
      [
        { kind: 'expression' },
        { kind: 'column', name: 'org_id' },
      ],
      [
        { kind: 'expression' },
        { kind: 'column', name: 'org_id' },
        { kind: 'column', name: 'user_id' },
      ],
    ]);
  });

  it('classifies every exported Drizzle table exactly once', () => {
    const schemaTables = listSchemaTables();
    const schemaTableNames = schemaTables.map((table) => table.tableName);
    const manifestTableNames = WORKSPACE_SCOPE_MANIFEST.map((entry) => entry.table);

    expect(
      new Set(schemaTableNames).size,
      'physical SQL table names must be unique before name-based comparison',
    ).toBe(schemaTableNames.length);
    expect(new Set(manifestTableNames).size).toBe(manifestTableNames.length);
    expect(new Set(manifestTableNames)).toEqual(new Set(schemaTableNames));
  });

  it('classifies marketing reconciliation rows as retained operational audit receipts', () => {
    expect(
      WORKSPACE_SCOPE_MANIFEST.find(
        (entry) => entry.table === 'marketing_generation_reconciliations',
      ),
    ).toEqual({
      classification: 'operational',
      table: 'marketing_generation_reconciliations',
      scope: 'audit-receipt',
      retention: 'security-evidence',
    });
  });

  it('classifies common authority fences, reconciliation receipts, and upload capabilities as operational state', () => {
    const byTable = new Map(
      WORKSPACE_SCOPE_MANIFEST.map((entry) => [entry.table, entry]),
    );

    expect(byTable.get('workspace_mutation_fences')).toEqual({
      classification: 'operational',
      table: 'workspace_mutation_fences',
      scope: 'authority-fence',
      retention: 'account',
    });
    expect(byTable.get('workspace_mutation_reconciliation_receipts')).toEqual({
      classification: 'operational',
      table: 'workspace_mutation_reconciliation_receipts',
      scope: 'audit-receipt',
      retention: 'security-evidence',
    });
    expect(byTable.get('workspace_upload_intents')).toEqual({
      classification: 'operational',
      table: 'workspace_upload_intents',
      scope: 'capability-receipt',
      retention: 'security-evidence',
    });
  });

  it('validates every present org_id status regardless of classification', () => {
    const schemaByName = schemaTablesByName();
    const statusEntries = WORKSPACE_SCOPE_MANIFEST.filter(
      (entry) => 'orgIdStatus' in entry,
    ) as readonly ScopeStatusEntry[];

    const pending = statusEntries
      .filter((entry) => entry.orgIdStatus === 'pending-sec-01')
      .map((entry) => entry.table);
    expect(new Set(pending)).toEqual(new Set(PENDING_SEC_01_SCOPE_TABLES));

    for (const entry of statusEntries) {
      const table = schemaByName.get(entry.table);
      expect(table, `missing schema table ${entry.table}`).toBeDefined();

      if (entry.orgIdStatus === 'present') {
        const organizations = schemaByName.get('organizations')!;
        const organizationsId = getTableConfig(organizations.table).columns.find(
          (column) => column.name === 'id',
        )!;
        expect(
          presentWorkspaceScopeProblems(
            inspectPresentWorkspaceScope(table!.table),
            organizations.table,
            organizationsId,
          ),
          entry.table,
        ).toEqual([]);

        if (entry.table === 'marketing_generation_locks') {
          expect(
            scopeAwareUniqueKeyProblems(
              inspectUniqueIndexes(table!.table),
              entry.scopeKeyContract,
            ),
            entry.table,
          ).toEqual([]);
        }
      }
    }
  });

  it('keeps SEC-01 pending entries honest until their org_id carrier exists', () => {
    const schemaByName = schemaTablesByName();
    const pendingEntries = (WORKSPACE_SCOPE_MANIFEST.filter(
      (entry) => 'orgIdStatus' in entry,
    ) as readonly ScopeStatusEntry[]).filter(
      (entry) => entry.orgIdStatus === 'pending-sec-01',
    );

    for (const entry of pendingEntries) {
      expect(
        schemaByName.get(entry.table)!.columnNames,
        `${entry.table} now has org_id; promote its manifest status to present`,
      ).not.toContain('org_id');
    }
  });

  it('detects mutations to required present workspace scope constraints', () => {
    const schemaByName = schemaTablesByName();
    const organizations = schemaByName.get('organizations')!;
    const organizationsId = getTableConfig(organizations.table).columns.find(
      (column) => column.name === 'id',
    )!;
    const valid = inspectPresentWorkspaceScope(
      schemaByName.get('listings')!.table,
    );
    const mutations: Array<[string, PresentWorkspaceScopeShape, string]> = [
      [
        'nullable',
        { ...valid, orgColumn: { ...valid.orgColumn!, notNull: true } },
        'org_id must be nullable',
      ],
      [
        'UUID',
        { ...valid, orgColumn: { ...valid.orgColumn!, sqlType: 'text' } },
        'org_id must be UUID',
      ],
      [
        'parent',
        { ...valid, foreignTable: schemaByName.get('users')!.table },
        'org_id must reference organizations.id',
      ],
      [
        'delete action',
        { ...valid, onDelete: 'cascade' },
        'org_id FK must use ON DELETE RESTRICT',
      ],
      [
        'expression-prefixed index key',
        {
          ...valid,
          indexKeys: [[
            { kind: 'expression' },
            { kind: 'column', name: 'org_id' },
          ]],
        },
        'org_id must be the first key of an index',
      ],
    ];

    for (const [label, mutation, expectedProblem] of mutations) {
      expect(
        presentWorkspaceScopeProblems(
          mutation,
          organizations.table,
          organizationsId,
        ),
        label,
      ).toContain(expectedProblem);
    }
  });

  it('preserves and mutation-checks the operational lock key contract on promotion', () => {
    const schemaByName = schemaTablesByName();
    const entry = WORKSPACE_SCOPE_MANIFEST.find(
      (candidate) => candidate.table === 'marketing_generation_locks',
    )!;
    const expectedContract = {
      personal: {
        columns: ['user_id'],
        predicate: 'org-id-is-null',
      },
      organization: {
        columns: ['org_id', 'user_id'],
        predicate: 'org-id-is-not-null',
      },
    } as const satisfies ScopeKeyContract;

    expect(entry).toMatchObject({ scopeKeyContract: expectedContract });

    const validIndexes: UniqueIndexShape[] = [
      {
        keys: [{ kind: 'column', name: 'user_id' }],
        predicate: 'org-id-is-null',
        unique: true,
      },
      {
        keys: [
          { kind: 'column', name: 'org_id' },
          { kind: 'column', name: 'user_id' },
        ],
        predicate: 'org-id-is-not-null',
        unique: true,
      },
    ];
    expect(scopeAwareUniqueKeyProblems(validIndexes, expectedContract)).toEqual([]);
    expect(
      scopeAwareUniqueKeyProblems(
        [
          validIndexes[0]!,
          {
            ...validIndexes[1]!,
            keys: [{ kind: 'expression' }, ...validIndexes[1]!.keys],
          },
        ],
        expectedContract,
      ),
    ).toContain('missing organization scope-aware unique key');
    expect(
      scopeAwareUniqueKeyProblems(
        [{ ...validIndexes[0]!, unique: false }, validIndexes[1]!],
        expectedContract,
      ),
    ).toContain('missing personal scope-aware unique key');

    const organizations = schemaByName.get('organizations')!;
    const organizationsId = getTableConfig(organizations.table).columns.find(
      (column) => column.name === 'id',
    )!;
    const promotedCarrierProblems = presentWorkspaceScopeProblems(
      inspectPresentWorkspaceScope(schemaByName.get(entry.table)!.table),
      organizations.table,
      organizationsId,
    );
    expect(promotedCarrierProblems).toEqual([]);
    expect(
      scopeAwareUniqueKeyProblems(
        inspectUniqueIndexes(schemaByName.get(entry.table)!.table),
        expectedContract,
      ),
    ).toEqual([]);
  });

  it('records inherited scope through a non-null foreign key to its exact parent', () => {
    const schemaByName = schemaTablesByName();

    for (const entry of WORKSPACE_SCOPE_MANIFEST) {
      if (entry.classification !== 'inherited') continue;

      expect(
        inheritedScopeProblems(entry, schemaByName),
        entry.table,
      ).toEqual([]);
    }
  });

  it('detects inherited parent-table and parent-key declaration mutations', () => {
    const schemaByName = schemaTablesByName();
    const jobSteps = WORKSPACE_SCOPE_MANIFEST.find(
      (entry) => entry.table === 'job_steps',
    )!;

    expect(
      inheritedScopeProblems(
        { ...jobSteps, parentTable: 'organizations' },
        schemaByName,
      ),
    ).not.toEqual([]);
    expect(
      inheritedScopeProblems(
        { ...jobSteps, parentKey: 'missing_parent_key' },
        schemaByName,
      ),
    ).not.toEqual([]);
  });
});
