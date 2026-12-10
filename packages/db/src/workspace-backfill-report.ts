import type postgres from 'postgres';

export interface WorkspaceBackfillCounts {
  personal: number;
  team: number;
}

export interface WorkspaceBackfillTableReport {
  byUser: Record<string, WorkspaceBackfillCounts>;
  /** Rows whose two linked parents project to different scopes. */
  conflicts: number;
}

export type WorkspaceBackfillSql = Pick<ReturnType<typeof postgres>, 'unsafe'>;

const REPORT_TABLES = [
  'listings',
  'videos',
  'conversations',
  'leads',
  'viewings',
  'marketing_posts',
  'listing_imports',
  'marketing_events',
  'marketing_brand_memory',
  'marketing_generation_locks',
  'match_scores',
] as const;

type ReportTable = (typeof REPORT_TABLES)[number];
type WorkspaceBackfillReport = Record<ReportTable, WorkspaceBackfillTableReport>;

interface AggregateRow {
  tableName: ReportTable;
  userId: string;
  personal: number | string;
  team: number | string;
  conflicts: number | string;
}

/**
 * Predict 0078 using a single aggregate SQL query over the pre-0078 schema.
 * PostgreSQL projects scopes and reduces rows before returning them; Node never
 * materializes listing/video/conversation graphs. The query is SELECT-only,
 * never reads org_id, and never infers Team scope from org_members.
 */
export async function collectWorkspaceBackfillReport(
  executor: WorkspaceBackfillSql,
): Promise<WorkspaceBackfillReport> {
  const rows = await executor.unsafe(`
    WITH owner_scope AS (
      SELECT owner_user_id AS user_id, min(id::text)::uuid AS org_id
      FROM organizations
      GROUP BY owner_user_id
    ),
    listing_projection AS (
      SELECT l.id, l.user_id, owner.org_id AS scope_org_id,
        CASE WHEN owner.org_id IS NOT NULL
          THEN 'team:' || owner.org_id::text
          ELSE 'personal:' || l.user_id::text
        END AS scope_key,
        false AS conflict
      FROM listings l
      LEFT JOIN owner_scope owner ON owner.user_id = l.user_id
    ),
    video_projection AS (
      SELECT v.id, v.user_id,
        CASE WHEN parent.id IS NOT NULL THEN parent.scope_org_id ELSE owner.org_id END AS scope_org_id,
        CASE
          WHEN parent.id IS NOT NULL AND parent.scope_org_id IS NOT NULL
            THEN 'team:' || parent.scope_org_id::text
          WHEN parent.id IS NOT NULL THEN 'personal:' || v.user_id::text
          WHEN owner.org_id IS NOT NULL THEN 'team:' || owner.org_id::text
          ELSE 'personal:' || v.user_id::text
        END AS scope_key,
        parent.id IS NOT NULL AND parent.scope_key <>
          CASE WHEN parent.scope_org_id IS NOT NULL
            THEN 'team:' || parent.scope_org_id::text
            ELSE 'personal:' || v.user_id::text
          END AS conflict
      FROM videos v
      LEFT JOIN owner_scope owner ON owner.user_id = v.user_id
      LEFT JOIN listing_projection parent ON parent.id = v.listing_id
    ),
    conversation_projection AS (
      SELECT c.id, c.user_id,
        CASE WHEN parent.id IS NOT NULL THEN parent.scope_org_id ELSE owner.org_id END AS scope_org_id,
        CASE
          WHEN parent.id IS NOT NULL AND parent.scope_org_id IS NOT NULL
            THEN 'team:' || parent.scope_org_id::text
          WHEN parent.id IS NOT NULL THEN 'personal:' || c.user_id::text
          WHEN owner.org_id IS NOT NULL THEN 'team:' || owner.org_id::text
          ELSE 'personal:' || c.user_id::text
        END AS scope_key,
        parent.id IS NOT NULL AND parent.scope_key <>
          CASE WHEN parent.scope_org_id IS NOT NULL
            THEN 'team:' || parent.scope_org_id::text
            ELSE 'personal:' || c.user_id::text
          END AS conflict
      FROM conversations c
      LEFT JOIN owner_scope owner ON owner.user_id = c.user_id
      LEFT JOIN listing_projection parent ON parent.id = c.listing_id
    ),
    lead_projection AS (
      SELECT lead.id, lead.user_id,
        CASE WHEN parent.id IS NOT NULL THEN parent.scope_org_id ELSE owner.org_id END AS scope_org_id,
        CASE
          WHEN parent.id IS NOT NULL AND parent.scope_org_id IS NOT NULL
            THEN 'team:' || parent.scope_org_id::text
          WHEN parent.id IS NOT NULL THEN 'personal:' || lead.user_id::text
          WHEN owner.org_id IS NOT NULL THEN 'team:' || owner.org_id::text
          ELSE 'personal:' || lead.user_id::text
        END AS scope_key,
        parent.id IS NOT NULL AND parent.scope_key <>
          CASE WHEN parent.scope_org_id IS NOT NULL
            THEN 'team:' || parent.scope_org_id::text
            ELSE 'personal:' || lead.user_id::text
          END AS conflict
      FROM leads lead
      LEFT JOIN owner_scope owner ON owner.user_id = lead.user_id
      LEFT JOIN conversation_projection parent ON parent.id = lead.conversation_id
    ),
    viewing_candidate AS (
      SELECT viewing.id, viewing.user_id,
        CASE
          WHEN listing_parent.id IS NOT NULL THEN listing_parent.scope_org_id
          WHEN conversation_parent.id IS NOT NULL THEN conversation_parent.scope_org_id
          ELSE owner.org_id
        END AS scope_org_id,
        CASE
          WHEN listing_parent.id IS NOT NULL AND listing_parent.scope_org_id IS NOT NULL
            THEN 'team:' || listing_parent.scope_org_id::text
          WHEN listing_parent.id IS NOT NULL THEN 'personal:' || viewing.user_id::text
          WHEN conversation_parent.id IS NOT NULL AND conversation_parent.scope_org_id IS NOT NULL
            THEN 'team:' || conversation_parent.scope_org_id::text
          WHEN conversation_parent.id IS NOT NULL THEN 'personal:' || viewing.user_id::text
          WHEN owner.org_id IS NOT NULL THEN 'team:' || owner.org_id::text
          ELSE 'personal:' || viewing.user_id::text
        END AS scope_key,
        listing_parent.id AS listing_parent_id,
        listing_parent.scope_key AS listing_parent_scope_key,
        conversation_parent.id AS conversation_parent_id,
        conversation_parent.scope_key AS conversation_parent_scope_key
      FROM viewings viewing
      LEFT JOIN owner_scope owner ON owner.user_id = viewing.user_id
      LEFT JOIN listing_projection listing_parent ON listing_parent.id = viewing.listing_id
      LEFT JOIN conversation_projection conversation_parent
        ON conversation_parent.id = viewing.conversation_id
    ),
    viewing_projection AS (
      SELECT id, user_id, scope_org_id, scope_key,
        (listing_parent_id IS NOT NULL AND scope_key <> listing_parent_scope_key)
        OR (conversation_parent_id IS NOT NULL AND scope_key <> conversation_parent_scope_key)
        AS conflict
      FROM viewing_candidate
    ),
    post_projection AS (
      SELECT post.id, post.user_id,
        CASE WHEN parent.id IS NOT NULL THEN parent.scope_org_id ELSE owner.org_id END AS scope_org_id,
        CASE
          WHEN parent.id IS NOT NULL AND parent.scope_org_id IS NOT NULL
            THEN 'team:' || parent.scope_org_id::text
          WHEN parent.id IS NOT NULL THEN 'personal:' || post.user_id::text
          WHEN owner.org_id IS NOT NULL THEN 'team:' || owner.org_id::text
          ELSE 'personal:' || post.user_id::text
        END AS scope_key,
        parent.id IS NOT NULL AND parent.scope_key <>
          CASE WHEN parent.scope_org_id IS NOT NULL
            THEN 'team:' || parent.scope_org_id::text
            ELSE 'personal:' || post.user_id::text
          END AS conflict
      FROM marketing_posts post
      LEFT JOIN owner_scope owner ON owner.user_id = post.user_id
      LEFT JOIN listing_projection parent ON parent.id = post.listing_id
    ),
    event_candidate AS (
      SELECT event.id, event.user_id,
        CASE
          WHEN listing_parent.id IS NOT NULL THEN listing_parent.scope_org_id
          WHEN post_parent.id IS NOT NULL THEN post_parent.scope_org_id
          ELSE owner.org_id
        END AS scope_org_id,
        CASE
          WHEN listing_parent.id IS NOT NULL AND listing_parent.scope_org_id IS NOT NULL
            THEN 'team:' || listing_parent.scope_org_id::text
          WHEN listing_parent.id IS NOT NULL THEN 'personal:' || event.user_id::text
          WHEN post_parent.id IS NOT NULL AND post_parent.scope_org_id IS NOT NULL
            THEN 'team:' || post_parent.scope_org_id::text
          WHEN post_parent.id IS NOT NULL THEN 'personal:' || event.user_id::text
          WHEN owner.org_id IS NOT NULL THEN 'team:' || owner.org_id::text
          ELSE 'personal:' || event.user_id::text
        END AS scope_key,
        listing_parent.id AS listing_parent_id,
        listing_parent.scope_key AS listing_parent_scope_key,
        post_parent.id AS post_parent_id,
        post_parent.scope_key AS post_parent_scope_key
      FROM marketing_events event
      LEFT JOIN owner_scope owner ON owner.user_id = event.user_id
      LEFT JOIN listing_projection listing_parent ON listing_parent.id = event.listing_id
      LEFT JOIN post_projection post_parent ON post_parent.id = event.post_id
    ),
    event_projection AS (
      SELECT id, user_id, scope_org_id, scope_key,
        (listing_parent_id IS NOT NULL AND scope_key <> listing_parent_scope_key)
        OR (post_parent_id IS NOT NULL AND scope_key <> post_parent_scope_key)
        AS conflict
      FROM event_candidate
    ),
    match_score_projection AS (
      SELECT score.id, lead.user_id, listing.scope_org_id,
        listing.scope_key,
        lead.scope_key <> listing.scope_key AS conflict
      FROM match_scores score
      JOIN lead_projection lead ON lead.id = score.lead_id
      JOIN listing_projection listing ON listing.id = score.listing_id
    ),
    projected AS (
      SELECT 'listings'::text AS table_name, user_id, scope_org_id, conflict FROM listing_projection
      UNION ALL
      SELECT 'videos', user_id, scope_org_id, conflict FROM video_projection
      UNION ALL
      SELECT 'conversations', user_id, scope_org_id, conflict FROM conversation_projection
      UNION ALL
      SELECT 'leads', user_id, scope_org_id, conflict FROM lead_projection
      UNION ALL
      SELECT 'viewings', user_id, scope_org_id, conflict FROM viewing_projection
      UNION ALL
      SELECT 'marketing_posts', user_id, scope_org_id, conflict FROM post_projection
      UNION ALL
      SELECT 'listing_imports', item.user_id, owner.org_id, false
      FROM listing_imports item LEFT JOIN owner_scope owner ON owner.user_id = item.user_id
      UNION ALL
      SELECT 'marketing_events', user_id, scope_org_id, conflict FROM event_projection
      UNION ALL
      SELECT 'marketing_brand_memory', item.user_id, owner.org_id, false
      FROM marketing_brand_memory item LEFT JOIN owner_scope owner ON owner.user_id = item.user_id
      UNION ALL
      SELECT 'marketing_generation_locks', item.user_id, owner.org_id, false
      FROM marketing_generation_locks item LEFT JOIN owner_scope owner ON owner.user_id = item.user_id
      UNION ALL
      SELECT 'match_scores', user_id, scope_org_id, conflict FROM match_score_projection
    )
    SELECT
      table_name AS "tableName",
      user_id::text AS "userId",
      count(*) FILTER (WHERE scope_org_id IS NULL)::int AS personal,
      count(*) FILTER (WHERE scope_org_id IS NOT NULL)::int AS team,
      count(*) FILTER (WHERE conflict)::int AS conflicts
    FROM projected
    GROUP BY table_name, user_id
    ORDER BY table_name, user_id
  `) as unknown as AggregateRow[];

  const report = Object.fromEntries(
    REPORT_TABLES.map((table) => [table, { byUser: {}, conflicts: 0 }]),
  ) as WorkspaceBackfillReport;

  for (const row of rows) {
    const table = report[row.tableName];
    if (!table) throw new Error(`workspace preflight returned unknown table: ${row.tableName}`);
    table.byUser[row.userId] = {
      personal: Number(row.personal),
      team: Number(row.team),
    };
    table.conflicts += Number(row.conflicts);
  }

  return report;
}
