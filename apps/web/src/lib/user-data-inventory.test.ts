import { describe, expect, it } from 'vitest';
import { getTableColumns, getTableName, is, Table } from 'drizzle-orm';
import { schema } from '@reeltor/db';
import {
  SCHEMA_TABLES_OUTSIDE_USER_INVENTORY,
  USER_DATA_INVENTORY,
  type UserDataInventoryEntry,
} from './user-data-inventory';

/**
 * Explicit expected set of user/PII tables. Keep this list intentional —
 * the inventory must cover every named surface (export, erasure, retention).
 * Adding a row here without an inventory entry fails the suite.
 */
const EXPECTED_USER_DATA_TABLES = [
  'users',
  'accounts',
  'sessions',
  'videos',
  'job_steps',
  'video_events',
  'marketing_posts',
  'marketing_post_assets',
  'marketing_events',
  'marketing_brand_memory',
  'marketing_generation_locks',
  'agent_profile',
  'briefing_sends',
  'whatsapp_sessions',
  'listings',
  'listing_photos',
  'media_ai_disclosures',
  'conversations',
  'messages',
  'conversation_reads',
  'leads',
  'match_scores',
  'lead_events',
  'listing_events',
  'listing_imports',
  'scheduling_settings',
  'availability_windows',
  'availability_overrides',
  'agent_calendar_connections',
  'calendar_busy_blocks',
  'viewing_flow_sessions',
  'viewings',
  'assistant_escalations',
  'ops_assistant_threads',
  'ops_assistant_messages',
  'ops_assistant_tool_calls',
  'ops_assistant_feedback',
] as const;

/** Column names that indicate a user-scoped foreign key. */
const USER_LIKE_COLUMN_RE =
  /^(userId|user_id|userIdSnapshot|user_id_snapshot|referrerUserId|referrer_user_id|referredUserId|referred_user_id|actorUserId|actor_user_id)$/;

/**
 * Column names that indicate known PII / contact / session-identity shapes.
 * Used by the schema-drift guard so a new PII table without an inventory
 * decision fails loudly.
 */
const KNOWN_PII_COLUMN_RE =
  /^(email|name|phone|image|buyerJid|buyer_jid|buyerName|buyer_name|buyerWhatsappE164|buyer_whatsapp_e164|contactEmail|contact_email|contactName|contact_name|ipHash|ip_hash|personalWhatsappE164|personal_whatsapp_e164|displayPhoneNumber|display_phone_number|workJid|work_jid|sessionToken|session_token|access_token|refresh_token|id_token)$/;

interface SchemaTableMeta {
  exportName: string;
  tableName: string;
  columnNames: string[];
}

function listSchemaTables(): SchemaTableMeta[] {
  const out: SchemaTableMeta[] = [];
  for (const [exportName, value] of Object.entries(schema)) {
    if (!is(value, Table)) continue;
    const table = value as Table;
    out.push({
      exportName,
      tableName: getTableName(table),
      columnNames: Object.keys(getTableColumns(table)),
    });
  }
  return out;
}

function requiresInventoryDecision(meta: SchemaTableMeta): boolean {
  return meta.columnNames.some(
    (name) => USER_LIKE_COLUMN_RE.test(name) || KNOWN_PII_COLUMN_RE.test(name),
  );
}

describe('USER_DATA_INVENTORY', () => {
  it('covers the explicit expected user/PII table set', () => {
    expect(new Set(USER_DATA_INVENTORY.map((entry) => entry.table))).toEqual(
      new Set(EXPECTED_USER_DATA_TABLES),
    );
  });

  it('includes marketing, ops, scheduling, WA, and child tables', () => {
    const tables = new Set(USER_DATA_INVENTORY.map((e) => e.table));
    for (const required of [
      'marketing_posts',
      'marketing_post_assets',
      'marketing_brand_memory',
      'ops_assistant_threads',
      'ops_assistant_messages',
      'ops_assistant_feedback',
      'assistant_escalations',
      'viewings',
      'listing_imports',
      'whatsapp_sessions',
      'messages',
      'listing_photos',
      'job_steps',
      'video_events',
      'match_scores',
    ]) {
      expect(tables.has(required), `missing required table ${required}`).toBe(
        true,
      );
    }
  });

  it('has unique table names and export keys', () => {
    const tables = USER_DATA_INVENTORY.map((e) => e.table);
    const exportKeys = USER_DATA_INVENTORY.map((e) => e.exportKey);
    expect(new Set(tables).size).toBe(tables.length);
    expect(new Set(exportKeys).size).toBe(exportKeys.length);
  });

  it('uses only allowed ownership / retention / objectKeys values', () => {
    const ownerships = new Set<UserDataInventoryEntry['ownership']>([
      'direct',
      'listing',
      'conversation',
      'lead',
      'video',
      'set-null-pii',
    ]);
    const retentions = new Set<UserDataInventoryEntry['retention']>([
      'account',
      'security-90d',
      'legal-hold',
    ]);
    const objectKeys = new Set<NonNullable<UserDataInventoryEntry['objectKeys']>>([
      'listing-photos',
      'video-assets',
      'marketing-assets',
      'wa-message-json',
      'profile-assets',
    ]);

    for (const entry of USER_DATA_INVENTORY) {
      expect(ownerships.has(entry.ownership), entry.table).toBe(true);
      expect(retentions.has(entry.retention), entry.table).toBe(true);
      expect(typeof entry.containsPii).toBe('boolean');
      expect(entry.exportKey.length).toBeGreaterThan(0);
      if (entry.objectKeys !== undefined) {
        expect(objectKeys.has(entry.objectKeys), entry.table).toBe(true);
      }
    }
  });

  it('every inventory table maps to a real schema export name', () => {
    const schemaTables = listSchemaTables();
    const bySqlName = new Map(schemaTables.map((t) => [t.tableName, t]));
    for (const entry of USER_DATA_INVENTORY) {
      const meta = bySqlName.get(entry.table);
      expect(meta, `inventory table missing from schema: ${entry.table}`).toBeDefined();
      // exportKey is camelCase of the drizzle export name in the common case
      // (e.g. agentProfile → agentProfile). Singular exceptions (user) are ok.
      expect(meta!.exportName.length).toBeGreaterThan(0);
    }
  });

  it('flags new user-like or known-PII schema tables without an inventory decision', () => {
    const inventoried = new Set(USER_DATA_INVENTORY.map((e) => e.table));
    const outside = new Set(Object.keys(SCHEMA_TABLES_OUTSIDE_USER_INVENTORY));
    const undecided: string[] = [];

    for (const meta of listSchemaTables()) {
      if (inventoried.has(meta.tableName) || outside.has(meta.tableName)) {
        continue;
      }
      if (requiresInventoryDecision(meta)) {
        undecided.push(
          `${meta.tableName} (export ${meta.exportName}; cols: ${meta.columnNames
            .filter(
              (c) => USER_LIKE_COLUMN_RE.test(c) || KNOWN_PII_COLUMN_RE.test(c),
            )
            .join(', ')})`,
        );
      }
    }

    expect(
      undecided,
      `New user/PII tables require an inventory decision (or an explicit SCHEMA_TABLES_OUTSIDE_USER_INVENTORY reason):\n${undecided.join('\n')}`,
    ).toEqual([]);
  });

  it('documents every non-inventory schema table that has user-like/PII columns', () => {
    // Guard the other direction: outside-list entries must exist in schema and
    // either truly lack user/PII columns or carry a non-empty reason string.
    const schemaTables = listSchemaTables();
    const bySqlName = new Map(schemaTables.map((t) => [t.tableName, t]));
    for (const [table, reason] of Object.entries(
      SCHEMA_TABLES_OUTSIDE_USER_INVENTORY,
    )) {
      expect(bySqlName.has(table), `outside table not in schema: ${table}`).toBe(
        true,
      );
      expect(reason.trim().length, table).toBeGreaterThan(10);
    }
  });

  it('retains immutable marketing reconciliation snapshots as security evidence', () => {
    expect(
      USER_DATA_INVENTORY.some(
        (entry) => entry.table === 'marketing_generation_reconciliations',
      ),
    ).toBe(false);
    expect(
      SCHEMA_TABLES_OUTSIDE_USER_INVENTORY.marketing_generation_reconciliations,
    ).toMatch(/pseudonymous.*keyed-hmac|keyed-hmac.*pseudonymous/i);
  });

  it('treats workspace mutation fences as transient account-bound authority state', () => {
    expect(
      USER_DATA_INVENTORY.some(
        (entry) => entry.table === 'workspace_mutation_fences',
      ),
    ).toBe(false);
    expect(
      SCHEMA_TABLES_OUTSIDE_USER_INVENTORY.workspace_mutation_fences,
    ).toMatch(/authority|operational|cascade|export/i);
  });

  it('recognizes upload user snapshots and gives them an explicit erasure policy', () => {
    const uploadIntents = listSchemaTables().find(
      (table) => table.tableName === 'workspace_upload_intents',
    )!;
    expect(requiresInventoryDecision(uploadIntents)).toBe(true);
    expect(
      SCHEMA_TABLES_OUTSIDE_USER_INVENTORY.workspace_upload_intents,
    ).toMatch(/snapshot|security|erasure|cleanup|export/i);
  });

  it('marks set-null-pii ownership for known SET NULL user FKs', () => {
    const byTable = new Map(USER_DATA_INVENTORY.map((e) => [e.table, e]));
    expect(byTable.get('assistant_escalations')?.ownership).toBe('set-null-pii');
  });

  it('marks media-bearing tables with objectKeys categories', () => {
    const byTable = new Map(USER_DATA_INVENTORY.map((e) => [e.table, e]));
    expect(byTable.get('listing_photos')?.objectKeys).toBe('listing-photos');
    expect(byTable.get('videos')?.objectKeys).toBe('video-assets');
    expect(byTable.get('marketing_posts')?.objectKeys).toBe('marketing-assets');
    expect(byTable.get('marketing_post_assets')?.objectKeys).toBe(
      'marketing-assets',
    );
    expect(byTable.get('messages')?.objectKeys).toBe('wa-message-json');
    expect(byTable.get('agent_profile')?.objectKeys).toBe('profile-assets');
    expect(byTable.get('users')?.objectKeys).toBe('profile-assets');
    expect(byTable.get('listing_imports')?.objectKeys).toBe('listing-photos');
  });
});
