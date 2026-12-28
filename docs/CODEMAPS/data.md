<!-- Updated: 2026-12-27 | Token estimate: ~1500 | Genesis 0001_init.sql + OSS tables -->

# Data Model

Drizzle ORM + PostgreSQL 16. Single source of truth:
`packages/db/src/schema.ts` and hand-written SQL migrations under
`packages/db/migrations/` starting from the clean genesis baseline
`0001_init.sql`. `0002_listing_title_and_area.sql` adds `listings.title` and
turns `listings.m2` / `m2_covered` into decimals.

## Migration Policy

- Migrations run via `packages/db/src/migrate.ts` (`up` | `status`), tracked in
  `_migrations` with fail-closed lock (`5s`) and statement (`600s`) timeouts.
  A session advisory lock makes a second runner wait for the first.
- **Never** run `pnpm db:generate` or `pnpm db:push` against production:
  Drizzle cannot express `btree_gist`, `pg_trgm`, `viewings_no_overlap`, or
  custom SQL triggers and would silently drop them.

## Non-Drizzle PostgreSQL Objects Preserved in `0001_init.sql`

1. Extensions: `btree_gist` and `pg_trgm`.
2. `viewings_no_overlap` `EXCLUDE USING gist` constraint preventing double-booked
   viewing windows per agent.
3. `conversations_buyer_name_trgm_idx` GIN trigram index for fast inbox search.
4. Workspace-scope consistency triggers enforcing `org_id` integrity across
   workspace-owned tables.
5. Active-team-assignee triggers preventing invalid assignments across orgs.
6. Mutation-fence triggers supporting safe concurrent workspace transitions.
7. `org_display_name_chars_valid` check constraint on organization display names.

## Tables by Domain

### Auth, Users, Invites & Instance Config
- `users` — `id` (uuid pk), `email` (unique), `email_verified`, `name`, `image`,
  `brand_name`, `password_hash` (`scrypt`), `password_updated_at`, `role`
  (`'admin' | 'member'`), `session_version`, `failed_login_attempts`,
  `locked_until`, `active_org_id → organizations.id`.
- `accounts`, `sessions`, `verification_tokens` — Auth.js v5 Drizzle adapter tables.
- `registration_invites` — Invite-only signup codes (`REGISTRATION_MODE=invite`)
  with optional email restriction, role, expiry, and single-use tracking.
- `instance_settings` — Key/value runtime configuration store. Secret values are
  encrypted at rest with **AES-256-GCM** (`packages/db/src/secret-crypto.ts`),
  keyed from `APP_ENCRYPTION_KEY` or HKDF-SHA256(`AUTH_SECRET`).
  `deploy/backup/backup.sh` keeps the time of the last good backup in the
  `system.backup_heartbeat` row, for the Ops page and the stale-backup alert. The worker notes the
  one-time photo clean-up in `system.photo_location_cleanup`.
- `admin_audit_log` — Immutable log of admin actions and setting changes.

### Brokerage Teams & Optional Soft Quotas
- `organizations`, `org_members` (`manager | agent | viewer`, optional
  `monthly_*_cap`), `org_invitations`.
- `workspace_mutation_fences`, `workspace_mutation_reconciliation_receipts`,
  `workspace_upload_intents` (binds HMAC-signed `/api/uploads/:token` uploads to
  authenticated workspace + size/MIME bounds).
- `usage_counters` — Lightweight atomic daily/monthly usage counters replacing
  the legacy credit ledger so operators can cap their own AI/import usage.
  `countMemberUsage` counts videos, AI replies (`message`) and photo edits of each
  member against their `monthly_*_cap`; `returnMemberUsage` gives a failed one back.
- `org_members.accepting_leads` — paused members. The `lead-claim` sweep hands their
  new buyers on (`passOnLeadsOfPausedMembers`), then tells the owner about unclaimed ones.

### Listings, Imports & Media
- `agent_profile` — Public storefront bio, slug, branding, market, locale, contact.
- `listings`, `listing_photos`, `listing_events`, `owner_reports`,
  `portal_feed_pulls`. `listings.title` is the agent's own name for a listing and
  never leaves the dashboard; sizes are m² with two decimals, enough to return
  the exact ft² an agent typed.
- `listing_imports`, `listing_import_batches`, `listing_import_batch_items`.
- `videos`, `job_steps`, `video_events`, `job_outbox` (`SKIP LOCKED`
  transactional outbox), `media_ai_disclosures`, `photo_classification_usage`.
- `marketing_posts`, `marketing_post_assets`, `marketing_events`,
  `marketing_brand_memory`, `marketing_generation_locks`,
  `marketing_generation_reconciliations`.

### Messaging, CRM & Scheduling
- `whatsapp_sessions` — Channel session state and encrypted credentials/secrets.
- `conversations` (`channel`: `web` | `telegram` | `whatsapp`), `messages`,
  `conversation_reads`.
- `leads`, `lead_events`, `match_scores`.
- `scheduling_settings`, `availability_windows`, `availability_overrides`,
  `market_holiday_presets`, `viewings`, `viewing_flow_sessions`,
  `agent_calendar_connections`, `calendar_busy_blocks`,
  `viewing_calendar_events`.
- `notifications`, `briefing_sends`, `agent_digest_sends`,
  `assistant_escalations`, `ops_assistant_threads`, `ops_assistant_messages`,
  `ops_assistant_tool_calls`, `ops_assistant_feedback`, `data_cleanup_jobs`.

## Removed Legacy SaaS Tables

Completely removed in the Apache-2.0 revamp: `subscriptions`, `credit_ledger`,
`credit_operations`, `referrals`, `fx_rates`, `prospect_proof_sessions`,
`grader_results`, `concierge_sessions`, `concierge_messages`,
`concierge_daily_spend`, `marketing_leads`, `winback_sends`,
`signup_attribution`, `nudges`, `testimonial_requests`, `funnel_events`.
