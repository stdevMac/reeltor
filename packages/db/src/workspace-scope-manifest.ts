/**
 * The authoritative ownership classification for every persisted table.
 */
type WorkspaceScopedEntry = {
  classification: 'workspace-scoped';
  table:
    | 'videos'
    | 'marketing_posts'
    | 'marketing_events'
    | 'marketing_brand_memory'
    | 'listings'
    | 'conversations'
    | 'leads'
    | 'listing_imports'
    | 'viewings'
    | 'media_ai_disclosures'
    | 'photo_classification_usage'
    | 'listing_import_batches';
  orgIdStatus: 'present' | 'pending-sec-01';
};

type InheritedScopeEntry = {
  classification: 'inherited';
  parentKey: 'id';
} & (
  | { table: 'job_steps'; parentTable: 'videos'; via: 'video_id' }
  | { table: 'video_events'; parentTable: 'videos'; via: 'video_id' }
  | { table: 'marketing_post_assets'; parentTable: 'marketing_posts'; via: 'post_id' }
  | { table: 'listing_photos'; parentTable: 'listings'; via: 'listing_id' }
  | { table: 'messages'; parentTable: 'conversations'; via: 'conversation_id' }
  | { table: 'conversation_reads'; parentTable: 'conversations'; via: 'conversation_id' }
  | { table: 'match_scores'; parentTable: 'leads'; via: 'lead_id' }
  | { table: 'lead_events'; parentTable: 'leads'; via: 'lead_id' }
  | { table: 'listing_events'; parentTable: 'listings'; via: 'listing_id' }
  | { table: 'ops_assistant_messages'; parentTable: 'ops_assistant_threads'; via: 'thread_id' }
  | { table: 'ops_assistant_tool_calls'; parentTable: 'ops_assistant_messages'; via: 'message_id' }
  | { table: 'ops_assistant_feedback'; parentTable: 'ops_assistant_messages'; via: 'message_id' }
  | { table: 'viewing_calendar_events'; parentTable: 'viewings'; via: 'viewing_id' }
  | {
      table: 'listing_import_batch_items';
      parentTable: 'listing_import_batches';
      via: 'batch_id';
    }
);

type TenancyEntry = {
  classification: 'tenancy';
  table: 'organizations' | 'org_members' | 'org_invitations';
};

type UserPersonalEntry = {
  classification: 'user-personal';
  table:
    | 'users'
    | 'accounts'
    | 'sessions'
    | 'verification_tokens'
    | 'agent_profile'
    | 'briefing_sends'
    | 'whatsapp_sessions'
    | 'scheduling_settings'
    | 'availability_windows'
    | 'availability_overrides'
    | 'agent_calendar_connections'
    | 'calendar_busy_blocks'
    | 'viewing_flow_sessions'
    | 'ops_assistant_threads'
    | 'data_cleanup_jobs'
    | 'notifications'
    | 'agent_digest_sends'
    | 'owner_reports'
    | 'portal_feed_pulls';
};

type MarketingGenerationLocksOperationalEntry = {
  classification: 'operational';
  table: 'marketing_generation_locks';
  scope: 'scope-sensitive';
  scopeKeyContract: {
    personal: {
      columns: readonly ['user_id'];
      predicate: 'org-id-is-null';
    };
    organization: {
      columns: readonly ['org_id', 'user_id'];
      predicate: 'org-id-is-not-null';
    };
  };
} & (
  | {
      orgIdStatus: 'pending-sec-01';
      pendingScopeCarrier: 'org_id';
    }
  | {
      orgIdStatus: 'present';
      scopeCarrier: 'org_id';
    }
);

type OperationalEntry =
  | { classification: 'operational'; table: 'job_outbox'; scope: 'metadata' }
  | {
      classification: 'operational';
      table: 'workspace_mutation_fences';
      scope: 'authority-fence';
      retention: 'account';
    }
  | {
      classification: 'operational';
      table: 'workspace_mutation_reconciliation_receipts';
      scope: 'audit-receipt';
      retention: 'security-evidence';
    }
  | {
      classification: 'operational';
      table: 'workspace_upload_intents';
      scope: 'capability-receipt';
      retention: 'security-evidence';
    }
  | MarketingGenerationLocksOperationalEntry
  | {
      classification: 'operational';
      table: 'marketing_generation_reconciliations';
      scope: 'audit-receipt';
      retention: 'security-evidence';
    }
  | { classification: 'operational'; table: 'admin_audit_log'; scope: 'metadata' }
  | { classification: 'operational'; table: 'assistant_escalations'; scope: 'global' }
  | { classification: 'operational'; table: 'market_holiday_presets'; scope: 'global' }
  | { classification: 'operational'; table: 'registration_invites'; scope: 'global' }
  | { classification: 'operational'; table: 'instance_settings'; scope: 'global' }
  | { classification: 'operational'; table: 'usage_counters'; scope: 'metadata' };

export type WorkspaceScopeManifestEntry =
  | WorkspaceScopedEntry
  | InheritedScopeEntry
  | TenancyEntry
  | UserPersonalEntry
  | OperationalEntry;

export const WORKSPACE_SCOPE_MANIFEST = [
  { classification: 'workspace-scoped', table: 'videos', orgIdStatus: 'present' },
  { classification: 'workspace-scoped', table: 'marketing_posts', orgIdStatus: 'present' },
  { classification: 'workspace-scoped', table: 'marketing_events', orgIdStatus: 'present' },
  { classification: 'workspace-scoped', table: 'marketing_brand_memory', orgIdStatus: 'present' },
  { classification: 'workspace-scoped', table: 'listings', orgIdStatus: 'present' },
  { classification: 'workspace-scoped', table: 'conversations', orgIdStatus: 'present' },
  { classification: 'workspace-scoped', table: 'leads', orgIdStatus: 'present' },
  { classification: 'workspace-scoped', table: 'listing_imports', orgIdStatus: 'present' },
  { classification: 'workspace-scoped', table: 'viewings', orgIdStatus: 'present' },
  { classification: 'workspace-scoped', table: 'media_ai_disclosures', orgIdStatus: 'present' },
  { classification: 'workspace-scoped', table: 'photo_classification_usage', orgIdStatus: 'present' },
  { classification: 'workspace-scoped', table: 'listing_import_batches', orgIdStatus: 'present' },

  { classification: 'inherited', table: 'job_steps', parentTable: 'videos', parentKey: 'id', via: 'video_id' },
  { classification: 'inherited', table: 'video_events', parentTable: 'videos', parentKey: 'id', via: 'video_id' },
  { classification: 'inherited', table: 'marketing_post_assets', parentTable: 'marketing_posts', parentKey: 'id', via: 'post_id' },
  { classification: 'inherited', table: 'listing_photos', parentTable: 'listings', parentKey: 'id', via: 'listing_id' },
  { classification: 'inherited', table: 'messages', parentTable: 'conversations', parentKey: 'id', via: 'conversation_id' },
  { classification: 'inherited', table: 'conversation_reads', parentTable: 'conversations', parentKey: 'id', via: 'conversation_id' },
  { classification: 'inherited', table: 'match_scores', parentTable: 'leads', parentKey: 'id', via: 'lead_id' },
  { classification: 'inherited', table: 'lead_events', parentTable: 'leads', parentKey: 'id', via: 'lead_id' },
  { classification: 'inherited', table: 'listing_events', parentTable: 'listings', parentKey: 'id', via: 'listing_id' },
  { classification: 'inherited', table: 'ops_assistant_messages', parentTable: 'ops_assistant_threads', parentKey: 'id', via: 'thread_id' },
  { classification: 'inherited', table: 'ops_assistant_tool_calls', parentTable: 'ops_assistant_messages', parentKey: 'id', via: 'message_id' },
  { classification: 'inherited', table: 'ops_assistant_feedback', parentTable: 'ops_assistant_messages', parentKey: 'id', via: 'message_id' },
  { classification: 'inherited', table: 'viewing_calendar_events', parentTable: 'viewings', parentKey: 'id', via: 'viewing_id' },
  {
    classification: 'inherited',
    table: 'listing_import_batch_items',
    parentTable: 'listing_import_batches',
    parentKey: 'id',
    via: 'batch_id',
  },

  { classification: 'tenancy', table: 'organizations' },
  { classification: 'tenancy', table: 'org_members' },
  { classification: 'tenancy', table: 'org_invitations' },

  { classification: 'user-personal', table: 'users' },
  { classification: 'user-personal', table: 'accounts' },
  { classification: 'user-personal', table: 'sessions' },
  { classification: 'user-personal', table: 'verification_tokens' },
  { classification: 'user-personal', table: 'agent_profile' },
  { classification: 'user-personal', table: 'briefing_sends' },
  { classification: 'user-personal', table: 'whatsapp_sessions' },
  { classification: 'user-personal', table: 'scheduling_settings' },
  { classification: 'user-personal', table: 'availability_windows' },
  { classification: 'user-personal', table: 'availability_overrides' },
  { classification: 'user-personal', table: 'agent_calendar_connections' },
  { classification: 'user-personal', table: 'calendar_busy_blocks' },
  { classification: 'user-personal', table: 'viewing_flow_sessions' },
  { classification: 'user-personal', table: 'ops_assistant_threads' },
  { classification: 'user-personal', table: 'data_cleanup_jobs' },
  { classification: 'user-personal', table: 'notifications' },
  { classification: 'user-personal', table: 'agent_digest_sends' },
  { classification: 'user-personal', table: 'owner_reports' },
  { classification: 'user-personal', table: 'portal_feed_pulls' },

  { classification: 'operational', table: 'job_outbox', scope: 'metadata' },
  {
    classification: 'operational',
    table: 'workspace_mutation_fences',
    scope: 'authority-fence',
    retention: 'account',
  },
  {
    classification: 'operational',
    table: 'workspace_mutation_reconciliation_receipts',
    scope: 'audit-receipt',
    retention: 'security-evidence',
  },
  {
    classification: 'operational',
    table: 'workspace_upload_intents',
    scope: 'capability-receipt',
    retention: 'security-evidence',
  },
  {
    classification: 'operational',
    table: 'marketing_generation_locks',
    scope: 'scope-sensitive',
    orgIdStatus: 'present',
    scopeCarrier: 'org_id',
    scopeKeyContract: {
      personal: {
        columns: ['user_id'],
        predicate: 'org-id-is-null',
      },
      organization: {
        columns: ['org_id', 'user_id'],
        predicate: 'org-id-is-not-null',
      },
    },
  },
  {
    classification: 'operational',
    table: 'marketing_generation_reconciliations',
    scope: 'audit-receipt',
    retention: 'security-evidence',
  },
  { classification: 'operational', table: 'admin_audit_log', scope: 'metadata' },
  { classification: 'operational', table: 'assistant_escalations', scope: 'global' },
  { classification: 'operational', table: 'market_holiday_presets', scope: 'global' },
  { classification: 'operational', table: 'registration_invites', scope: 'global' },
  { classification: 'operational', table: 'instance_settings', scope: 'global' },
  { classification: 'operational', table: 'usage_counters', scope: 'metadata' },
] as const satisfies readonly WorkspaceScopeManifestEntry[];
