import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const videoStatusEnum = pgEnum('video_status', [
  'queued',
  'processing',
  'ready',
  'failed',
]);
export const inputTypeEnum = pgEnum('input_type', ['url', 'upload']);
export const vibeEnum = pgEnum('vibe', ['cinematic', 'warm', 'modern']);
export const jobStepEnum = pgEnum('job_step', [
  'ingest',
  'clips',
  'voiceover',
  'overlay',
  'closing',
  'assemble',
  'upload',
]);
export const jobStepStatusEnum = pgEnum('job_step_status', [
  'pending',
  'running',
  'done',
  'failed',
]);

export const propertyTypeEnum = pgEnum('property_type', [
  'apartment', 'house', 'ph', 'land',
  'office', 'commercial', 'warehouse',
]);

export const operationTypeEnum = pgEnum('operation_type', [
  'sale', 'rent', 'temporary',
]);

export const marketCodeEnum = pgEnum('market_code', ['AR', 'BR', 'UAE', 'US', 'MX', 'ES', 'UK']);
export type MarketCode = (typeof marketCodeEnum.enumValues)[number];

export const agentFocusEnum = pgEnum('agent_focus', ['buyer_side', 'listing_side', 'both']);
export type AgentFocus = (typeof agentFocusEnum.enumValues)[number];

// ───────────────────────────────────────────────────────────────────────────
// Brokerage teams (multi-tenancy). A user belongs to at most one ACTIVE
// organization (users.active_org_id, nullable). Null = solo operator (the
// original product, untouched). The org layer is purely additive: it activates
// only when a user creates or joins a team. Money is scoped per credit_ledger
// row via credit_ledger.org_id (null = personal scope). See migration 0073.
// ───────────────────────────────────────────────────────────────────────────
export const orgRoleEnum = pgEnum('org_role', ['manager', 'agent', 'viewer']);
export const orgMemberStatusEnum = pgEnum('org_member_status', [
  'active',
  'removed',
]);
export const orgInvitationStatusEnum = pgEnum('org_invitation_status', [
  'pending',
  'accepted',
  'revoked',
  'expired',
]);

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  emailVerified: timestamp('email_verified', { withTimezone: true }),
  // Auth.js adapter display-name column (distinct from brandName): the
  // @auth/drizzle-adapter writes `name` when creating a user from an OAuth
  // provider. AdapterUser.name is `string | null`, so this is nullable.
  name: text('name'),
  image: text('image'),
  // Preferred UI locale (one of @reeltor/i18n's locales: 'en' | 'es-AR' |
  // 'pt-BR'). Seeded at sign-up from the NEXT_LOCALE cookie (createUser event)
  // and kept fresh by ensureUser() on each authenticated request. Lets
  // locale-unaware senders (Stripe webhook, the video worker, the welcome
  // email) build links and copy in the recipient's language. Null until the
  // user's first localed request. See migration 0022.
  locale: text('locale'),
  brandName: text('brand_name'),
  brandLogoR2Key: text('brand_logo_r2_key'),
  // Set the first time the user receives a non-sample lead (via the public
  // contact form). Drives the one-time first-lead celebration toast and the
  // matching email. Null = the user has never received a real lead. See
  // migration 0004 and the gate in the contact server actions.
  firstLeadCelebratedAt: timestamp('first_lead_celebrated_at', {
    withTimezone: true,
  }),
  // Marketing email suppression (CAN-SPAM / RFC 8058 opt-out). Set the moment a
  // user clicks the unsubscribe link in a promotional nudge (one-click POST or
  // the human GET footer link). Null = still opted in. The activation-sweep
  // finders exclude any user where this IS NOT NULL, so suppression takes
  // effect on the very next sweep. ONLY governs promotional email (the two
  // activation nudges); transactional email (magic link, receipts, lead/
  // escalation/viewing alerts, video-ready/failed, welcome, dunning, usage
  // warnings) is sent regardless. See migration 0034.
  marketingOptOutAt: timestamp('marketing_opt_out_at', {
    withTimezone: true,
  }),
  // Self-hosted credentials auth & access control.
  passwordHash: text('password_hash'),
  passwordUpdatedAt: timestamp('password_updated_at', { withTimezone: true }),
  role: text('role').$type<'admin' | 'member'>().notNull().default('member'),
  sessionVersion: integer('session_version').notNull().default(1),
  failedLoginAttempts: integer('failed_login_attempts').notNull().default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  isDemo: boolean('is_demo').notNull().default(false),
  // Teams: the user's currently-active organization. Null = solo mode (no team).
  // Set when a user creates or joins a team, cleared on removal / leaving.
  activeOrgId: uuid('active_org_id').references(
    (): import('drizzle-orm/pg-core').AnyPgColumn => organizations.id,
    { onDelete: 'set null' },
  ),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
}, (t) => ({
  roleCheck: check('users_role_check', sql`${t.role} IN ('admin', 'member')`),
}));

export const accounts = pgTable(
  'accounts',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    provider: text('provider').notNull(),
    providerAccountId: text('provider_account_id').notNull(),
    refresh_token: text('refresh_token'),
    access_token: text('access_token'),
    expires_at: integer('expires_at'),
    token_type: text('token_type'),
    scope: text('scope'),
    id_token: text('id_token'),
    session_state: text('session_state'),
  },
  (account) => ({
    pk: primaryKey({ columns: [account.provider, account.providerAccountId] }),
  }),
);

// Auth.js adapter table. Unused at runtime under the JWT session strategy
// (sessions live in the JWT, not the DB), but the Drizzle adapter requires
// the table object to be provided, so it is defined and migrated.
export const sessions = pgTable('sessions', {
  sessionToken: text('session_token').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  expires: timestamp('expires', { withTimezone: true }).notNull(),
});

export const verificationTokens = pgTable(
  'verification_tokens',
  {
    identifier: text('identifier').notNull(),
    token: text('token').notNull(),
    expires: timestamp('expires', { withTimezone: true }).notNull(),
  },
  (vt) => ({
    pk: primaryKey({ columns: [vt.identifier, vt.token] }),
  }),
);

// A brokerage / team. The owner (a manager) holds the Stripe subscription that
// funds the shared credit pool. Plan defaults to 'custom' (the team tier).
// One owned org per user is enforced by a UNIQUE index on owner_user_id.
export const organizations = pgTable(
  'organizations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    // The company brand stamped on every team member's generated videos/posts
    // so the whole brokerage ships consistently branded output. Nullable: an
    // un-branded org falls back to each member's personal brandName (today's
    // behavior). Owner-editable on the Team page.
    brandName: text('brand_name'),
    slug: text('slug').notNull().unique(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // CRM-06: owner-only visibility. 'org' = managers/viewers see everything;
    // 'assigned' = each member only sees their own rows (unowned stays visible).
    leadVisibility: text('lead_visibility')
      .$type<'org' | 'assigned'>()
      .notNull()
      .default('org'),
    clientVisibility: text('client_visibility')
      .$type<'org' | 'assigned'>()
      .notNull()
      .default('org'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    // One owned org per user: the owner's workspace IS the team. Grants stamp
    // org_id from this lookup, so it must be deterministic (unique owner).
    ownerUnique: uniqueIndex('organizations_owner_unique').on(t.ownerUserId),
    slugCheck: check(
      'organizations_slug_format',
      sql`${t.slug} ~ '^[a-z0-9][a-z0-9-]*$'`,
    ),
    leadVisibilityCheck: check(
      'organizations_lead_visibility_check',
      sql`${t.leadVisibility} IN ('org', 'assigned')`,
    ),
    clientVisibilityCheck: check(
      'organizations_client_visibility_check',
      sql`${t.clientVisibility} IN ('org', 'assigned')`,
    ),
  }),
);

// Membership of a user in an org, with role and optional per-agent monthly
// credit caps (null = uncapped). Caps are enforced inside spend() for the
// video/message/touchup kinds only; staging/voice/post are never capped in v1.
export const orgMembers = pgTable(
  'org_members',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: orgRoleEnum('role').notNull().default('agent'),
    status: orgMemberStatusEnum('status').notNull().default('active'),
    monthlyVideoCap: integer('monthly_video_cap'),
    monthlyMessageCap: integer('monthly_message_cap'),
    monthlyTouchupCap: integer('monthly_touchup_cap'),
    // CRM-04: agent availability for round-robin lead assignment. Default true
    // preserves today's behaviour for every existing member.
    acceptingLeads: boolean('accepting_leads').notNull().default(true),
    lastAssignedAt: timestamp('last_assigned_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    orgUserUnique: uniqueIndex('org_members_org_user_unique').on(
      t.orgId,
      t.userId,
    ),
    userIdx: index('org_members_user_idx').on(t.userId),
    orgIdx: index('org_members_org_idx').on(t.orgId),
    // v1 policy: at most ONE active membership per user, TOTAL (content tables
    // carry no org stamps, so dual membership would make offboarding a
    // cross-tenant seizure). The app checks this, but createOrganization's
    // pre-transaction guard races a concurrent invite-accept; this partial
    // unique index closes that TOCTOU as a hard constraint. Partial so multiple
    // 'removed' rows (leave/re-join history) never collide.
    oneActivePerUser: uniqueIndex('org_members_one_active_per_user')
      .on(t.userId)
      .where(sql`${t.status} = 'active'`),
  }),
);

export const WORKSPACE_MUTATION_FENCE_PHASES = [
  'reserved',
  'provider_in_flight',
  'resolution_required',
] as const;
export type WorkspaceMutationFencePhase =
  (typeof WORKSPACE_MUTATION_FENCE_PHASES)[number];

/**
 * One durable authorization epoch + optional provider-mutation lease per actor.
 * A deletion trigger fail-closes while the row has an open lease; once idle,
 * the row follows its user by cascade so ordinary user cleanup stays simple.
 */
export const workspaceMutationFences = pgTable(
  'workspace_mutation_fences',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    authorityEpoch: bigint('authority_epoch', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    leaseToken: uuid('lease_token'),
    operationKey: text('operation_key'),
    kind: text('kind'),
    phase: text('phase').$type<WorkspaceMutationFencePhase>(),
    capturedScopeKind: text('captured_scope_kind').$type<'personal' | 'organization'>(),
    capturedOrgId: uuid('captured_org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    capturedRole: orgRoleEnum('captured_role'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    leaseTokenUnique: uniqueIndex('workspace_mutation_fences_lease_token_unique')
      .on(t.leaseToken)
      .where(sql`${t.leaseToken} IS NOT NULL`),
    reservedExpiryIdx: index('workspace_mutation_fences_reserved_expiry_idx')
      .on(t.leaseExpiresAt)
      .where(sql`${t.phase} = 'reserved'`),
    phaseCheck: check(
      'workspace_mutation_fences_phase_check',
      sql`${t.phase} IS NULL OR ${t.phase} IN ('reserved', 'provider_in_flight', 'resolution_required')`,
    ),
    coherentCheck: check(
      'workspace_mutation_fences_coherent_check',
      sql`(
        ${t.leaseToken} IS NULL
        AND ${t.operationKey} IS NULL
        AND ${t.kind} IS NULL
        AND ${t.phase} IS NULL
        AND ${t.capturedScopeKind} IS NULL
        AND ${t.capturedOrgId} IS NULL
        AND ${t.capturedRole} IS NULL
        AND ${t.leaseExpiresAt} IS NULL
        AND ${t.heartbeatAt} IS NULL
        AND ${t.startedAt} IS NULL
      ) OR (
        ${t.leaseToken} IS NOT NULL
        AND ${t.operationKey} IS NOT NULL
        AND ${t.kind} IS NOT NULL
        AND ${t.phase} IS NOT NULL
        AND ${t.capturedScopeKind} IS NOT NULL
        AND ${t.leaseExpiresAt} IS NOT NULL
        AND ${t.heartbeatAt} IS NOT NULL
        AND ${t.startedAt} IS NOT NULL
        AND (
          (${t.capturedScopeKind} = 'personal' AND ${t.capturedOrgId} IS NULL AND ${t.capturedRole} IS NULL)
          OR
          (${t.capturedScopeKind} = 'organization' AND ${t.capturedOrgId} IS NOT NULL AND ${t.capturedRole} IS NOT NULL)
        )
      )`,
    ),
  }),
);

export type WorkspaceMutationFence = typeof workspaceMutationFences.$inferSelect;

/**
 * Durable exact-identity receipt for an operator-reconciled workspace
 * mutation. The active fence intentionally clears its bearer token on
 * settlement; this receipt retains only the SHA-256 reference so a matching
 * retry can repair a missing completion audit without reopening the mutation.
 */
export const workspaceMutationReconciliationReceipts = pgTable(
  'workspace_mutation_reconciliation_receipts',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    authorityEpoch: bigint('authority_epoch', { mode: 'bigint' }).notNull(),
    leaseReference: text('lease_reference').notNull(),
    outcome: text('outcome')
      .$type<'confirmed_success' | 'confirmed_failure'>()
      .notNull(),
    kind: text('kind').notNull(),
    reconciledAt: timestamp('reconciled_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    pk: primaryKey({
      name: 'workspace_mutation_reconciliation_receipts_pk',
      columns: [t.userId, t.authorityEpoch, t.leaseReference],
    }),
    leaseReferenceCheck: check(
      'workspace_mutation_reconciliation_receipts_lease_ref_check',
      sql`${t.leaseReference} ~ '^[a-f0-9]{64}$'`,
    ),
    outcomeCheck: check(
      'workspace_mutation_reconciliation_receipts_outcome_check',
      sql`${t.outcome} IN ('confirmed_success', 'confirmed_failure')`,
    ),
  }),
);
export type WorkspaceMutationReconciliationReceipt =
  typeof workspaceMutationReconciliationReceipts.$inferSelect;

export const WORKSPACE_UPLOAD_INTENT_PURPOSES = ['generic', 'voice'] as const;
export type WorkspaceUploadIntentPurpose =
  (typeof WORKSPACE_UPLOAD_INTENT_PURPOSES)[number];
export const WORKSPACE_UPLOAD_INTENT_STATUSES = [
  'issued',
  'reserved',
  'provider_in_flight',
  'consumed',
  'quarantined',
] as const;
export type WorkspaceUploadIntentStatus =
  (typeof WORKSPACE_UPLOAD_INTENT_STATUSES)[number];

/**
 * Durable authority snapshot for a presigned PUT bearer capability. Snapshot
 * identifiers intentionally have no FK so cleanup survives account/org erase.
 */
export const workspaceUploadIntents = pgTable(
  'workspace_upload_intents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    intentToken: uuid('intent_token').notNull().defaultRandom(),
    userIdSnapshot: uuid('user_id_snapshot').notNull(),
    capturedScopeKind: text('captured_scope_kind')
      .$type<'personal' | 'organization'>()
      .notNull(),
    capturedOrgId: uuid('captured_org_id'),
    capturedRole: orgRoleEnum('captured_role'),
    authorityEpoch: bigint('authority_epoch', { mode: 'bigint' }).notNull(),
    objectKey: text('object_key').notNull(),
    purpose: text('purpose').$type<WorkspaceUploadIntentPurpose>().notNull(),
    expectedContentType: text('expected_content_type').notNull(),
    expectedBytes: bigint('expected_bytes', { mode: 'number' }).notNull(),
    status: text('status')
      .$type<WorkspaceUploadIntentStatus>()
      .notNull()
      .default('issued'),
    reservationToken: uuid('reservation_token'),
    reservationExpiresAt: timestamp('reservation_expires_at', { withTimezone: true }),
    providerStartedAt: timestamp('provider_started_at', { withTimezone: true }),
    cleanupJobId: uuid('cleanup_job_id'),
    issuedAt: timestamp('issued_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    quarantinedAt: timestamp('quarantined_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    tokenUnique: uniqueIndex('workspace_upload_intents_token_unique').on(
      t.intentToken,
    ),
    objectKeyUnique: uniqueIndex('workspace_upload_intents_object_key_unique').on(
      t.objectKey,
    ),
    userStatusExpiryIdx: index(
      'workspace_upload_intents_user_status_expiry_idx',
    ).on(t.userIdSnapshot, t.status, t.expiresAt),
    purposeCheck: check(
      'workspace_upload_intents_purpose_check',
      sql`${t.purpose} IN ('generic','voice')`,
    ),
    statusCheck: check(
      'workspace_upload_intents_status_check',
      sql`${t.status} IN ('issued','reserved','provider_in_flight','consumed','quarantined')`,
    ),
    bytesCheck: check(
      'workspace_upload_intents_expected_bytes_check',
      sql`${t.expectedBytes} >= 0`,
    ),
    expiryCheck: check(
      'workspace_upload_intents_expiry_check',
      sql`${t.expiresAt} > ${t.issuedAt}`,
    ),
    scopeCheck: check(
      'workspace_upload_intents_scope_check',
      sql`(
        (${t.capturedScopeKind} = 'personal' AND ${t.capturedOrgId} IS NULL AND ${t.capturedRole} IS NULL)
        OR
        (${t.capturedScopeKind} = 'organization' AND ${t.capturedOrgId} IS NOT NULL AND ${t.capturedRole} IS NOT NULL)
      )`,
    ),
    lifecycleCheck: check(
      'workspace_upload_intents_lifecycle_check',
      sql`(
        (${t.status} = 'issued' AND ${t.reservationToken} IS NULL AND ${t.reservationExpiresAt} IS NULL AND ${t.providerStartedAt} IS NULL AND ${t.consumedAt} IS NULL AND ${t.quarantinedAt} IS NULL AND ${t.cleanupJobId} IS NOT NULL)
        OR
        (${t.status} = 'reserved' AND ${t.reservationToken} IS NOT NULL AND ${t.reservationExpiresAt} IS NOT NULL AND ${t.providerStartedAt} IS NULL AND ${t.consumedAt} IS NULL AND ${t.quarantinedAt} IS NULL AND ${t.cleanupJobId} IS NOT NULL)
        OR
        (${t.status} = 'provider_in_flight' AND ${t.reservationToken} IS NOT NULL AND ${t.reservationExpiresAt} IS NULL AND ${t.providerStartedAt} IS NOT NULL AND ${t.consumedAt} IS NULL AND ${t.quarantinedAt} IS NULL AND ${t.cleanupJobId} IS NOT NULL)
        OR
        (${t.status} = 'consumed' AND ${t.reservationToken} IS NULL AND ${t.reservationExpiresAt} IS NULL AND ${t.providerStartedAt} IS NULL AND ${t.consumedAt} IS NOT NULL AND ${t.quarantinedAt} IS NULL AND ${t.cleanupJobId} IS NULL)
        OR
        (${t.status} = 'quarantined' AND ${t.reservationToken} IS NULL AND ${t.reservationExpiresAt} IS NULL AND ${t.providerStartedAt} IS NULL AND ${t.consumedAt} IS NULL AND ${t.quarantinedAt} IS NOT NULL AND ${t.cleanupJobId} IS NOT NULL)
      )`,
    ),
  }),
);

export type WorkspaceUploadIntent = typeof workspaceUploadIntents.$inferSelect;

// Pending email invitations. Explicit accept via /app/team/join?token=; a
// brand-new user created from an invited email auto-joins the most recent
// pending invite. One live pending invite per (org, lowercased email).
export const orgInvitations = pgTable(
  'org_invitations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: orgRoleEnum('role').notNull().default('agent'),
    token: text('token').notNull().unique(),
    status: orgInvitationStatusEnum('status').notNull().default('pending'),
    invitedByUserId: uuid('invited_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  },
  (t) => ({
    orgIdx: index('org_invitations_org_idx').on(t.orgId),
    emailIdx: index('org_invitations_email_idx').on(t.email),
    // At most one PENDING invite per (org, email). Re-inviting upserts this row
    // (refreshes role/token/expiry) instead of duplicating. Partial so
    // accepted/revoked/expired rows for the same pair don't collide.
    pendingUnique: uniqueIndex('org_invitations_pending_unique')
      .on(t.orgId, t.email)
      .where(sql`${t.status} = 'pending'`),
  }),
);

export type Organization = typeof organizations.$inferSelect;
export type NewOrganization = typeof organizations.$inferInsert;
export type OrgMember = typeof orgMembers.$inferSelect;
export type NewOrgMember = typeof orgMembers.$inferInsert;
export type OrgInvitation = typeof orgInvitations.$inferSelect;
export type NewOrgInvitation = typeof orgInvitations.$inferInsert;
export type OrgRole = (typeof orgRoleEnum.enumValues)[number];
export type OrgMemberStatus = (typeof orgMemberStatusEnum.enumValues)[number];
export type OrgInvitationStatus =
  (typeof orgInvitationStatusEnum.enumValues)[number];

export const videos = pgTable(
  'videos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Rotate for every paid render attempt so stale jobs cannot settle a retry.
    attemptToken: uuid('attempt_token').notNull().defaultRandom(),
    // Set once by 0079 for pre-fence rows. Retained legacy BullMQ jobs may use
    // it only while the current attempt token still matches this marker.
    legacyAttemptToken: uuid('legacy_attempt_token'),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    listingId: uuid('listing_id').references(() => listings.id, { onDelete: 'set null' }),
    musicTrackId: text('music_track_id'),
    // Per-video voiceover language. Null → resolve from the agent's profile
    // locale, then fall back to 'en'. One of @reeltor/pipeline's SUPPORTED_LANGUAGES.
    language: text('language'),
    // Per-video closing-card style template id. Null → agent's profile default,
    // then the built-in DEFAULT_CLOSING_TEMPLATE.
    closingCardTemplate: text('closing_card_template'),
    publicSlug: text('public_slug').unique(),
    status: videoStatusEnum('status').notNull().default('queued'),
    inputType: inputTypeEnum('input_type').notNull(),
    sourceUrl: text('source_url'),
    sourcePhotos: jsonb('source_photos')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    listingMeta: jsonb('listing_meta')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    vibe: vibeEnum('vibe').notNull().default('cinematic'),
    voiceover: boolean('voiceover').notNull().default(true),
    aspectRatios: text('aspect_ratios')
      .array()
      .notNull()
      .default(sql`ARRAY['16:9','9:16']::text[]`),
    outputStreamableUrl: text('output_streamable_url'),
    outputMasterR2Key: text('output_master_r2_key'),
    outputPortraitR2Key: text('output_portrait_r2_key'),
    // Per-aspect-ratio derivative R2 keys (cropped from the 16:9 master via
    // ffmpeg). Nullable so older rows + per-derivation failures don't break
    // the job. Migration: 0004_videos_aspect_keys.sql.
    r2Key9x16: text('r2_key_9x16'),
    r2Key1x1: text('r2_key_1x1'),
    // WhatsApp-deliverable cut: 720p H.264/AAC, <= 30s, <= 16MB. Nullable for
    // every row rendered before 2026-07-24 and for any render where the cut
    // failed (a failed cut degrades to the master, it never fails the video).
    r2KeyWhatsapp: text('r2_key_whatsapp'),
    whatsappCutBytes: integer('whatsapp_cut_bytes'),
    whatsappCutSeconds: integer('whatsapp_cut_seconds'),
    // 16:9 with the brand layer omitted, for portal listing media.
    r2Key16x9Unbranded: text('r2_key_16x9_unbranded'),
    error: text('error'),
    errorDisplay: text('error_display'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => ({
    orgUserCreatedIdx: index('videos_org_user_created_idx').on(
      t.orgId,
      t.userId,
      t.createdAt,
    ),
    userIdIdx: index('videos_user_id_idx').on(t.userId),
    userCreatedIdx: index('videos_user_created_idx').on(t.userId, t.createdAt),
    listingIdIdx: index('videos_listing_id_idx')
      .on(t.listingId)
      .where(sql`${t.listingId} IS NOT NULL`),
    whatsappCutBytesCheck: check(
      'videos_whatsapp_cut_bytes_check',
      sql`${t.whatsappCutBytes} IS NULL OR ${t.whatsappCutBytes} > 0`,
    ),
  }),
);

export const jobSteps = pgTable(
  'job_steps',
  {
    id: bigserial('id', { mode: 'bigint' }).primaryKey(),
    videoId: uuid('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    step: jobStepEnum('step').notNull(),
    status: jobStepStatusEnum('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    error: text('error'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => ({
    videoIdIdx: index('job_steps_video_id_idx').on(t.videoId),
  }),
);

export const videoEvents = pgTable(
  'video_events',
  {
    id: bigserial('id', { mode: 'bigint' }).primaryKey(),
    videoId: uuid('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    event: text('event').notNull(),
    referrer: text('referrer'),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    videoIdIdx: index('video_events_video_id_idx').on(t.videoId),
  }),
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Video = typeof videos.$inferSelect;
export type NewVideo = typeof videos.$inferInsert;
export type JobStep = typeof jobSteps.$inferSelect;
export type NewJobStep = typeof jobSteps.$inferInsert;
export type VideoEvent = typeof videoEvents.$inferSelect;
export type NewVideoEvent = typeof videoEvents.$inferInsert;

// ───────────────────────────────────────────────────────────────────────────────
// Transactional job outbox (migration 0068)
// Domain row + outbox row commit together; worker publishes to BullMQ.
// Query API lands in Task 4 — schema must exist now.
// ───────────────────────────────────────────────────────────────────────────────

export const JOB_OUTBOX_STATUSES = [
  'pending',
  'publishing',
  'published',
  'failed',
] as const;
export type JobOutboxStatus = (typeof JOB_OUTBOX_STATUSES)[number];

export const jobOutbox = pgTable(
  'job_outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    topic: text('topic').notNull(),
    dedupeKey: text('dedupe_key').notNull().unique(),
    payload: jsonb('payload').notNull(),
    status: text('status').$type<JobOutboxStatus>().notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    availableAt: timestamp('available_at', { withTimezone: true }).notNull(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    claimToken: uuid('claim_token'),
    claimedBy: text('claimed_by'),
    lastError: text('last_error'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    // Claim sweep: pending/publishing rows whose lease/backoff has elapsed.
    claimIdx: index('job_outbox_claim_idx')
      .on(t.availableAt, t.createdAt)
      .where(sql`${t.status} IN ('pending', 'publishing')`),
    publishingOwnerIdx: index('job_outbox_publishing_owner_idx')
      .on(t.claimedBy, t.claimToken)
      .where(sql`${t.status} = 'publishing'`),
    statusCheck: check(
      'job_outbox_status_check',
      sql`${t.status} IN ('pending', 'publishing', 'published', 'failed')`,
    ),
  }),
);

export type JobOutbox = typeof jobOutbox.$inferSelect;
export type NewJobOutbox = typeof jobOutbox.$inferInsert;

// ───────────────────────────────────────────────────────────────────────────────
// Marketing Posts — generated social-media asset sets (image + caption)
// ───────────────────────────────────────────────────────────────────────────────

export const marketingPosts = pgTable(
  'marketing_posts',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    listingId: uuid('listing_id').references(() => listings.id, {
      onDelete: 'set null',
    }),
    // App-level template ids live in apps/web/src/lib/marketing/model.ts.
    template: text('template').notNull(),
    // Generation is synchronous; scheduling/publishing are manual workflow states.
    status: text('status').notNull().default('ready'),
    language: text('language'),
    caption: text('caption'),
    hashtags: text('hashtags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    heroPhotoR2Key: text('hero_photo_r2_key'),
    r2Key1x1: text('r2_key_1x1'),
    r2Key9x16: text('r2_key_9x16'),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    reminderSentAt: timestamp('reminder_sent_at', { withTimezone: true }),
    reminderClaimedAt: timestamp('reminder_claimed_at', { withTimezone: true }),
    reminderClaimToken: text('reminder_claim_token'),
    captionUpdatedAt: timestamp('caption_updated_at', { withTimezone: true }),
    generationMeta: jsonb('generation_meta').$type<Record<string, unknown>>(),
    listingSnapshot: jsonb('listing_snapshot').$type<Record<string, unknown>>(),
    templateInputs: jsonb('template_inputs').$type<Record<string, unknown>>(),
    requestId: text('request_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    orgUserCreatedIdx: index('marketing_posts_org_user_created_idx').on(
      t.orgId,
      t.userId,
      t.createdAt,
    ),
    userCreatedIdx: index('marketing_posts_user_created_idx').on(
      t.userId,
      t.createdAt,
    ),
    userScheduledIdx: index('marketing_posts_user_scheduled_idx').on(
      t.userId,
      t.scheduledAt,
    ),
    userRequestUnique: uniqueIndex('marketing_posts_user_request_unique')
      .on(t.userId, t.requestId)
      .where(sql`${t.orgId} IS NULL AND ${t.requestId} IS NOT NULL`),
    orgRequestUnique: uniqueIndex('marketing_posts_org_request_unique')
      .on(t.orgId, t.requestId)
      .where(sql`${t.orgId} IS NOT NULL AND ${t.requestId} IS NOT NULL`),
    dueReminderIdx: index('marketing_posts_due_reminder_idx')
      .on(t.scheduledAt)
      .where(sql`${t.status} = 'scheduled' AND ${t.reminderSentAt} IS NULL`),
    reminderClaimIdx: index('marketing_posts_reminder_claim_idx')
      .on(t.reminderClaimedAt)
      .where(sql`${t.status} = 'scheduled' AND ${t.reminderSentAt} IS NULL`),
  }),
);

export const marketingPostAssets = pgTable(
  'marketing_post_assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    postId: uuid('post_id')
      .notNull()
      .references(() => marketingPosts.id, { onDelete: 'cascade' }),
    aspect: text('aspect').notNull(),
    r2Key: text('r2_key').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    contentType: text('content_type').notNull().default('image/png'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    postAspectUnique: uniqueIndex(
      'marketing_post_assets_post_aspect_unique',
    ).on(t.postId, t.aspect),
    postIdx: index('marketing_post_assets_post_idx').on(t.postId),
  }),
);

export type MarketingPost = typeof marketingPosts.$inferSelect;
export type NewMarketingPost = typeof marketingPosts.$inferInsert;
export type MarketingPostAsset = typeof marketingPostAssets.$inferSelect;
export type NewMarketingPostAsset = typeof marketingPostAssets.$inferInsert;

export const marketingEvents = pgTable(
  'marketing_events',
  {
    id: bigserial('id', { mode: 'bigint' }).primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    listingId: uuid('listing_id').references(() => listings.id, {
      onDelete: 'set null',
    }),
    postId: uuid('post_id').references(() => marketingPosts.id, {
      onDelete: 'set null',
    }),
    event: text('event').notNull(),
    opportunityType: text('opportunity_type'),
    template: text('template'),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    orgUserCreatedIdx: index('marketing_events_org_user_created_idx').on(
      t.orgId,
      t.userId,
      t.createdAt,
    ),
    userCreatedIdx: index('marketing_events_user_created_idx').on(
      t.userId,
      t.createdAt,
    ),
    postCreatedIdx: index('marketing_events_post_created_idx').on(
      t.postId,
      t.createdAt,
    ),
    listingCreatedIdx: index('marketing_events_listing_created_idx').on(
      t.listingId,
      t.createdAt,
    ),
  }),
);

export const marketingBrandMemory = pgTable(
  'marketing_brand_memory',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    voiceSummary: text('voice_summary'),
    preferredCtas: text('preferred_ctas')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    preferredHashtags: text('preferred_hashtags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    bannedPhrases: text('banned_phrases')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    successfulPhrases: text('successful_phrases')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    lastGeneratedAt: timestamp('last_generated_at', { withTimezone: true }),
    lastEditedAt: timestamp('last_edited_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    personalUserUnique: uniqueIndex('marketing_brand_memory_personal_user_unique')
      .on(t.userId)
      .where(sql`${t.orgId} IS NULL`),
    orgUserUnique: uniqueIndex('marketing_brand_memory_org_user_unique')
      .on(t.orgId, t.userId)
      .where(sql`${t.orgId} IS NOT NULL`),
  }),
);

export type MarketingEvent = typeof marketingEvents.$inferSelect;
export type NewMarketingEvent = typeof marketingEvents.$inferInsert;
export type MarketingBrandMemory = typeof marketingBrandMemory.$inferSelect;
export type NewMarketingBrandMemory =
  typeof marketingBrandMemory.$inferInsert;

export const MARKETING_GENERATION_PROVIDER_STAGES = [
  'touchup_provider',
  'campaign_provider',
] as const;
export type MarketingGenerationProviderStage =
  (typeof MARKETING_GENERATION_PROVIDER_STAGES)[number];
export const MARKETING_GENERATION_PROVIDER_OPERATIONS = [
  'touchup',
  'campaign_brief',
  'campaign_copy_recommended',
  'campaign_copy_emotional',
  'campaign_copy_direct',
] as const;
export type MarketingGenerationProviderOperation =
  (typeof MARKETING_GENERATION_PROVIDER_OPERATIONS)[number];
export type MarketingGenerationPersistedProviderOperation =
  | MarketingGenerationProviderOperation
  | 'legacy_campaign';

export const marketingGenerationLocks = pgTable(
  'marketing_generation_locks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    requestId: text('request_id').notNull(),
    lockedAt: timestamp('locked_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Once a provider call may have escaped, this intent is never eligible
    // for TTL takeover. An operator must reconcile the ambiguous outcome and
    // settle the exact generation token before another call can begin.
    providerStartedAt: timestamp('provider_started_at', { withTimezone: true }),
    providerStage: text('provider_stage').$type<MarketingGenerationProviderStage>(),
    providerOperation: text(
      'provider_operation',
    ).$type<MarketingGenerationPersistedProviderOperation>(),
    // New generations bind this domain intent to the common authorization
    // fence before any paid work. Null is retained only for rolling-deploy and
    // legacy ambiguous rows created before migration 0086.
    workspaceLeaseToken: uuid('workspace_lease_token'),
    workspaceAuthorityEpoch: bigint('workspace_authority_epoch', {
      mode: 'bigint',
    }),
  },
  (t) => ({
    personalUserUnique: uniqueIndex('marketing_generation_locks_personal_user_unique')
      .on(t.userId)
      .where(sql`${t.orgId} IS NULL`),
    orgUserUnique: uniqueIndex('marketing_generation_locks_org_user_unique')
      .on(t.orgId, t.userId)
      .where(sql`${t.orgId} IS NOT NULL`),
    lockedAtIdx: index('marketing_generation_locks_locked_at_idx').on(
      t.lockedAt,
    ),
    workspaceLeaseUnique: uniqueIndex(
      'marketing_generation_locks_workspace_lease_unique',
    )
      .on(t.workspaceLeaseToken)
      .where(sql`${t.workspaceLeaseToken} IS NOT NULL`),
    workspaceLeaseBindingCheck: check(
      'marketing_generation_locks_workspace_lease_binding_check',
      sql`(
        ${t.workspaceLeaseToken} IS NULL
        AND ${t.workspaceAuthorityEpoch} IS NULL
      ) OR (
        ${t.workspaceLeaseToken} IS NOT NULL
        AND ${t.workspaceAuthorityEpoch} IS NOT NULL
      )`,
    ),
    providerStageCheck: check(
      'marketing_generation_locks_provider_stage_check',
      sql`${t.providerStage} IS NULL OR ${t.providerStage} IN ('touchup_provider', 'campaign_provider')`,
    ),
    providerOperationCheck: check(
      'marketing_generation_locks_provider_operation_check',
      sql`COALESCE((
        ${t.providerStage} IS NULL
        AND ${t.providerOperation} IS NULL
      ) OR (
        ${t.providerStage} = 'touchup_provider'
        AND ${t.providerOperation} = 'touchup'
      ) OR (
        ${t.providerStage} = 'campaign_provider'
        AND ${t.providerOperation} IN (
          'campaign_brief',
          'campaign_copy_recommended',
          'campaign_copy_emotional',
          'campaign_copy_direct'
        )
      ),
      false)`,
    ),
    stageBindingCheck: check(
      'marketing_generation_locks_stage_binding_check',
      sql`${t.providerStage} IS NULL OR (${t.providerStartedAt} IS NOT NULL AND ${t.providerStage} IN ('touchup_provider', 'campaign_provider'))`,
    ),
  }),
);
export type MarketingGenerationLock =
  typeof marketingGenerationLocks.$inferSelect;
export type NewMarketingGenerationLock =
  typeof marketingGenerationLocks.$inferInsert;

export const MARKETING_GENERATION_RECONCILIATION_OUTCOMES = [
  'confirmed_failure',
  'confirmed_success',
] as const;
export type MarketingGenerationReconciliationOutcome =
  (typeof MARKETING_GENERATION_RECONCILIATION_OUTCOMES)[number];

/**
 * Immutable terminal receipts for ambiguous marketing generations. The raw
 * request id, common lease token, and provider response are deliberately not
 * retained; only versioned keyed-HMAC request/paid references, high-entropy
 * UUID references, and bounded operator evidence are stored.
 */
export const marketingGenerationReconciliations = pgTable(
  'marketing_generation_reconciliations',
  {
    generationReference: text('generation_reference').primaryKey(),
    userId: uuid('user_id_snapshot').notNull(),
    orgId: uuid('org_id_snapshot'),
    requestReference: text('request_reference').notNull(),
    workspaceAuthorityEpoch: bigint('workspace_authority_epoch', {
      mode: 'bigint',
    }),
    workspaceLeaseReference: text('workspace_lease_reference'),
    ambiguousStage: text('ambiguous_stage').$type<MarketingGenerationProviderStage>(),
    ambiguousOperation: text(
      'ambiguous_operation',
    ).$type<MarketingGenerationPersistedProviderOperation>(),
    outcome: text('outcome')
      .$type<MarketingGenerationReconciliationOutcome>()
      .notNull(),
    reason: text('reason').notNull(),
    actorUserId: uuid('actor_user_id_snapshot').notNull(),
    actorEmail: text('actor_email_snapshot').notNull(),
    reconciledAt: timestamp('reconciled_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    userReconciledIdx: index(
      'marketing_generation_reconciliations_user_reconciled_idx',
    ).on(t.userId, t.reconciledAt),
    userRequestIdx: index(
      'marketing_generation_reconciliations_user_request_idx',
    ).on(t.userId, t.requestReference),
    referencesCheck: check(
      'marketing_generation_reconciliations_references_check',
      sql`${t.generationReference} ~ '^[a-f0-9]{64}$'
        AND ${t.requestReference} ~ '^([a-f0-9]{64}|v2:[a-f0-9]{64})$'
        AND (${t.workspaceLeaseReference} IS NULL OR ${t.workspaceLeaseReference} ~ '^[a-f0-9]{64}$')`,
    ),
    bindingCheck: check(
      'marketing_generation_reconciliations_binding_check',
      sql`(${t.workspaceAuthorityEpoch} IS NULL) = (${t.workspaceLeaseReference} IS NULL)`,
    ),
    outcomeCheck: check(
      'marketing_generation_reconciliations_outcome_check',
      sql`${t.outcome} IN ('confirmed_failure', 'confirmed_success')`,
    ),
    ambiguousStageCheck: check(
      'marketing_generation_reconciliations_ambiguous_stage_check',
      sql`${t.ambiguousStage} IS NULL OR ${t.ambiguousStage} IN ('touchup_provider', 'campaign_provider')`,
    ),
    ambiguousOperationCheck: check(
      'marketing_generation_reconciliations_ambiguous_operation_check',
      sql`COALESCE((
        ${t.ambiguousStage} IS NULL
        AND ${t.ambiguousOperation} IS NULL
      ) OR (
        ${t.ambiguousStage} = 'touchup_provider'
        AND ${t.ambiguousOperation} = 'touchup'
      ) OR (
        ${t.ambiguousStage} = 'campaign_provider'
        AND ${t.ambiguousOperation} IN (
          'legacy_campaign',
          'campaign_brief',
          'campaign_copy_recommended',
          'campaign_copy_emotional',
          'campaign_copy_direct'
        )
      ),
      false)`,
    ),
    evidenceCheck: check(
      'marketing_generation_reconciliations_evidence_check',
      sql`char_length(${t.reason}) BETWEEN 12 AND 500
        AND ${t.reason} !~ E'[\\r\\n]'
        AND char_length(${t.actorEmail}) BETWEEN 3 AND 320`,
    ),
  }),
);
export type MarketingGenerationReconciliation =
  typeof marketingGenerationReconciliations.$inferSelect;
export type NewMarketingGenerationReconciliation =
  typeof marketingGenerationReconciliations.$inferInsert;

// ───────────────────────────────────────────────────────────────────────────────
// Wedge (WhatsApp-multiplier MVP) — listings, conversations, leads, wa sessions
// ───────────────────────────────────────────────────────────────────────────────

export const listingStatusEnum = pgEnum('listing_status', [
  'draft',
  'active',
  'pending',
  'sold',
  'rented',
  'held',
]);

export const conversationModeEnum = pgEnum('conversation_mode', [
  'auto',
  'escalated',
  'awaiting_agent',
  'taken_over',
  'paused',
  'opted_out',
  'web_only',
  'reply_pending_approval',
]);

export const messageDirectionEnum = pgEnum('message_direction', [
  'in',
  'out',
  'escalation_out',
  'agent_reply_in',
  'system',
]);

export const leadStateEnum = pgEnum('lead_state', ['soft', 'qualified']);

export const leadStageEnum = pgEnum('lead_stage', [
  'new',
  'contacted',
  'viewing_scheduled',
  'offer',
  'reserved',
  'closed',
  'lost',
]);

export const viewingStatusEnum = pgEnum('viewing_status', [
  'pending', 'confirmed', 'declined', 'cancelled', 'expired', 'completed',
]);
export const viewingSourceEnum = pgEnum('viewing_source', [
  'whatsapp_ai', 'public_page',
]);
export const viewingOutcomeEnum = pgEnum('viewing_outcome', [
  'attended', 'no_show', 'cancelled_onsite',
]);

export type FieldVisibility = Record<string, 'public' | 'private'>;

export type ListingFee = {
  key: string;
  amountCents: number;
  currency: string;
  cadence: 'monthly' | 'annual';
};

export interface BrandPalette {
  primary?: string;
  accent?: string;
  background?: string;
  text?: string;
  surface?: string;
  ink?: string;
  [token: string]: string | undefined;
}

export interface LeadPreferences {
  budgetMinUsd?: number;
  budgetMaxUsd?: number;
  /** ISO-4217 code for the buyer's quoted budget, e.g. 'ARS', 'BRL', 'USD'. */
  budgetCurrency?: string;
  /** Raw lower-bound amount in the native currency (whole units, not cents). */
  budgetNativeMin?: number;
  /** Raw upper-bound amount in the native currency (whole units, not cents). */
  budgetNativeMax?: number;
  /** The agent corrected the budget: what the AI reads no longer replaces it. */
  budgetSetByAgent?: boolean;
  /** What else the agent corrected, `state` included. The AI leaves it as it is. */
  agentSetFields?: string[];
  beds?: number;
  baths?: number;
  neighborhoods?: string[];
  timeline?: string;
  financing?: string;
  languages?: string[];
  /** AI-extracted buyer quote (shown italicized as a quote). */
  notes?: string;
  /** Agent-written private notes, editable from the lead detail page. */
  agentNotes?: string;
  /** The name in the agent's own contact book, for a buyer whose chat has none. */
  name?: string;
  /** Lead-origin signal: 'web_chat' for on-listing AI chat promotion. */
  source?: string;
  /** Buyer's E.164 phone captured during web-chat identification. */
  phone?: string;
  /**
   * The web chat that created this lead. Only that chat may correct the lead's
   * number, and only while nobody else has used the lead.
   */
  originConversationId?: string;
  /** Rental qualification extracted from conversation (requisitos feature). */
  rentalQualification?: {
    /** Income coverage the buyer claims, as a multiple of rent (e.g. 3). */
    incomeCoverageClaimed?: number;
    /** Guarantee types the buyer says they can provide. */
    guaranteesAvailable?: string[];
    /** Who will live there, e.g. "2 estudiantes", "familia con 1 hijo". */
    occupants?: string;
    /** Free nuance, e.g. "padres garantes en Córdoba". */
    notes?: string;
  };
}

/**
 * Rental qualification requirements (requisitos). Stored on agent_profile as
 * the workspace default and on listings as a whole-object override
 * (listing ?? agent). All fields optional; guarantee keys are open strings —
 * known keys get human labels in the conversation package, unknown keys
 * render verbatim.
 */
export interface RentalRequirements {
  /** Required income as a multiple of monthly rent, e.g. 3. */
  incomeMultiple?: number | null;
  /** Accepted guarantee keys, e.g. ['garantia_propietaria','finaer','seguro_caucion']. */
  acceptedGuarantees?: string[];
  /** Months of rent needed to move in, e.g. 3.5. */
  upfrontMonths?: number | null;
  /** null/undefined = unspecified. */
  petsAllowed?: boolean | null;
  /** Free text quoted verbatim by the AI; UI caps at 500 chars. */
  otherConditions?: string | null;
}

/**
 * Free-form agent knowledge base: an ordered list of short, self-contained
 * facts/answers (one per line in the UI), e.g.
 * ["Two deeded parking spaces", "Pets: cats only, no dogs"]. Rendered as a
 * bullet list into the WhatsApp AI system prompt (Lane A) and edited in the KB
 * settings tab (Lane D). Stored as jsonb on agent_profile; null = not configured.
 *
 * CANONICAL CONTRACT: this is the single source of truth for the KB shape.
 * Lane A (`packages/conversation`) and Lane D (`apps/web`) MUST import this type
 * from `@reeltor/db` — neither may redefine it.
 */
export type AgentKnowledge = string[];

/**
 * Per-account override of the market qualification schema. One entry per
 * question the market registry defines; unknown keys are dropped on read
 * (mergeQualificationQuestions in @reeltor/listings). NULL = registry defaults.
 *
 * CANONICAL CONTRACT: this is the single source of truth for the stored shape.
 * @reeltor/listings and apps/web MUST import it from here.
 */
export interface QualificationQuestionOverride {
  key: string;
  label: string;
  enabled: boolean;
}

export const agentProfile = pgTable(
  'agent_profile',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull().unique(),
    previousSlugs: text('previous_slugs')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    displayName: text('display_name').notNull(),
    bio: text('bio'),
    specialty: text('specialty'),
    city: text('city'),
    avatarR2Key: text('avatar_r2_key'),
    palette: jsonb('palette').$type<BrandPalette>(),
    voiceSampleR2Key: text('voice_sample_r2_key'),
    toneSummary: text('tone_summary'),
    languages: text('languages')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    personalWhatsappE164: text('personal_whatsapp_e164'),
    // Wave 5b — profile completeness / trust signals on the public pages.
    // All optional; existing profiles read as null / empty array.
    licenseNumber: text('license_number'),
    areasServed: text('areas_served')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    instagramHandle: text('instagram_handle'),
    tiktokHandle: text('tiktok_handle'),
    businessHours: text('business_hours'),
    timezone: text('timezone'),
    // SCHED-02 (migration 0101). Bearer token in the public .ics feed URL.
    // NULL until the agent generates one; rotating it invalidates old links.
    calendarFeedToken: text('calendar_feed_token'),
    // Lane A: 'auto' (AI sends buyer replies directly — default, today's
    // behaviour) | 'suggest' (AI drafts; the agent approves with OK before send).
    autonomyLevel: text('autonomy_level').notNull().default('auto'),
    // Named AI (migration 0115). aiName is what the assistant signs replies
    // with and what the first-contact disclosure uses ("Hi, I'm Sofia,
    // {agent}'s AI assistant"). NULL keeps today's unnamed disclosure.
    aiName: text('ai_name'),
    // 'warm' | 'direct' | 'formal'. NULL = the built-in default tone, which is
    // byte-identical to the pre-0115 prompt.
    aiTone: text('ai_tone'),
    // Agent's default closing-card style template; pre-selected in the
    // create-video panel. Null → built-in DEFAULT_CLOSING_TEMPLATE.
    closingCardTemplate: text('closing_card_template'),
    // Workspace default market (AR/BR/UAE/US). Used as fallback when a listing
    // has no per-listing market set.
    market: marketCodeEnum('market'),
    // Per-agent switch: when false, the public web-chat skips the AI entirely
    // and routes visitors straight to name+WhatsApp capture (no AI credits
    // spent). Defaults true so existing agents keep AI on web-chat.
    webChatAiEnabled: boolean('web_chat_ai_enabled').notNull().default(true),
    // Outbound portal feed master switch. OFF by default: turning it on
    // publishes a stable public URL a portal can pull on a schedule, so it is
    // an explicit agent decision, never a silent default.
    portalFeedEnabled: boolean('portal_feed_enabled').notNull().default(false),
    // Opt-in: reply to buyers with a generated voice note instead of a text
    // bubble. Every send is a paid ElevenLabs generation, so this defaults to
    // FALSE and existing workspaces are unaffected.
    voiceRepliesEnabled: boolean('voice_replies_enabled').notNull().default(false),
    // Per-workspace ceiling on voice generations per calendar day. Null uses
    // the code default (DEFAULT_VOICE_REPLY_DAILY_CAP in the wa-runner).
    voiceReplyDailyCap: integer('voice_reply_daily_cap'),
    // Opt-in: render property shortlists as one interactive carousel instead of
    // a text list. Defaults FALSE; every send falls back to text on any failure.
    interactiveCarouselEnabled: boolean('interactive_carousel_enabled')
      .notNull()
      .default(false),
    // Workspace-default rental requisitos; listings.rentalRequirements
    // overrides per listing. Null = not configured.
    rentalRequirements: jsonb('rental_requirements').$type<RentalRequirements>(),
    // Wave 0 — agent knowledge base (list of short facts). Read by the WhatsApp
    // AI prompt (Lane A), edited in the KB settings tab (Lane D). Null = none.
    agentKnowledge: jsonb('agent_knowledge').$type<AgentKnowledge>(),
    // 0116 — per-account qualification question overrides. Null = market defaults.
    qualificationQuestions: jsonb('qualification_questions').$type<
      QualificationQuestionOverride[]
    >(),
    // Interview-collected steering fields (migration 0050).
    focus: agentFocusEnum('focus'),
    // Forward-compat: price segment, collected after onboarding; null until gathered.
    priceBand: text('price_band'),
    // Listing URL the agent pasted during onboarding; used post-payment to
    // pre-fill "make your first real video". Null = none provided.
    onboardingListingUrl: text('onboarding_listing_url'),
    // A1: set (claimed) exactly once when the first-paid-access auto-import
    // is enqueued. Non-null means "already handled"; the single-statement
    // UPDATE claim makes webhook replays and races safe.
    onboardingListingImportedAt: timestamp('onboarding_listing_imported_at', {
      withTimezone: true,
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => ({
    slugCheck: check(
      'agent_profile_slug_format',
      sql`${t.slug} ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'`,
    ),
    phoneCheck: check(
      'agent_profile_phone_e164',
      sql`${t.personalWhatsappE164} IS NULL OR ${t.personalWhatsappE164} ~ '^\\+[1-9][0-9]{6,14}$'`,
    ),
    voiceCapCheck: check(
      'agent_profile_voice_reply_daily_cap_check',
      sql`${t.voiceReplyDailyCap} IS NULL OR ${t.voiceReplyDailyCap} BETWEEN 0 AND 500`,
    ),
    aiNameLenCheck: check(
      'agent_profile_ai_name_len',
      sql`${t.aiName} IS NULL OR char_length(${t.aiName}) BETWEEN 2 AND 40`,
    ),
    aiToneAllowedCheck: check(
      'agent_profile_ai_tone_allowed',
      sql`${t.aiTone} IS NULL OR ${t.aiTone} IN ('warm', 'direct', 'formal')`,
    ),
    calendarFeedTokenUnique: uniqueIndex(
      'agent_profile_calendar_feed_token_unique',
    )
      .on(t.calendarFeedToken)
      .where(sql`${t.calendarFeedToken} IS NOT NULL`),
  }),
);

// Wave 0 — daily-briefing idempotency ledger (Lane C). One row per agent per
// agent-local calendar day; the unique (user_id, sent_date) index makes a
// re-run a no-op so a repeatable BullMQ job can't double-send.
export const briefingSends = pgTable(
  'briefing_sends',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sentDate: date('sent_date').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    userDateUnique: uniqueIndex('briefing_sends_user_date_unique').on(
      t.userId,
      t.sentDate,
    ),
  }),
);

/**
 * Durable ledger for agent-facing digests (weekly "handled without you", and
 * any future cadence). One row per (user, kind, agent-local period) with a
 * unique index, so a worker restart or a concurrent sweep can never double-DM.
 */
export const agentDigestSends = pgTable(
  'agent_digest_sends',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    periodKey: text('period_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    userKindPeriodUnique: uniqueIndex('agent_digest_sends_user_kind_period_unique').on(
      t.userId,
      t.kind,
      t.periodKey,
    ),
  }),
);

export const whatsappSessions = pgTable(
  'whatsapp_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    // Buyer-facing identity: the agent's real Business number as a JID
    // (e164ToJid(displayPhoneNumber)). Kept for the engine + connect page.
    workJid: text('work_jid'),
    // Kapso coexistence identifiers.
    kapsoCustomerId: text('kapso_customer_id'),
    phoneNumberId: text('phone_number_id'),
    displayPhoneNumber: text('display_phone_number'),
    // HMAC webhook signing secret, AES-256-GCM envelope (see secret-crypto).
    webhookSecretEncrypted: text('webhook_secret_encrypted'),
    connectionType: text('connection_type').notNull().default('coexistence'),
    lastConnectedAt: timestamp('last_connected_at', { withTimezone: true }),
    lastDisconnectReason: text('last_disconnect_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    phoneNumberIdIdx: index('whatsapp_sessions_phone_number_id_idx').on(t.phoneNumberId),
    // WA-07: one Kapso phone_number_id per tenant (NULLs allowed many times).
    phoneNumberIdUnique: uniqueIndex('whatsapp_sessions_phone_number_id_unique')
      .on(t.phoneNumberId)
      .where(sql`${t.phoneNumberId} IS NOT NULL`),
  }),
);

export const listings = pgTable(
  'listings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    // Dashboard only; public pages use the public address (see listing-label.ts).
    title: text('title'),
    slug: text('slug').notNull(),
    status: listingStatusEnum('status').notNull().default('draft'),
    operationType: operationTypeEnum('operation_type'),
    addressFull: text('address_full').notNull(),
    addressPublicPart: text('address_public_part'),
    priceCents: bigint('price_cents', { mode: 'number' }),
    currency: text('currency').notNull().default('USD'),
    beds: integer('beds'),
    /** In halves: 2.5 is a normal count in the US. */
    baths: doublePrecision('baths'),
    // m², two decimals: enough to give back the ft² the agent typed.
    m2: doublePrecision('m2'),
    m2Covered: doublePrecision('m2_covered'),
    market: marketCodeEnum('market'),
    fees: jsonb('fees').$type<ListingFee[]>().notNull().default(sql`'[]'::jsonb`),
    propertyType: propertyTypeEnum('property_type'),
    neighborhood: text('neighborhood'),
    parkingSpots: integer('parking_spots'),
    floor: text('floor'),
    age: text('age'),
    orientation: text('orientation'),
    disposition: text('disposition'),
    publicSlug: text('public_slug'),
    isPublished: boolean('is_published').notNull().default(false),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    /**
     * Per-listing opt-in for the weekly owner report. Default false so no
     * account starts paying for LLM commentary without asking. The report is
     * delivered to the AGENT to forward; Realtor never messages the owner.
     */
    ownerReportEnabled: boolean('owner_report_enabled').notNull().default(false),
    // Map pin for the public listing page. Optional — agents may not want to
    // expose an exact pin (especially for rentals) and imports often arrive
    // without coordinates. Both are required as a pair: one without the
    // other is meaningless.
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    amenities: jsonb('amenities')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    descriptionLong: text('description_long'),
    notes: text('notes'),
    fieldVisibility: jsonb('field_visibility')
      .$type<FieldVisibility>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    // Track 06 — onboarding seeds exactly one is_sample=true listing per
    // user so the dashboard is never empty on first sign-in. The flag
    // drives the "Sample" badge in /app/listings and excludes the row
    // from the public /u/<slug> profile.
    isSample: boolean('is_sample').notNull().default(false),
    isDemo: boolean('is_demo').notNull().default(false),
    // Per-listing on/off switch for autonomous viewing bookings. Defaults from
    // scheduling_settings.bookingsEnabledDefault at creation time; stored here
    // so the public page + AI can check one row.
    acceptsViewings: boolean('accepts_viewings').notNull().default(false),
    // Per-listing requisitos override (whole object, not per-field). Null =
    // fall back to agent_profile.rentalRequirements.
    rentalRequirements: jsonb('rental_requirements').$type<RentalRequirements>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => ({
    userSlugUnique: uniqueIndex('listings_user_slug_unique').on(
      t.userId,
      t.slug,
    ).where(sql`${t.orgId} IS NULL`),
    orgSlugUnique: uniqueIndex('listings_org_slug_unique')
      .on(t.orgId, t.slug)
      .where(sql`${t.orgId} IS NOT NULL`),
    orgUserStatusIdx: index('listings_org_user_status_idx').on(
      t.orgId,
      t.userId,
      t.status,
    ),
    userStatusIdx: index('listings_user_status_idx').on(t.userId, t.status),
    publicSlugUnique: uniqueIndex('listings_public_slug_unique')
      .on(t.publicSlug)
      .where(sql`${t.publicSlug} IS NOT NULL`),
    userSampleUnique: uniqueIndex('listings_user_is_sample_idx')
      .on(t.userId)
      .where(sql`${t.isSample} = true`),
    // Prod index is (is_published, status, updated_at DESC); drizzle cannot
    // express DESC here. Column set + predicate still match 0052.
    publicVisibilityIdx: index('listings_public_visibility_idx')
      .on(t.isPublished, t.status, t.updatedAt)
      .where(
        sql`${t.isPublished} = true AND ${t.isSample} = false AND ${t.isDemo} = false`,
      ),
    ownerReportEnabledIdx: index('listings_owner_report_enabled_idx')
      .on(t.userId)
      .where(sql`${t.ownerReportEnabled}`),
  }),
);

export const listingPhotos = pgTable(
  'listing_photos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => listings.id, { onDelete: 'cascade' }),
    orderIndex: integer('order_index').notNull().default(0),
    r2Key: text('r2_key').notNull(),
    isPublic: boolean('is_public').notNull().default(true),
    caption: text('caption'),
    roomTag: text('room_tag'),
    classificationStatus: text('classification_status').notNull().default('pending'),
    classificationGeneration: integer('classification_generation')
      .notNull()
      .default(1),
    classificationClaimToken: uuid('classification_claim_token'),
    classificationClaimProtocolVersion: integer(
      'classification_claim_protocol_version',
    ),
    classificationClaimExpiresAt: timestamp(
      'classification_claim_expires_at',
      { withTimezone: true },
    ),
    classificationError: text('classification_error'),
    classificationProviderState: text('classification_provider_state')
      .notNull()
      .default('not_started'),
    classificationProviderAttemptToken: uuid(
      'classification_provider_attempt_token',
    ),
    classificationProviderStartedAt: timestamp(
      'classification_provider_started_at',
      { withTimezone: true },
    ),
    classificationProviderResult: text('classification_provider_result'),
    classificationProviderReconciliationOutcome: text(
      'classification_provider_reconciliation_outcome',
    ),
    classificationProviderReconciliationReason: text(
      'classification_provider_reconciliation_reason',
    ),
    classificationProviderReconciledAttemptReference: text(
      'classification_provider_reconciled_attempt_reference',
    ),
    classificationProviderReconciledAt: timestamp(
      'classification_provider_reconciled_at',
      { withTimezone: true },
    ),
    classifiedAt: timestamp('classified_at', { withTimezone: true }),
    touchedUpR2Key: text('touched_up_r2_key'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    listingOrderIdx: index('listing_photos_listing_order_idx').on(
      t.listingId,
      t.orderIndex,
    ),
    listingClassificationIdx: index('listing_photos_listing_classification_idx').on(
      t.listingId,
      t.classificationStatus,
    ),
    classificationStatusCheck: check(
      'listing_photos_classification_status_check',
      sql`${t.classificationStatus} IN ('pending', 'classified', 'failed')`,
    ),
    classificationGenerationCheck: check(
      'listing_photos_classification_generation_check',
      sql`${t.classificationGeneration} >= 1`,
    ),
    classificationClaimCheck: check(
      'listing_photos_classification_claim_check',
      sql`${t.classificationStatus} = 'pending' OR ${t.classificationClaimToken} IS NULL`,
    ),
    classificationClaimLeaseCheck: check(
      'listing_photos_classification_claim_lease_check',
      sql`${t.classificationClaimToken} IS NULL OR ${t.classificationClaimExpiresAt} IS NOT NULL`,
    ),
    classificationClaimProtocolCheck: check(
      'listing_photos_classification_claim_protocol_check',
      sql`(
        ${t.classificationClaimToken} IS NULL
        AND ${t.classificationClaimProtocolVersion} IS NULL
      ) OR (
        ${t.classificationClaimToken} IS NOT NULL
        AND ${t.classificationClaimProtocolVersion} IS NOT NULL
        AND ${t.classificationClaimProtocolVersion} = 2
      )`,
    ),
    classificationErrorCheck: check(
      'listing_photos_classification_error_check',
      sql`${t.classificationError} IS NULL OR ${t.classificationError} IN (
        'classification_configuration_unavailable',
        'classification_provider_unavailable',
        'classification_invalid_response',
        'classification_outcome_unknown',
        'classification_claim_expired',
        'classification_internal_error'
      )`,
    ),
    classificationProviderStateCheck: check(
      'listing_photos_classification_provider_state_check',
      sql`${t.classificationProviderState} IN (
        'not_started',
        'in_flight',
        'result_recorded',
        'outcome_unknown',
        'succeeded'
      )`,
    ),
    classificationProviderLifecycleCheck: check(
      'listing_photos_classification_provider_lifecycle_check',
      sql`(
        ${t.classificationProviderState} = 'not_started'
        AND ${t.classificationProviderAttemptToken} IS NULL
        AND ${t.classificationProviderStartedAt} IS NULL
        AND ${t.classificationProviderResult} IS NULL
      ) OR (
        ${t.classificationProviderState} IN ('in_flight', 'outcome_unknown')
        AND ${t.classificationProviderAttemptToken} IS NOT NULL
        AND ${t.classificationProviderStartedAt} IS NOT NULL
        AND ${t.classificationProviderResult} IS NULL
      ) OR (
        ${t.classificationProviderState} IN ('result_recorded', 'succeeded')
        AND ${t.classificationProviderAttemptToken} IS NOT NULL
        AND ${t.classificationProviderStartedAt} IS NOT NULL
        AND ${t.classificationProviderResult} IN (
          'general', 'kitchen', 'bathroom', 'bedroom', 'living', 'dining',
          'balcony', 'hallway', 'exterior', 'pool', 'garage', 'laundry',
          'closet', 'office'
        )
      )`,
    ),
    classificationProviderStatusCheck: check(
      'listing_photos_classification_provider_status_check',
      sql`(
        ${t.classificationProviderState} NOT IN ('in_flight', 'result_recorded')
        OR ${t.classificationStatus} = 'pending'
      ) AND (
        ${t.classificationProviderState} <> 'outcome_unknown'
        OR ${t.classificationStatus} = 'failed'
      ) AND (
        ${t.classificationProviderState} <> 'succeeded'
        OR ${t.classificationStatus} = 'classified'
      )`,
    ),
    classificationProviderReconciliationCheck: check(
      'listing_photos_classification_provider_reconciliation_check',
      sql`(
        ${t.classificationProviderReconciliationOutcome} IS NULL
        AND ${t.classificationProviderReconciliationReason} IS NULL
        AND ${t.classificationProviderReconciledAttemptReference} IS NULL
        AND ${t.classificationProviderReconciledAt} IS NULL
      ) OR (
        ${t.classificationProviderReconciliationOutcome} IN ('accepted', 'not_completed')
        AND char_length(${t.classificationProviderReconciliationReason}) BETWEEN 12 AND 500
        AND ${t.classificationProviderReconciliationReason} !~ '[[:cntrl:]]'
        AND ${t.classificationProviderReconciledAttemptReference} ~ '^[a-f0-9]{64}$'
        AND ${t.classificationProviderReconciledAt} IS NOT NULL
      )`,
    ),
  }),
);

/** CTWA referral payload attached to the conversation an ad click created. */
export interface AdReferral {
  ctwaClid: string;
  sourceId?: string;
  sourceType?: string;
  sourceUrl?: string;
  headline?: string;
  body?: string;
  mediaUrl?: string;
  capturedAt: string;
}

export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    listingId: uuid('listing_id').references(() => listings.id, {
      onDelete: 'set null',
    }),
    buyerJid: text('buyer_jid').notNull(),
    buyerName: text('buyer_name'),
    buyerLocale: text('buyer_locale'),
    // Meta/Kapso business-scoped user id (BSUID). Additive identity alongside
    // buyer_jid — match by BSUID first when present (username rollouts can omit
    // phone). See migration 0137 + docs.kapso.ai business-scoped-user-ids.
    buyerBsuid: text('buyer_bsuid'),
    buyerParentBsuid: text('buyer_parent_bsuid'),
    buyerWaUsername: text('buyer_wa_username'),
    // On-listing AI chat: 'whatsapp' (the WhatsApp engine) vs 'web' (the public
    // listing-page chat widget). Defaults to 'whatsapp' so existing rows + the
    // WA recorder keep their meaning.
    channel: text('channel').notNull().default('whatsapp'),
    // Web-chat anonymity gate: a web conversation stays pending (hidden from the
    // inbox) until the buyer shares name + WhatsApp, at which point it flips to
    // false and surfaces like any other lead. WA conversations are never pending.
    pendingContact: boolean('pending_contact').notNull().default(false),
    mode: conversationModeEnum('mode').notNull().default('auto'),
    // Wave 0 — seeded zero-COGS demo thread (Lane D). Filtered/badged in the
    // inbox; never a real lead. Defaults false so existing rows are real.
    isDemo: boolean('is_demo').notNull().default(false),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    replyToken: text('reply_token'),
    // Lane A: the AI's parked draft awaiting the agent's OK (mode
    // 'reply_pending_approval'). Cleared on approve or manual override.
    pendingDraft: text('pending_draft'),
    lastEscalatedAt: timestamp('last_escalated_at', { withTimezone: true }),
    // SLA re-ping: how many times we have re-pinged the agent about this
    // still-unanswered escalation, and when we last did. Bounded by
    // ESCALATION_MAX_PINGS so a busy agent is reminded, never nagged.
    escalationPingCount: integer('escalation_ping_count').notNull().default(0),
    escalationLastPingAt: timestamp('escalation_last_ping_at', { withTimezone: true }),
    // No longer written or read: the times offered are on the message that
    // offered them (`openChoice` in @reeltor/scheduling).
    pendingViewingOffer: jsonb('pending_viewing_offer'),
    // Click-to-WhatsApp ad referral captured from the first inbound of this
    // thread. Shape: { ctwaClid, sourceId, sourceType, headline, body,
    // mediaUrl, capturedAt }. Null for organic threads. See migration 0131.
    adReferral: jsonb('ad_referral').$type<AdReferral | null>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    // One thread per (user, buyer): UNIQUE so racing find-then-insert paths
    // can't create duplicate conversations (#13/#402). All find-or-create call
    // sites use ON CONFLICT against this index. See migration 0043.
    userBuyerUnique: uniqueIndex('conversations_user_buyer_unique').on(
      t.userId,
      t.buyerJid,
    ).where(sql`${t.orgId} IS NULL`),
    orgBuyerUnique: uniqueIndex('conversations_org_buyer_unique')
      .on(t.orgId, t.buyerJid)
      .where(sql`${t.orgId} IS NOT NULL`),
    userBuyerBsuidUnique: uniqueIndex('conversations_user_buyer_bsuid_unique')
      .on(t.userId, t.buyerBsuid)
      .where(sql`${t.buyerBsuid} IS NOT NULL AND ${t.orgId} IS NULL`),
    orgBuyerBsuidUnique: uniqueIndex('conversations_org_buyer_bsuid_unique')
      .on(t.orgId, t.buyerBsuid)
      .where(sql`${t.buyerBsuid} IS NOT NULL AND ${t.orgId} IS NOT NULL`),
    orgUserLastMessageIdx: index('conversations_org_user_last_message_idx').on(
      t.orgId,
      t.userId,
      t.lastMessageAt,
    ),
    userLastMessageIdx: index('conversations_user_last_message_idx').on(
      t.userId,
      t.lastMessageAt,
    ),
    listingIdIdx: index('conversations_listing_id_idx').on(t.listingId),
    userModeIdx: index('conversations_user_mode_idx').on(t.userId, t.mode),
    // Inbox query filters out web sessions still pending contact; this index
    // serves the (user_id, pending_contact) predicate.
    pendingContactIdx: index('conversations_pending_contact_idx').on(
      t.userId,
      t.pendingContact,
    ),
    replyTokenUnique: uniqueIndex('conversations_reply_token_unique')
      .on(t.replyToken)
      .where(sql`${t.replyToken} IS NOT NULL`),
    escalationRepingIdx: index('conversations_escalation_reping_idx')
      .on(t.mode, t.lastEscalatedAt)
      .where(sql`${t.lastEscalatedAt} IS NOT NULL`),
  }),
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    direction: messageDirectionEnum('direction').notNull(),
    senderJid: text('sender_jid'),
    bodyText: text('body_text'),
    media: jsonb('media').$type<Record<string, unknown> | null>(),
    aiMeta: jsonb('ai_meta').$type<Record<string, unknown> | null>(),
    // AI-1: the provider's message id (Baileys `key.id`) for inbound messages,
    // or a deterministic internal delivery key for a durable outbound attempt.
    // A WhatsApp reconnect / retry can redeliver the same message; the partial
    // unique index below makes the recorder's insert idempotent so the engine
    // never double-replies, double-charges, or double-extracts. Nullable:
    // outbound rows and synthetic/web messages have no provider id.
    waMessageId: text('wa_message_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    conversationCreatedIdx: index('messages_conversation_created_idx').on(
      t.conversationId,
      t.createdAt,
    ),
    // Dedup inbound by (conversation, provider id). Partial so the many rows
    // without a provider id (outbound, web) don't collide on NULL.
    waMessageIdUnique: uniqueIndex('messages_conversation_wa_message_id_unique')
      .on(t.conversationId, t.waMessageId)
      .where(sql`${t.waMessageId} IS NOT NULL`),
  }),
);

// INBOX-01: per-USER inbox read state. NOT on the conversation row, because a
// Team workspace's inbox is shared: marking a thread read for one member must
// never hide a new buyer message from another. Absence of a row means "never
// opened"; the reader supplies the fallback floor (INBOX_UNREAD_EPOCH) so a
// fresh deploy does not flag every historical thread unread. See migration 0105.
export const conversationReads = pgTable(
  'conversation_reads',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    lastReadAt: timestamp('last_read_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId, t.conversationId] }),
    userIdx: index('conversation_reads_user_idx').on(t.userId),
  }),
);

export type ConversationRead = typeof conversationReads.$inferSelect;
export type NewConversationRead = typeof conversationReads.$inferInsert;

export const leads = pgTable(
  'leads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    conversationId: uuid('conversation_id').references(() => conversations.id, {
      onDelete: 'set null',
    }),
    listingId: uuid('listing_id').references(() => listings.id, {
      onDelete: 'set null',
    }),
    buyerJid: text('buyer_jid').notNull(),
    // Parallel to conversations.buyer_bsuid — keep lead CRM rows re-keyable on
    // Kapso identity_changed without joining through conversation_id.
    buyerBsuid: text('buyer_bsuid'),
    buyerParentBsuid: text('buyer_parent_bsuid'),
    buyerWaUsername: text('buyer_wa_username'),
    state: leadStateEnum('state').notNull().default('soft'),
    // Agency-facing pipeline position (CRM-02). Independent of `state`
    // (soft|qualified), which still drives extraction and scoring.
    stage: leadStageEnum('stage').notNull().default('new'),
    stageChangedAt: timestamp('stage_changed_at', { withTimezone: true }),
    // CRM-03: dormancy. Null means the lead is awake. Nothing is ever deleted.
    dormantAt: timestamp('dormant_at', { withTimezone: true }),
    dormantWarnedAt: timestamp('dormant_warned_at', { withTimezone: true }),
    // CRM-04: assignment / claim timers for unclaimed escalation.
    assignedAt: timestamp('assigned_at', { withTimezone: true }),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    assignmentEscalatedAt: timestamp('assignment_escalated_at', {
      withTimezone: true,
    }),
    // CRM-05: non-destructive merge tombstone. Null means the lead is live.
    mergedIntoLeadId: uuid('merged_into_lead_id').references(
      (): import('drizzle-orm/pg-core').AnyPgColumn => leads.id,
      { onDelete: 'set null' },
    ),
    mergedAt: timestamp('merged_at', { withTimezone: true }),
    preferences: jsonb('preferences')
      .$type<LeadPreferences>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    lastUpdatedAt: timestamp('last_updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    // Most recent message timestamp from the lead's conversation. Drives the
    // HOT/WARM/COLD temperature pill on /app/leads. Null when the lead has
    // no conversation or no messages yet.
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    userBuyerUnique: uniqueIndex('leads_user_buyer_unique').on(
      t.userId,
      t.buyerJid,
    ).where(sql`${t.orgId} IS NULL`),
    orgBuyerUnique: uniqueIndex('leads_org_buyer_unique')
      .on(t.orgId, t.buyerJid)
      .where(sql`${t.orgId} IS NOT NULL`),
    userBuyerBsuidUnique: uniqueIndex('leads_user_buyer_bsuid_unique')
      .on(t.userId, t.buyerBsuid)
      .where(sql`${t.buyerBsuid} IS NOT NULL AND ${t.orgId} IS NULL`),
    orgBuyerBsuidUnique: uniqueIndex('leads_org_buyer_bsuid_unique')
      .on(t.orgId, t.buyerBsuid)
      .where(sql`${t.buyerBsuid} IS NOT NULL AND ${t.orgId} IS NOT NULL`),
    orgUserLastMessageIdx: index('leads_org_user_last_message_idx').on(
      t.orgId,
      t.userId,
      t.lastMessageAt,
    ),
    userLastMessageIdx: index('leads_user_last_message_idx').on(
      t.userId,
      t.lastMessageAt,
    ),
    conversationIdIdx: index('leads_conversation_id_idx').on(
      t.conversationId,
    ),
    listingIdIdx: index('leads_listing_id_idx').on(t.listingId),
    stageIdx: index('leads_stage_idx').on(t.userId, t.stage),
    // Partial index for the dormancy sweep: only awake leads.
    dormancySweepIdx: index('leads_dormancy_sweep_idx')
      .on(t.state, t.lastMessageAt)
      .where(sql`${t.dormantAt} IS NULL`),
    // Partial index for the unclaimed-lead escalation sweep.
    unclaimedIdx: index('leads_unclaimed_idx')
      .on(t.assignedAt)
      .where(
        sql`${t.claimedAt} IS NULL AND ${t.assignmentEscalatedAt} IS NULL`,
      ),
    // Partial index for live (non-tombstoned) lead lookups after a merge.
    mergedIntoIdx: index('leads_merged_into_idx')
      .on(t.mergedIntoLeadId)
      .where(sql`${t.mergedIntoLeadId} IS NOT NULL`),
    // LS-6 / R7: default jsonb_ops GIN index on preferences for the structured
    // lead search. It accelerates ONLY containment predicates. `beds` is stored
    // as a JSON NUMBER, so the correct accelerated form is
    // `preferences @> '{"beds":3}'` (NOT the string `'{"beds":"3"}'`, which
    // never matches a numeric value, and NOT `preferences->>'beds' = '3'`,
    // which Seq Scans). See jsonEqInt() in apps/web/src/lib/leads.ts. Range
    // filters (budgetMaxUsd <= N) are not GIN-accelerated either way.
    preferencesGin: index('leads_preferences_gin').using('gin', t.preferences),
  }),
);

export const LEAD_EVENT_KINDS = [
  'note',
  'stage_change',
  'state_change',
  'assignment',
  'dormant',
  'woken',
  'merge',
  'import',
  'match_alert',
] as const;
export type LeadEventKind = (typeof LEAD_EVENT_KINDS)[number];

/** Who wrote the event: a human agent, the AI, or a background sweep. */
export const LEAD_EVENT_SOURCES = ['agent', 'ai', 'system'] as const;
export type LeadEventSource = (typeof LEAD_EVENT_SOURCES)[number];

export const leadEvents = pgTable(
  'lead_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    leadId: uuid('lead_id')
      .notNull()
      .references(() => leads.id, { onDelete: 'cascade' }),
    actorUserId: uuid('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    kind: text('kind').$type<LeadEventKind>().notNull(),
    source: text('source').$type<LeadEventSource>().notNull().default('agent'),
    body: text('body'),
    data: jsonb('data')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    leadCreatedIdx: index('lead_events_lead_created_idx').on(
      t.leadId,
      t.createdAt,
    ),
  }),
);
export type LeadEventRow = typeof leadEvents.$inferSelect;

export const matchScores = pgTable(
  'match_scores',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => listings.id, { onDelete: 'cascade' }),
    leadId: uuid('lead_id')
      .notNull()
      .references(() => leads.id, { onDelete: 'cascade' }),
    score: integer('score').notNull(),
    reasoning: jsonb('reasoning')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    computedAt: timestamp('computed_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    listingLeadUnique: uniqueIndex('match_scores_listing_lead_unique').on(
      t.listingId,
      t.leadId,
    ),
    listingScoreIdx: index('match_scores_listing_score_idx').on(
      t.listingId,
      t.score,
    ),
    scoreRange: check(
      'match_scores_score_range',
      sql`${t.score} BETWEEN 0 AND 100`,
    ),
  }),
);

// Track 11: per-listing analytics. Lightweight event stream (view,
// wa_click, contact_open) emitted from the public listing page and
// aggregated into the per-listing analytics panel. Schema mirrors
// migrations/0004_listing_events.sql; kind is text + CHECK rather than
// an enum so we can add new kinds without an enum-alter dance.
export const listingEvents = pgTable(
  'listing_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => listings.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    visitorHash: text('visitor_hash').notNull(),
    locale: text('locale'),
  },
  (t) => ({
    listingKindTimeIdx: index('listing_events_listing_kind_time_idx').on(
      t.listingId,
      t.kind,
      t.occurredAt,
    ),
    kindCheck: check(
      'listing_events_kind_check',
      sql`${t.kind} IN ('view', 'wa_click', 'contact_open', 'video_play', 'share')`,
    ),
  }),
);

/** One generated owner report per (listing, agent-local week). */
export const ownerReports = pgTable(
  'owner_reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => listings.id, { onDelete: 'cascade' }),
    periodKey: text('period_key').notNull(),
    stats: jsonb('stats').$type<Record<string, number | string>>().notNull(),
    commentary: text('commentary'),
    costUsd: numeric('cost_usd', { precision: 10, scale: 6 }).notNull().default('0'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    listingPeriodUnique: uniqueIndex('owner_reports_listing_period_unique').on(
      t.listingId,
      t.periodKey,
    ),
  }),
);
export type OwnerReport = typeof ownerReports.$inferSelect;
export type NewOwnerReport = typeof ownerReports.$inferInsert;

export type AgentProfile = typeof agentProfile.$inferSelect;
export type NewAgentProfile = typeof agentProfile.$inferInsert;
export type WhatsappSession = typeof whatsappSessions.$inferSelect;
export type NewWhatsappSession = typeof whatsappSessions.$inferInsert;
export type Listing = typeof listings.$inferSelect;
export type NewListing = typeof listings.$inferInsert;
export type ListingPhoto = typeof listingPhotos.$inferSelect;
export type NewListingPhoto = typeof listingPhotos.$inferInsert;
export type Conversation = typeof conversations.$inferSelect;
export type NewConversation = typeof conversations.$inferInsert;
export type Message = typeof messages.$inferSelect;
export type NewMessage = typeof messages.$inferInsert;
export type Lead = typeof leads.$inferSelect;
export type NewLead = typeof leads.$inferInsert;
export type MatchScore = typeof matchScores.$inferSelect;
export type NewMatchScore = typeof matchScores.$inferInsert;

// ───────────────────────────────────────────────────────────────────────────────
// Track 05 — URL paste-to-import.
//
// Staging table for /api/listings/import-from-url. Holds the scraped payload
// (listingMeta + photo URLs/R2 keys) until the agent submits the pre-filled
// listings form, at which point a real listings row is created from it.
// ───────────────────────────────────────────────────────────────────────────────

export interface ListingImportPayload {
  listingMeta?: {
    address?: string;
    addressPublicPart?: string;
    neighborhood?: string;
    propertyType?: string;
    city?: string;
    country?: string;
    price?: string;
    priceCents?: number;
    currency?: string;
    beds?: number;
    baths?: number;
    sqm?: number;
    sqmCovered?: number;
    sqft?: number;
    parkingSpots?: number;
    floor?: string;
    age?: string;
    orientation?: string;
    disposition?: string;
    amenities?: string[];
    descriptionLong?: string;
    // Map pin for the imported listing — extracted from the source page's
    // schema.org geo block when present, else geocoded from the address by the
    // worker. Pre-fills the form's location picker. Carried as a pair.
    lat?: number;
    lng?: number;
    [k: string]: unknown;
  };
  photos?: string[];
  source?: 'zonaprop' | 'bayut' | 'argenprop' | 'mercadolibre' | 'properati' | string;
  photoStatus?: 'pending' | 'downloading' | 'done' | 'failed';
  /**
   * ISO instant the photo-download phase started (photoStatus flipped to
   * 'downloading'). The stale-import reaper keys staleness on this, NOT on
   * createdAt: createdAt can predate the photo phase by a long time (slow scrape
   * / retry) and would false-positive a fresh download.
   */
  photoPhaseStartedAt?: string;
  downloadedPhotos?: Array<{ sourceUrl: string; r2Key: string }>;
  /**
   * Stable failure taxonomy for a terminal scrape failure, produced by
   * `classifyScrapeFailure` in @reeltor/pipeline. Kept in the jsonb payload so
   * the browser can be told WHY without ever seeing listing_imports.error (raw
   * provider diagnostics). Absent on success and on pre-taxonomy rows.
   */
  failureCode?: string;
}

export const listingImports = pgTable(
  'listing_imports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    sourceUrl: text('source_url').notNull(),
    payload: jsonb('payload')
      .$type<ListingImportPayload>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    status: text('status').notNull().default('pending'),
    /** Set when this import came from a bulk agency-profile batch (0129). */
    batchId: uuid('batch_id'),
    /** 'url' = pasted portal link, 'image' = flyer or screenshot read by vision. */
    sourceKind: text('source_kind').notNull().default('url'),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    orgUserCreatedIdx: index('listing_imports_org_user_created_idx').on(
      t.orgId,
      t.userId,
      t.createdAt,
    ),
    userCreatedIdx: index('listing_imports_user_created_idx').on(
      t.userId,
      t.createdAt,
    ),
    batchIdx: index('listing_imports_batch_idx').on(t.batchId),
    sourceKindCheck: check(
      'listing_imports_source_kind_check',
      sql`${t.sourceKind} IN ('url', 'image')`,
    ),
  }),
);

export const LISTING_IMPORT_SOURCE_KINDS = ['url', 'image'] as const;
export type ListingImportSourceKind =
  (typeof LISTING_IMPORT_SOURCE_KINDS)[number];

export type ListingImport = typeof listingImports.$inferSelect;
export type NewListingImport = typeof listingImports.$inferInsert;

export const IMPORT_BATCH_STATUSES = [
  'pending',
  'expanding',
  'queued',
  'failed',
] as const;
export type ImportBatchStatus = (typeof IMPORT_BATCH_STATUSES)[number];

export const IMPORT_BATCH_ITEM_STATUSES = [
  'queued',
  'skipped_cap',
  'skipped_duplicate',
] as const;
export type ImportBatchItemStatus =
  (typeof IMPORT_BATCH_ITEM_STATUSES)[number];

export const listingImportBatches = pgTable(
  'listing_import_batches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    profileUrl: text('profile_url').notNull(),
    source: text('source').notNull(),
    status: text('status').notNull().default('pending'),
    requestedCount: integer('requested_count').notNull().default(0),
    queuedCount: integer('queued_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    failureCode: text('failure_code'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    orgIdx: index('listing_import_batches_org_idx').on(t.orgId),
    userCreatedIdx: index('listing_import_batches_user_created_idx').on(
      t.userId,
      t.createdAt,
    ),
    statusCheck: check(
      'listing_import_batches_status_check',
      sql`${t.status} IN ('pending', 'expanding', 'queued', 'failed')`,
    ),
  }),
);

export const listingImportBatchItems = pgTable(
  'listing_import_batch_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => listingImportBatches.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    status: text('status').notNull().default('queued'),
    importId: uuid('import_id').references(() => listingImports.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    urlUnique: uniqueIndex('listing_import_batch_items_url_unique').on(
      t.batchId,
      t.url,
    ),
    batchIdx: index('listing_import_batch_items_batch_idx').on(
      t.batchId,
      t.status,
    ),
    statusCheck: check(
      'listing_import_batch_items_status_check',
      sql`${t.status} IN ('queued', 'skipped_cap', 'skipped_duplicate')`,
    ),
  }),
);

export type ListingImportBatch = typeof listingImportBatches.$inferSelect;
export type ListingImportBatchItem =
  typeof listingImportBatchItems.$inferSelect;

export const portalFeedPulls = pgTable(
  'portal_feed_pulls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    portalId: text('portal_id').notNull(),
    minuteBucket: timestamp('minute_bucket', { withTimezone: true }).notNull(),
    pullCount: integer('pull_count').notNull().default(1),
    listingCount: integer('listing_count').notNull().default(0),
    rejectedCount: integer('rejected_count').notNull().default(0),
    statusCode: integer('status_code').notNull().default(200),
    userAgent: text('user_agent'),
    lastPulledAt: timestamp('last_pulled_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    bucketUnique: uniqueIndex('portal_feed_pulls_bucket_unique').on(
      t.userId,
      t.portalId,
      t.minuteBucket,
    ),
    userRecentIdx: index('portal_feed_pulls_user_recent_idx').on(
      t.userId,
      t.lastPulledAt,
    ),
  }),
);

export type PortalFeedPull = typeof portalFeedPulls.$inferSelect;

// Track 11 — per-listing analytics event types
export type ListingEvent = typeof listingEvents.$inferSelect;
export type NewListingEvent = typeof listingEvents.$inferInsert;
export const LISTING_EVENT_KINDS = ['view', 'wa_click', 'contact_open', 'video_play', 'share'] as const;
export type ListingEventKind = (typeof LISTING_EVENT_KINDS)[number];

export const adminAuditLog = pgTable(
  'admin_audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorUserId: uuid('actor_user_id'),
    actorEmail: text('actor_email').notNull(),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id'),
    metadata: jsonb('metadata'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    createdIdx: index('admin_audit_log_created_idx').on(t.createdAt),
  }),
);
export type AdminAuditLog = typeof adminAuditLog.$inferSelect;
export type NewAdminAuditLog = typeof adminAuditLog.$inferInsert;

// --- Viewing scheduling --------------------------------------------------
// Recurring weekly availability (rules) + on-demand slot computation. We never
// materialize slot rows; `viewings` is both the booking record and the lock.

export const schedulingSettings = pgTable('scheduling_settings', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  slotLengthMin: integer('slot_length_min').notNull().default(30),
  bufferMin: integer('buffer_min').notNull().default(15),
  minNoticeHours: integer('min_notice_hours').notNull().default(12),
  horizonDays: integer('horizon_days').notNull().default(21),
  holdExpiryHours: integer('hold_expiry_hours').notNull().default(24),
  reminderLeadMin: integer('reminder_lead_min').notNull().default(120),
  bookingsEnabledDefault: boolean('bookings_enabled_default')
    .notNull()
    .default(true),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const availabilityWindows = pgTable(
  'availability_windows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // 0 = Sunday … 6 = Saturday (JS getDay convention).
    weekday: integer('weekday').notNull(),
    // Minutes from midnight in the agent's agentProfile.timezone.
    startMinute: integer('start_minute').notNull(),
    endMinute: integer('end_minute').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    userWeekdayIdx: index('availability_windows_user_weekday_idx').on(
      t.userId, t.weekday,
    ),
    weekdayRange: check(
      'availability_windows_weekday_range',
      sql`${t.weekday} >= 0 AND ${t.weekday} <= 6`,
    ),
    minuteOrder: check(
      'availability_windows_minute_order',
      sql`${t.startMinute} >= 0 AND ${t.endMinute} <= 1440 AND ${t.startMinute} < ${t.endMinute}`,
    ),
  }),
);

export const viewings = pgTable(
  'viewings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    listingId: uuid('listing_id').references(() => listings.id, {
      onDelete: 'set null',
    }),
    conversationId: uuid('conversation_id').references(() => conversations.id, {
      onDelete: 'set null',
    }),
    buyerJid: text('buyer_jid'),
    buyerName: text('buyer_name'),
    buyerWhatsappE164: text('buyer_whatsapp_e164'),
    startAt: timestamp('start_at', { withTimezone: true }).notNull(),
    endAt: timestamp('end_at', { withTimezone: true }).notNull(),
    status: viewingStatusEnum('status').notNull().default('pending'),
    source: viewingSourceEnum('source').notNull(),
    holdExpiresAt: timestamp('hold_expires_at', { withTimezone: true }),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    notes: text('notes'),
    // SCHED-01 (migration 0100). What actually happened at the viewing. Written
    // by recordViewingOutcome from the agent's post-viewing WhatsApp reply or
    // from the agenda. 'attended'/'no_show' also advance status to 'completed'.
    outcome: viewingOutcomeEnum('outcome'),
    outcomeAt: timestamp('outcome_at', { withTimezone: true }),
    outcomeSource: text('outcome_source'),
    outcomePromptedAt: timestamp('outcome_prompted_at', { withTimezone: true }),
    // Opaque token behind the buyer's manage/cancel link. Minted on confirm.
    buyerToken: text('buyer_token'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    orgUserStartIdx: index('viewings_org_user_start_idx').on(
      t.orgId,
      t.userId,
      t.startAt,
    ),
    userStartIdx: index('viewings_user_start_idx').on(t.userId, t.startAt),
    userStatusIdx: index('viewings_user_status_idx').on(t.userId, t.status),
    conversationIdx: index('viewings_conversation_idx').on(t.conversationId),
    buyerTokenUnique: uniqueIndex('viewings_buyer_token_unique')
      .on(t.buyerToken)
      .where(sql`${t.buyerToken} IS NOT NULL`),
    outcomePendingIdx: index('viewings_outcome_pending_idx')
      .on(t.endAt)
      .where(sql`${t.status} = 'confirmed' AND ${t.outcome} IS NULL`),
    // NOTE: the no-overlap EXCLUDE constraint (btree_gist) is added by hand in
    // the migration SQL — Drizzle can't express exclusion constraints, so
    // `db:push` (schema.ts only) CANNOT create it. It is defined in 0029 and
    // reproduced idempotently in 0045_audit_remediation.sql (audit M9), but a
    // fresh `baseline` journals both as applied without running their SQL, so
    // a freshly bootstrapped instance silently lacked it. 0134_bootstrap_guards.sql
    // (migrate:baseline-execute) is the repair path for that gap — it runs on
    // both a fresh baseline AND a previously-migrated instance that has since
    // lost the constraint, so every environment that runs the migrate chain
    // ends up with the only double-booking guard. See the DB-backed assertion
    // in schema.test.ts.
  }),
);

export type SchedulingSettings = typeof schedulingSettings.$inferSelect;
export type NewSchedulingSettings = typeof schedulingSettings.$inferInsert;
export type AvailabilityWindow = typeof availabilityWindows.$inferSelect;
export type NewAvailabilityWindow = typeof availabilityWindows.$inferInsert;
export type Viewing = typeof viewings.$inferSelect;
export type NewViewing = typeof viewings.$inferInsert;

// SCHED-03 (migration 0102): date-specific overrides + per-market holiday data.
export const availabilityOverrides = pgTable(
  'availability_overrides',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Calendar date in agent_profile.timezone. 'YYYY-MM-DD'. */
    localDate: date('local_date').notNull(),
    /** 'block' removes availability; 'open' cancels a block on the same date. */
    kind: text('kind').notNull(),
    startMinute: integer('start_minute'),
    endMinute: integer('end_minute'),
    label: text('label'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    userDateIdx: index('availability_overrides_user_date_idx').on(t.userId, t.localDate),
    kindCheck: check('availability_overrides_kind_check', sql`${t.kind} IN ('block', 'open')`),
    minuteOrder: check(
      'availability_overrides_minute_order',
      sql`(${t.startMinute} IS NULL AND ${t.endMinute} IS NULL) OR (${t.startMinute} >= 0 AND ${t.endMinute} <= 1440 AND ${t.startMinute} < ${t.endMinute})`,
    ),
  }),
);

/**
 * Per-market public holidays, as DATA. Argentina is the first fully-populated
 * market; every other market is added by INSERT, never by code. Nothing in the
 * application hardcodes a holiday for any country.
 */
export const marketHolidayPresets = pgTable(
  'market_holiday_presets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    marketCode: text('market_code').notNull(),
    localDate: date('local_date').notNull(),
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    unique: uniqueIndex('market_holiday_presets_unique').on(t.marketCode, t.localDate),
  }),
);

export type AvailabilityOverrideRow = typeof availabilityOverrides.$inferSelect;
export type NewAvailabilityOverride = typeof availabilityOverrides.$inferInsert;
export type MarketHolidayPreset = typeof marketHolidayPresets.$inferSelect;

// SCHED-04 (migration 0103): provider-agnostic calendar connections.
export const agentCalendarConnections = pgTable(
  'agent_calendar_connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    accountEmail: text('account_email'),
    externalCalendarId: text('external_calendar_id').notNull().default('primary'),
    accessTokenEncrypted: text('access_token_encrypted'),
    refreshTokenEncrypted: text('refresh_token_encrypted'),
    tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }),
    scopes: text('scopes'),
    readBusyEnabled: boolean('read_busy_enabled').notNull().default(true),
    writeEventsEnabled: boolean('write_events_enabled').notNull().default(true),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
    lastSyncError: text('last_sync_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    userProviderUnique: uniqueIndex('agent_calendar_connections_user_provider_unique').on(
      t.userId,
      t.provider,
    ),
  }),
);

export const calendarBusyBlocks = pgTable(
  'calendar_busy_blocks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => agentCalendarConnections.id, { onDelete: 'cascade' }),
    startAt: timestamp('start_at', { withTimezone: true }).notNull(),
    endAt: timestamp('end_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    userStartIdx: index('calendar_busy_blocks_user_start_idx').on(t.userId, t.startAt),
    orderCheck: check(
      'calendar_busy_blocks_order',
      sql`${t.startAt} < ${t.endAt}`,
    ),
  }),
);

export const viewingCalendarEvents = pgTable(
  'viewing_calendar_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    viewingId: uuid('viewing_id')
      .notNull()
      .references(() => viewings.id, { onDelete: 'cascade' }),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => agentCalendarConnections.id, { onDelete: 'cascade' }),
    externalEventId: text('external_event_id').notNull(),
    syncedStatus: text('synced_status').notNull(),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    unique: uniqueIndex('viewing_calendar_events_unique').on(t.viewingId, t.connectionId),
  }),
);

export type AgentCalendarConnection = typeof agentCalendarConnections.$inferSelect;
export type CalendarBusyBlock = typeof calendarBusyBlocks.$inferSelect;
export type ViewingCalendarEvent = typeof viewingCalendarEvents.$inferSelect;

// SCHED-05 (migration 0104): WhatsApp Flows booking handshake.
export const viewingFlowSessions = pgTable(
  'viewing_flow_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    flowToken: text('flow_token').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id').references(() => conversations.id, {
      onDelete: 'cascade',
    }),
    listingId: uuid('listing_id').references(() => listings.id, {
      onDelete: 'set null',
    }),
    buyerJid: text('buyer_jid').notNull(),
    offeredSlots: jsonb('offered_slots')
      .$type<{ startAt: string; endAt: string }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    tokenUnique: uniqueIndex('viewing_flow_sessions_token_unique').on(t.flowToken),
    expiryIdx: index('viewing_flow_sessions_expiry_idx')
      .on(t.expiresAt)
      .where(sql`${t.consumedAt} IS NULL`),
  }),
);

export type ViewingFlowSession = typeof viewingFlowSessions.$inferSelect;
export type NewViewingFlowSession = typeof viewingFlowSessions.$inferInsert;

// --- Dual chatbot (Sales Concierge + Ops Assistant) --------------------

export const ASSISTANT_ESCALATION_KINDS = ['sales', 'support'] as const;
export type AssistantEscalationKind = (typeof ASSISTANT_ESCALATION_KINDS)[number];

export const ASSISTANT_ESCALATION_STATUSES = [
  'open',
  'notified',
  'failed_notify',
  'closed',
] as const;
export type AssistantEscalationStatus = (typeof ASSISTANT_ESCALATION_STATUSES)[number];

export const assistantEscalations = pgTable(
  'assistant_escalations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: text('kind').notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    issue: text('issue').notNull(),
    transcriptSummary: text('transcript_summary'),
    contactEmail: text('contact_email'),
    contactName: text('contact_name'),
    status: text('status').notNull().default('open'),
    notifyError: text('notify_error'),
    metadata: jsonb('metadata'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    kindStatusIdx: index('assistant_escalations_kind_status_idx').on(t.kind, t.status),
    kindCheck: check(
      'assistant_escalations_kind_check',
      sql`${t.kind} IN ('sales','support')`,
    ),
    statusCheck: check(
      'assistant_escalations_status_check',
      sql`${t.status} IN ('open','notified','failed_notify','closed')`,
    ),
  }),
);

export const opsAssistantThreads = pgTable(
  'ops_assistant_threads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title'),
    activePage: text('active_page'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    userUpdatedIdx: index('ops_assistant_threads_user_updated_idx').on(
      t.userId,
      t.updatedAt,
    ),
  }),
);

export const opsAssistantMessages = pgTable(
  'ops_assistant_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    threadId: uuid('thread_id')
      .notNull()
      .references(() => opsAssistantThreads.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    body: text('body').notNull(),
    responseJson: jsonb('response_json'),
    model: text('model'),
    latencyMs: integer('latency_ms'),
    promptTokens: integer('prompt_tokens'),
    completionTokens: integer('completion_tokens'),
    costUsd: numeric('cost_usd', { precision: 10, scale: 6 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    threadTimeIdx: index('ops_assistant_messages_thread_time_idx').on(
      t.threadId,
      t.createdAt,
    ),
    userThreadIdx: index('ops_assistant_messages_user_thread_idx').on(
      t.userId,
      t.threadId,
    ),
    roleCheck: check(
      'ops_assistant_messages_role_check',
      sql`${t.role} IN ('user','assistant','tool')`,
    ),
  }),
);

export const opsAssistantToolCalls = pgTable(
  'ops_assistant_tool_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    messageId: uuid('message_id')
      .notNull()
      .references(() => opsAssistantMessages.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    toolName: text('tool_name').notNull(),
    argumentsJson: jsonb('arguments_json'),
    resultSummary: text('result_summary'),
    status: text('status').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    messageIdx: index('ops_assistant_tool_calls_message_idx').on(t.messageId),
    statusCheck: check(
      'ops_assistant_tool_calls_status_check',
      sql`${t.status} IN ('ok','denied','error')`,
    ),
  }),
);

export const opsAssistantFeedback = pgTable(
  'ops_assistant_feedback',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    messageId: uuid('message_id')
      .notNull()
      .references(() => opsAssistantMessages.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    rating: integer('rating').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    messageUserUnique: uniqueIndex('ops_assistant_feedback_message_user_unique').on(
      t.messageId,
      t.userId,
    ),
    ratingCheck: check(
      'ops_assistant_feedback_rating_check',
      sql`${t.rating} IN (-1, 1)`,
    ),
  }),
);

// ───────────────────────────────────────────────────────────────────────────────
// Data cleanup jobs — durable post-erasure work (R2 / Stripe / providers).
// Intentionally NO FK to users: rows must survive user deletion long enough to
// finish external teardown. See production-readiness data-trust lane.
// ───────────────────────────────────────────────────────────────────────────────

export const dataCleanupJobs = pgTable(
  'data_cleanup_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Snapshot of the erased user's id — not a foreign key.
    userIdSnapshot: uuid('user_id_snapshot').notNull(),
    kind: text('kind').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    availableAt: timestamp('available_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastError: text('last_error'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    statusAvailableAtIdx: index('data_cleanup_jobs_status_available_at_idx').on(
      t.status,
      t.availableAt,
    ),
    userIdSnapshotIdx: index('data_cleanup_jobs_user_id_snapshot_idx').on(
      t.userIdSnapshot,
    ),
    kindCheck: check(
      'data_cleanup_jobs_kind_check',
      sql`${t.kind} IN ('r2_delete','provider_delete')`,
    ),
    statusCheck: check(
      'data_cleanup_jobs_status_check',
      sql`${t.status} IN ('pending','running','succeeded','failed')`,
    ),
  }),
);

// In-app notifications for team events. One row per recipient per event; the
// bell in the app sidebar reads the recent list + the unread count. `orgId` is
// nullable context (the team the event happened in) and cascades if the org is
// deleted. `kind` is a small closed vocabulary (member_joined | member_left |
// cap_reached | billing_dispute_opened, plus the render-less ledger kind
// renewal_notice) held in TypeScript (no CHECK), so adding a kind needs no
// migration. Only BELL_NOTIFICATION_KINDS reach the bell: the reads in
// notifications.ts filter on that allow-list, so a ledger-only row can never
// show up blank or inflate the unread badge. `data` carries a tiny render payload
// ({ name?, kind? }, or the dispute detail the bell does not render). Emits
// are best-effort and off the money path — never inside spend() or a credit tx.
//
// `dedupeKey` is optional durable identity for once-per-window alerts
// (cap_reached). Partial unique (user_id, dedupe_key) WHERE dedupe_key IS NOT
// NULL lets concurrent/retried cap failures conflict-ignore safely. Join/leave
// rows keep dedupe_key NULL and never collide.
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // The recipient. Cascades so a deleted user's notifications go with them.
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // The org the event happened in (context only). Nullable; cascades on org
    // delete so a disbanded team leaves no dangling rows.
    orgId: uuid('org_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    kind: text('kind').notNull(),
    data: jsonb('data')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    // Optional durable identity for deduped kinds (cap alerts). Null for
    // non-deduped events. See notifyMemberCapReached / migration 0091.
    dedupeKey: text('dedupe_key'),
    // Null = unread. Set to now() when the recipient marks it read.
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    // Powers the recent-list read (newest first, scoped to the recipient).
    userCreatedIdx: index('notifications_user_created_idx').on(
      t.userId,
      t.createdAt,
    ),
    // Powers the unread badge count: WHERE user_id = $1 AND read_at IS NULL.
    // Partial so the index stays tiny (unread rows only).
    userUnreadIdx: index('notifications_user_unread_idx')
      .on(t.userId)
      .where(sql`${t.readAt} IS NULL`),
    // Durable once-per-(recipient, key) for opt-in dedupe (cap alerts).
    userDedupeUnique: uniqueIndex('notifications_user_dedupe_key_unique')
      .on(t.userId, t.dedupeKey)
      .where(sql`${t.dedupeKey} IS NOT NULL`),
  }),
);

/**
 * Immutable AI-alteration provenance (who/when/model/technique + original key).
 * See packages/db/migrations/0126_media_ai_disclosures.sql.
 */
export const mediaAiDisclosures = pgTable(
  'media_ai_disclosures',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    subjectKind: text('subject_kind').notNull(),
    subjectId: uuid('subject_id').notNull(),
    originalR2Key: text('original_r2_key'),
    alteredR2Key: text('altered_r2_key'),
    provider: text('provider').notNull(),
    model: text('model'),
    technique: text('technique').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    orgIdx: index('media_ai_disclosures_org_idx').on(t.orgId),
    userCreatedIdx: index('media_ai_disclosures_user_created_idx').on(
      t.userId,
      t.createdAt,
    ),
    subjectIdx: index('media_ai_disclosures_subject_idx').on(
      t.subjectKind,
      t.subjectId,
    ),
    subjectKindCheck: check(
      'media_ai_disclosures_subject_kind_check',
      sql`${t.subjectKind} IN ('listing_photo', 'video', 'marketing_post')`,
    ),
    alteredKeyUnique: uniqueIndex('media_ai_disclosures_altered_key_unique')
      .on(t.alteredR2Key)
      .where(sql`${t.alteredR2Key} IS NOT NULL`),
  }),
);

/**
 * Monthly hard bound on unmetered photo classification vision calls.
 * See packages/db/migrations/0127_photo_classification_usage.sql.
 */
export const photoClassificationUsage = pgTable(
  'photo_classification_usage',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    periodMonth: date('period_month').notNull(),
    used: integer('used').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    usedCheck: check(
      'photo_classification_usage_used_check',
      sql`${t.used} >= 0`,
    ),
    orgIdx: index('photo_classification_usage_org_idx').on(t.orgId),
    userMonthUnique: uniqueIndex('photo_classification_usage_user_month_unique')
      .on(t.userId, t.periodMonth)
      .where(sql`${t.orgId} IS NULL`),
    orgMonthUnique: uniqueIndex('photo_classification_usage_org_month_unique')
      .on(t.orgId, t.periodMonth)
      .where(sql`${t.orgId} IS NOT NULL`),
  }),
);

export type AssistantEscalation = typeof assistantEscalations.$inferSelect;
export type NewAssistantEscalation = typeof assistantEscalations.$inferInsert;
export type OpsAssistantThread = typeof opsAssistantThreads.$inferSelect;
export type NewOpsAssistantThread = typeof opsAssistantThreads.$inferInsert;
export type OpsAssistantMessage = typeof opsAssistantMessages.$inferSelect;
export type NewOpsAssistantMessage = typeof opsAssistantMessages.$inferInsert;
export type OpsAssistantToolCall = typeof opsAssistantToolCalls.$inferSelect;
export type NewOpsAssistantToolCall = typeof opsAssistantToolCalls.$inferInsert;
export type OpsAssistantFeedback = typeof opsAssistantFeedback.$inferSelect;
export type NewOpsAssistantFeedback = typeof opsAssistantFeedback.$inferInsert;
export type DataCleanupJob = typeof dataCleanupJobs.$inferSelect;
export type NewDataCleanupJob = typeof dataCleanupJobs.$inferInsert;
export type NotificationRow = typeof notifications.$inferSelect;
export type NewNotificationRow = typeof notifications.$inferInsert;

// ───────────────────────────────────────────────────────────────────────────────
// Open-Source Self-Hosted Tables: registration_invites, instance_settings,
// usage_counters
// ───────────────────────────────────────────────────────────────────────────────

export const registrationInvites = pgTable(
  'registration_invites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull().unique(),
    email: text('email'),
    role: text('role').$type<'admin' | 'member'>().notNull().default('member'),
    createdBy: uuid('created_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    usedBy: uuid('used_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    usedAt: timestamp('used_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    roleCheck: check(
      'registration_invites_role_check',
      sql`${t.role} IN ('admin', 'member')`,
    ),
    emailIdx: index('registration_invites_email_idx')
      .on(t.email)
      .where(sql`${t.email} IS NOT NULL`),
  }),
);

export type RegistrationInvite = typeof registrationInvites.$inferSelect;
export type NewRegistrationInvite = typeof registrationInvites.$inferInsert;

export const instanceSettings = pgTable('instance_settings', {
  key: text('key').primaryKey(),
  valueEncrypted: text('value_encrypted'),
  isSecret: boolean('is_secret').notNull().default(false),
  updatedBy: uuid('updated_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type InstanceSetting = typeof instanceSettings.$inferSelect;
export type NewInstanceSetting = typeof instanceSettings.$inferInsert;

export const usageCounters = pgTable(
  'usage_counters',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    memberUserId: uuid('member_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    kind: text('kind').notNull(),
    periodKey: text('period_key').notNull(),
    count: integer('count').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    personalUnique: uniqueIndex('usage_counters_personal_unique')
      .on(t.ownerUserId, t.kind, t.periodKey)
      .where(sql`${t.orgId} IS NULL AND ${t.memberUserId} IS NULL`),
    orgUnique: uniqueIndex('usage_counters_org_unique')
      .on(t.orgId, t.kind, t.periodKey)
      .where(sql`${t.orgId} IS NOT NULL AND ${t.memberUserId} IS NULL`),
    orgMemberUnique: uniqueIndex('usage_counters_org_member_unique')
      .on(t.orgId, t.memberUserId, t.kind, t.periodKey)
      .where(sql`${t.orgId} IS NOT NULL AND ${t.memberUserId} IS NOT NULL`),
    countCheck: check('usage_counters_count_check', sql`${t.count} >= 0`),
  }),
);

export type UsageCounter = typeof usageCounters.$inferSelect;
export type NewUsageCounter = typeof usageCounters.$inferInsert;
