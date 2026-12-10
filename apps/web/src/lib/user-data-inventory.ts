/**
 * Code-owned inventory of every table that holds end-user / buyer / prospect
 * data. Export completeness, account erasure, media cleanup, and schema-drift
 * tests all consume this list so a new user-like table without an explicit
 * decision fails loudly.
 */

export interface UserDataInventoryEntry {
  table: string;
  ownership:
    | 'direct'
    | 'listing'
    | 'conversation'
    | 'lead'
    | 'video'
    | 'set-null-pii';
  exportKey: string;
  containsPii: boolean;
  retention: 'account' | 'security-90d' | 'legal-hold';
  objectKeys?:
    | 'listing-photos'
    | 'video-assets'
    | 'marketing-assets'
    | 'wa-message-json'
    | 'profile-assets';
}

/**
 * Schema tables that intentionally sit outside the user-data inventory.
 */
export const SCHEMA_TABLES_OUTSIDE_USER_INVENTORY: Readonly<
  Record<string, string>
> = {
  verification_tokens:
    'Auth.js email-keyed magic-link tokens; no user_id FK, short-lived, expire in place (account-deletion intentionally skips).',
  registration_invites:
    'Self-hosted instance invite codes (optional email restriction; created_by/used_by ON DELETE SET NULL). Administrative access control state, not an end-user export/erasure surface.',
  instance_settings:
    'Instance-wide encrypted key/value settings managed by instance admins (updated_by ON DELETE SET NULL). Not end-user personal data.',
  usage_counters:
    'Monthly/daily operational usage counters for optional brokerage quotas (owner_user_id/org_id ON DELETE CASCADE). Operational quota state, not end-user authored content.',
  admin_audit_log:
    'Operator audit trail (actorEmail/actorUserId/targetId). Retained for security review; not an end-user export/erasure surface.',
  marketing_generation_reconciliations:
    'Immutable operator audit receipt with user, actor, and email snapshots plus pseudonymous versioned keyed-HMAC request references. Retained as security evidence after account erasure; not an end-user export/erasure surface.',
  data_cleanup_jobs:
    'Post-erasure infrastructure: keyed by userIdSnapshot (no live user FK) so R2/provider cleanup survives after the users row is gone.',
  job_outbox:
    'Transactional BullMQ outbox (topic/dedupe/payload). No user_id column; rows are operational queue state, not an end-user export/erasure surface.',
  workspace_mutation_fences:
    'Transient operational authority epoch and provider lease state. The row cascades with its user account and is not an end-user export surface.',
  workspace_mutation_reconciliation_receipts:
    'Immutable operator reconciliation receipt with user and actor snapshots plus keyed references. Retained as security evidence after account erasure; not an end-user export/erasure surface.',
  workspace_upload_intents:
    'Immutable user and workspace snapshot for issued upload capabilities. Retained after account erasure as bounded security and object-cleanup evidence; not an end-user export surface.',
  organizations:
    'Brokerage tenancy, not user-scoped personal data. owner_user_id is ON DELETE CASCADE so an owner delete removes the org. Team disband is org-scoped, not per-user export/erasure.',
  org_members:
    'Brokerage membership edge (org_id, user_id). user_id is ON DELETE CASCADE so a member delete removes their membership; an owner delete cascades via the org. Tenancy metadata (role/caps), not exportable personal data.',
  org_invitations:
    'Pending brokerage invites keyed by email (no user FK); rows cascade with the org (org_id ON DELETE CASCADE). Short-lived tenancy state settled by team disband / owner delete, not a per-user export/erasure surface.',
  notifications:
    'Transient in-app notification feed (recipient user_id ON DELETE CASCADE; data is a small system-generated event payload). Derived from source events (member join/leave, cap reached), not user-authored content, and cascades away on user delete. Not a per-user export surface.',
  market_holiday_presets:
    'Market-keyed public holiday reference rows (name, date, market). Shared catalogue content, not user-owned PII; agents opt into applying a preset as an override, which writes their own availability_overrides row.',
  viewing_calendar_events:
    'Join table linking viewings to external calendar event ids. Cascades with viewings; operational sync state, not a separate export surface.',
  photo_classification_usage:
    'Monthly hard-bound counter for unmetered vision classification calls. Operational cost guardrail (user_id/org_id ON DELETE CASCADE); not end-user authored content and not a separate export surface.',
  agent_digest_sends:
    'Idempotency ledger for weekly handled-without-you digests (user_id + kind + period). Operational send bookkeeping, not user-authored content.',
  owner_reports:
    'Generated weekly owner-report rows (listing-scoped, user_id of the agent). System-generated commentary retained with the listing; not a separate portability surface beyond listings.',
  listing_import_batches:
    'Bulk agency-profile import batch headers (user_id/org_id). Operational queue state for fan-out; items are ephemeral work units, not end-user authored content.',
  listing_import_batch_items:
    'Per-URL rows under a bulk import batch. Cascades with the batch; operational work units, not a separate export surface.',
  portal_feed_pulls:
    'Per-user rate-limit / pull log for the public portal feed endpoint. Operational abuse guardrail (user_id, counts, user-agent); not an end-user export surface.',
};

export const USER_DATA_INVENTORY: readonly UserDataInventoryEntry[] = [
  // ── Core account ──────────────────────────────────────────────────────────
  {
    table: 'users',
    ownership: 'direct',
    exportKey: 'user',
    containsPii: true,
    retention: 'account',
    objectKeys: 'profile-assets',
  },
  {
    table: 'accounts',
    ownership: 'direct',
    exportKey: 'accounts',
    containsPii: true,
    retention: 'security-90d',
  },
  {
    table: 'sessions',
    ownership: 'direct',
    exportKey: 'sessions',
    containsPii: true,
    retention: 'security-90d',
  },
  {
    table: 'agent_profile',
    ownership: 'direct',
    exportKey: 'agentProfile',
    containsPii: true,
    retention: 'account',
    objectKeys: 'profile-assets',
  },

  // ── Listings + media children ─────────────────────────────────────────────
  {
    table: 'listings',
    ownership: 'direct',
    exportKey: 'listings',
    containsPii: true,
    retention: 'account',
  },
  {
    table: 'listing_photos',
    ownership: 'listing',
    exportKey: 'listingPhotos',
    containsPii: false,
    retention: 'account',
    objectKeys: 'listing-photos',
  },
  {
    table: 'media_ai_disclosures',
    ownership: 'direct',
    exportKey: 'mediaAiDisclosures',
    containsPii: false,
    retention: 'account',
  },
  {
    table: 'listing_events',
    ownership: 'direct',
    exportKey: 'listingEvents',
    containsPii: false,
    retention: 'security-90d',
  },
  {
    table: 'listing_imports',
    ownership: 'direct',
    exportKey: 'listingImports',
    containsPii: true,
    retention: 'account',
    objectKeys: 'listing-photos',
  },

  // ── Videos + children ─────────────────────────────────────────────────────
  {
    table: 'videos',
    ownership: 'direct',
    exportKey: 'videos',
    containsPii: false,
    retention: 'account',
    objectKeys: 'video-assets',
  },
  {
    table: 'job_steps',
    ownership: 'video',
    exportKey: 'jobSteps',
    containsPii: false,
    retention: 'account',
  },
  {
    table: 'video_events',
    ownership: 'video',
    exportKey: 'videoEvents',
    containsPii: true,
    retention: 'security-90d',
  },

  // ── Conversations / leads / viewings ──────────────────────────────────────
  {
    table: 'conversations',
    ownership: 'direct',
    exportKey: 'conversations',
    containsPii: true,
    retention: 'account',
  },
  {
    table: 'messages',
    ownership: 'conversation',
    exportKey: 'messages',
    containsPii: true,
    retention: 'account',
    objectKeys: 'wa-message-json',
  },
  {
    table: 'conversation_reads',
    ownership: 'conversation',
    exportKey: 'conversationReads',
    containsPii: false,
    retention: 'account',
  },
  {
    table: 'leads',
    ownership: 'direct',
    exportKey: 'leads',
    containsPii: true,
    retention: 'account',
  },
  {
    table: 'match_scores',
    ownership: 'listing',
    exportKey: 'matchScores',
    containsPii: false,
    retention: 'account',
  },
  {
    table: 'lead_events',
    ownership: 'lead',
    exportKey: 'leadEvents',
    containsPii: true,
    retention: 'account',
  },
  {
    table: 'viewings',
    ownership: 'direct',
    exportKey: 'viewings',
    containsPii: true,
    retention: 'account',
  },
  {
    table: 'scheduling_settings',
    ownership: 'direct',
    exportKey: 'schedulingSettings',
    containsPii: false,
    retention: 'account',
  },
  {
    table: 'availability_windows',
    ownership: 'direct',
    exportKey: 'availabilityWindows',
    containsPii: false,
    retention: 'account',
  },
  {
    table: 'availability_overrides',
    ownership: 'direct',
    exportKey: 'availabilityOverrides',
    containsPii: false,
    retention: 'account',
  },
  {
    table: 'agent_calendar_connections',
    ownership: 'direct',
    exportKey: 'agentCalendarConnections',
    containsPii: true,
    retention: 'account',
  },
  {
    table: 'calendar_busy_blocks',
    ownership: 'direct',
    exportKey: 'calendarBusyBlocks',
    containsPii: false,
    retention: 'account',
  },
  {
    table: 'viewing_flow_sessions',
    ownership: 'direct',
    exportKey: 'viewingFlowSessions',
    containsPii: true,
    retention: 'account',
  },

  // ── WhatsApp ──────────────────────────────────────────────────────────────
  {
    table: 'whatsapp_sessions',
    ownership: 'direct',
    exportKey: 'whatsappSessions',
    containsPii: true,
    retention: 'account',
  },

  // ── Marketing studio ──────────────────────────────────────────────────────
  {
    table: 'marketing_posts',
    ownership: 'direct',
    exportKey: 'marketingPosts',
    containsPii: false,
    retention: 'account',
    objectKeys: 'marketing-assets',
  },
  {
    table: 'marketing_post_assets',
    ownership: 'direct',
    exportKey: 'marketingPostAssets',
    containsPii: false,
    retention: 'account',
    objectKeys: 'marketing-assets',
  },
  {
    table: 'marketing_events',
    ownership: 'direct',
    exportKey: 'marketingEvents',
    containsPii: false,
    retention: 'security-90d',
  },
  {
    table: 'marketing_brand_memory',
    ownership: 'direct',
    exportKey: 'marketingBrandMemory',
    containsPii: false,
    retention: 'account',
  },
  {
    table: 'marketing_generation_locks',
    ownership: 'direct',
    exportKey: 'marketingGenerationLocks',
    containsPii: false,
    retention: 'account',
  },

  // ── Ops assistant (signed-in agent) ───────────────────────────────────────
  {
    table: 'ops_assistant_threads',
    ownership: 'direct',
    exportKey: 'opsAssistantThreads',
    containsPii: false,
    retention: 'account',
  },
  {
    table: 'ops_assistant_messages',
    ownership: 'direct',
    exportKey: 'opsAssistantMessages',
    containsPii: true,
    retention: 'account',
  },
  {
    table: 'ops_assistant_tool_calls',
    ownership: 'direct',
    exportKey: 'opsAssistantToolCalls',
    containsPii: false,
    retention: 'account',
  },
  {
    table: 'ops_assistant_feedback',
    ownership: 'direct',
    exportKey: 'opsAssistantFeedback',
    containsPii: false,
    retention: 'account',
  },

  // ── Briefings & escalations ───────────────────────────────────────────────
  {
    table: 'briefing_sends',
    ownership: 'direct',
    exportKey: 'briefingSends',
    containsPii: false,
    retention: 'account',
  },
  {
    // user_id ON DELETE SET NULL; contactEmail/contactName are residual PII.
    table: 'assistant_escalations',
    ownership: 'set-null-pii',
    exportKey: 'assistantEscalations',
    containsPii: true,
    retention: 'security-90d',
  },
] as const;

export function inventoryTables(): string[] {
  return USER_DATA_INVENTORY.map((e) => e.table);
}

export function inventoryByOwnership(
  ownership: UserDataInventoryEntry['ownership'],
): UserDataInventoryEntry[] {
  return USER_DATA_INVENTORY.filter((e) => e.ownership === ownership);
}

export function inventoryWithObjectKeys(): UserDataInventoryEntry[] {
  return USER_DATA_INVENTORY.filter((e) => e.objectKeys !== undefined);
}

export function inventoryContainingPii(): UserDataInventoryEntry[] {
  return USER_DATA_INVENTORY.filter((e) => e.containsPii);
}
