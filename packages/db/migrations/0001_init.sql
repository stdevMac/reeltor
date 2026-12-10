-- 0001_init.sql — Reeltor Open-Source Genesis Schema
-- Clean squashed genesis migration: 60 tables, 20 enums, all constraints,
-- indexes, extensions, exclusion constraints, and workspace-safety triggers.

CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TYPE "public"."agent_focus" AS ENUM('buyer_side', 'listing_side', 'both');
CREATE TYPE "public"."conversation_mode" AS ENUM('auto', 'escalated', 'awaiting_agent', 'taken_over', 'paused', 'opted_out', 'web_only', 'reply_pending_approval');
CREATE TYPE "public"."input_type" AS ENUM('url', 'upload');
CREATE TYPE "public"."job_step" AS ENUM('ingest', 'clips', 'voiceover', 'overlay', 'closing', 'assemble', 'upload');
CREATE TYPE "public"."job_step_status" AS ENUM('pending', 'running', 'done', 'failed');
CREATE TYPE "public"."lead_stage" AS ENUM('new', 'contacted', 'viewing_scheduled', 'offer', 'reserved', 'closed', 'lost');
CREATE TYPE "public"."lead_state" AS ENUM('soft', 'qualified');
CREATE TYPE "public"."listing_status" AS ENUM('draft', 'active', 'pending', 'sold', 'rented', 'held');
CREATE TYPE "public"."market_code" AS ENUM('AR', 'BR', 'UAE', 'US', 'MX', 'ES', 'UK');
CREATE TYPE "public"."message_direction" AS ENUM('in', 'out', 'escalation_out', 'agent_reply_in', 'system');
CREATE TYPE "public"."operation_type" AS ENUM('sale', 'rent', 'temporary');
CREATE TYPE "public"."org_invitation_status" AS ENUM('pending', 'accepted', 'revoked', 'expired');
CREATE TYPE "public"."org_member_status" AS ENUM('active', 'removed');
CREATE TYPE "public"."org_role" AS ENUM('manager', 'agent', 'viewer');
CREATE TYPE "public"."property_type" AS ENUM('apartment', 'house', 'ph', 'land', 'office', 'commercial', 'warehouse');
CREATE TYPE "public"."vibe" AS ENUM('cinematic', 'warm', 'modern');
CREATE TYPE "public"."video_status" AS ENUM('queued', 'processing', 'ready', 'failed');
CREATE TYPE "public"."viewing_outcome" AS ENUM('attended', 'no_show', 'cancelled_onsite');
CREATE TYPE "public"."viewing_source" AS ENUM('whatsapp_ai', 'public_page');
CREATE TYPE "public"."viewing_status" AS ENUM('pending', 'confirmed', 'declined', 'cancelled', 'expired', 'completed');
CREATE TABLE IF NOT EXISTS "accounts" (
	"user_id" uuid NOT NULL,
	"type" text NOT NULL,
	"provider" text NOT NULL,
	"provider_account_id" text NOT NULL,
	"refresh_token" text,
	"access_token" text,
	"expires_at" integer,
	"token_type" text,
	"scope" text,
	"id_token" text,
	"session_state" text,
	CONSTRAINT "accounts_provider_provider_account_id_pk" PRIMARY KEY("provider","provider_account_id")
);

CREATE TABLE IF NOT EXISTS "admin_audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_user_id" uuid,
	"actor_email" text NOT NULL,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "agent_calendar_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"account_email" text,
	"external_calendar_id" text DEFAULT 'primary' NOT NULL,
	"access_token_encrypted" text,
	"refresh_token_encrypted" text,
	"token_expires_at" timestamp with time zone,
	"scopes" text,
	"read_busy_enabled" boolean DEFAULT true NOT NULL,
	"write_events_enabled" boolean DEFAULT true NOT NULL,
	"last_sync_at" timestamp with time zone,
	"last_sync_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "agent_digest_sends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"period_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "agent_profile" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"previous_slugs" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"display_name" text NOT NULL,
	"bio" text,
	"specialty" text,
	"city" text,
	"avatar_r2_key" text,
	"palette" jsonb,
	"voice_sample_r2_key" text,
	"tone_summary" text,
	"languages" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"personal_whatsapp_e164" text,
	"license_number" text,
	"areas_served" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"instagram_handle" text,
	"tiktok_handle" text,
	"business_hours" text,
	"timezone" text,
	"calendar_feed_token" text,
	"autonomy_level" text DEFAULT 'auto' NOT NULL,
	"ai_name" text,
	"ai_tone" text,
	"closing_card_template" text,
	"market" "market_code",
	"web_chat_ai_enabled" boolean DEFAULT true NOT NULL,
	"portal_feed_enabled" boolean DEFAULT false NOT NULL,
	"voice_replies_enabled" boolean DEFAULT false NOT NULL,
	"voice_reply_daily_cap" integer,
	"interactive_carousel_enabled" boolean DEFAULT false NOT NULL,
	"rental_requirements" jsonb,
	"agent_knowledge" jsonb,
	"qualification_questions" jsonb,
	"focus" "agent_focus",
	"price_band" text,
	"onboarding_listing_url" text,
	"onboarding_listing_imported_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_profile_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "agent_profile_slug_unique" UNIQUE("slug"),
	CONSTRAINT "agent_profile_slug_format" CHECK ("agent_profile"."slug" ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'),
	CONSTRAINT "agent_profile_phone_e164" CHECK ("agent_profile"."personal_whatsapp_e164" IS NULL OR "agent_profile"."personal_whatsapp_e164" ~ '^\+[1-9][0-9]{6,14}$'),
	CONSTRAINT "agent_profile_voice_reply_daily_cap_check" CHECK ("agent_profile"."voice_reply_daily_cap" IS NULL OR "agent_profile"."voice_reply_daily_cap" BETWEEN 0 AND 500),
	CONSTRAINT "agent_profile_ai_name_len" CHECK ("agent_profile"."ai_name" IS NULL OR char_length("agent_profile"."ai_name") BETWEEN 2 AND 40),
	CONSTRAINT "agent_profile_ai_tone_allowed" CHECK ("agent_profile"."ai_tone" IS NULL OR "agent_profile"."ai_tone" IN ('warm', 'direct', 'formal'))
);

CREATE TABLE IF NOT EXISTS "assistant_escalations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"user_id" uuid,
	"issue" text NOT NULL,
	"transcript_summary" text,
	"contact_email" text,
	"contact_name" text,
	"status" text DEFAULT 'open' NOT NULL,
	"notify_error" text,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assistant_escalations_kind_check" CHECK ("assistant_escalations"."kind" IN ('sales','support')),
	CONSTRAINT "assistant_escalations_status_check" CHECK ("assistant_escalations"."status" IN ('open','notified','failed_notify','closed'))
);

CREATE TABLE IF NOT EXISTS "availability_overrides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"local_date" date NOT NULL,
	"kind" text NOT NULL,
	"start_minute" integer,
	"end_minute" integer,
	"label" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "availability_overrides_kind_check" CHECK ("availability_overrides"."kind" IN ('block', 'open')),
	CONSTRAINT "availability_overrides_minute_order" CHECK (("availability_overrides"."start_minute" IS NULL AND "availability_overrides"."end_minute" IS NULL) OR ("availability_overrides"."start_minute" >= 0 AND "availability_overrides"."end_minute" <= 1440 AND "availability_overrides"."start_minute" < "availability_overrides"."end_minute"))
);

CREATE TABLE IF NOT EXISTS "availability_windows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"weekday" integer NOT NULL,
	"start_minute" integer NOT NULL,
	"end_minute" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "availability_windows_weekday_range" CHECK ("availability_windows"."weekday" >= 0 AND "availability_windows"."weekday" <= 6),
	CONSTRAINT "availability_windows_minute_order" CHECK ("availability_windows"."start_minute" >= 0 AND "availability_windows"."end_minute" <= 1440 AND "availability_windows"."start_minute" < "availability_windows"."end_minute")
);

CREATE TABLE IF NOT EXISTS "briefing_sends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"sent_date" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "calendar_busy_blocks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_busy_blocks_order" CHECK ("calendar_busy_blocks"."start_at" < "calendar_busy_blocks"."end_at")
);

CREATE TABLE IF NOT EXISTS "conversation_reads" (
	"user_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"last_read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_reads_user_id_conversation_id_pk" PRIMARY KEY("user_id","conversation_id")
);

CREATE TABLE IF NOT EXISTS "conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"listing_id" uuid,
	"buyer_jid" text NOT NULL,
	"buyer_name" text,
	"buyer_locale" text,
	"buyer_bsuid" text,
	"buyer_parent_bsuid" text,
	"buyer_wa_username" text,
	"channel" text DEFAULT 'whatsapp' NOT NULL,
	"pending_contact" boolean DEFAULT false NOT NULL,
	"mode" "conversation_mode" DEFAULT 'auto' NOT NULL,
	"is_demo" boolean DEFAULT false NOT NULL,
	"last_message_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reply_token" text,
	"pending_draft" text,
	"last_escalated_at" timestamp with time zone,
	"escalation_ping_count" integer DEFAULT 0 NOT NULL,
	"escalation_last_ping_at" timestamp with time zone,
	"pending_viewing_offer" jsonb,
	"ad_referral" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "data_cleanup_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id_snapshot" uuid NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_cleanup_jobs_kind_check" CHECK ("data_cleanup_jobs"."kind" IN ('r2_delete','provider_delete')),
	CONSTRAINT "data_cleanup_jobs_status_check" CHECK ("data_cleanup_jobs"."status" IN ('pending','running','succeeded','failed'))
);

CREATE TABLE IF NOT EXISTS "instance_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value_encrypted" text,
	"is_secret" boolean DEFAULT false NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "job_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"topic" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone NOT NULL,
	"claimed_at" timestamp with time zone,
	"claim_token" uuid,
	"claimed_by" text,
	"last_error" text,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_outbox_dedupe_key_unique" UNIQUE("dedupe_key"),
	CONSTRAINT "job_outbox_status_check" CHECK ("job_outbox"."status" IN ('pending', 'publishing', 'published', 'failed'))
);

CREATE TABLE IF NOT EXISTS "job_steps" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"video_id" uuid NOT NULL,
	"step" "job_step" NOT NULL,
	"status" "job_step_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone
);

CREATE TABLE IF NOT EXISTS "lead_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_id" uuid NOT NULL,
	"actor_user_id" uuid,
	"kind" text NOT NULL,
	"source" text DEFAULT 'agent' NOT NULL,
	"body" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"conversation_id" uuid,
	"listing_id" uuid,
	"buyer_jid" text NOT NULL,
	"buyer_bsuid" text,
	"buyer_parent_bsuid" text,
	"buyer_wa_username" text,
	"state" "lead_state" DEFAULT 'soft' NOT NULL,
	"stage" "lead_stage" DEFAULT 'new' NOT NULL,
	"stage_changed_at" timestamp with time zone,
	"dormant_at" timestamp with time zone,
	"dormant_warned_at" timestamp with time zone,
	"assigned_at" timestamp with time zone,
	"claimed_at" timestamp with time zone,
	"assignment_escalated_at" timestamp with time zone,
	"merged_into_lead_id" uuid,
	"merged_at" timestamp with time zone,
	"preferences" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_message_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "listing_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"listing_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"visitor_hash" text NOT NULL,
	"locale" text,
	CONSTRAINT "listing_events_kind_check" CHECK ("listing_events"."kind" IN ('view', 'wa_click', 'contact_open', 'video_play', 'share'))
);

CREATE TABLE IF NOT EXISTS "listing_import_batch_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"url" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"import_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listing_import_batch_items_status_check" CHECK ("listing_import_batch_items"."status" IN ('queued', 'skipped_cap', 'skipped_duplicate'))
);

CREATE TABLE IF NOT EXISTS "listing_import_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"profile_url" text NOT NULL,
	"source" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_count" integer DEFAULT 0 NOT NULL,
	"queued_count" integer DEFAULT 0 NOT NULL,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"failure_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listing_import_batches_status_check" CHECK ("listing_import_batches"."status" IN ('pending', 'expanding', 'queued', 'failed'))
);

CREATE TABLE IF NOT EXISTS "listing_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"source_url" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"batch_id" uuid,
	"source_kind" text DEFAULT 'url' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listing_imports_source_kind_check" CHECK ("listing_imports"."source_kind" IN ('url', 'image'))
);

CREATE TABLE IF NOT EXISTS "listing_photos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"listing_id" uuid NOT NULL,
	"order_index" integer DEFAULT 0 NOT NULL,
	"r2_key" text NOT NULL,
	"is_public" boolean DEFAULT true NOT NULL,
	"caption" text,
	"room_tag" text,
	"classification_status" text DEFAULT 'pending' NOT NULL,
	"classification_generation" integer DEFAULT 1 NOT NULL,
	"classification_claim_token" uuid,
	"classification_claim_protocol_version" integer,
	"classification_claim_expires_at" timestamp with time zone,
	"classification_error" text,
	"classification_provider_state" text DEFAULT 'not_started' NOT NULL,
	"classification_provider_attempt_token" uuid,
	"classification_provider_started_at" timestamp with time zone,
	"classification_provider_result" text,
	"classification_provider_reconciliation_outcome" text,
	"classification_provider_reconciliation_reason" text,
	"classification_provider_reconciled_attempt_reference" text,
	"classification_provider_reconciled_at" timestamp with time zone,
	"classified_at" timestamp with time zone,
	"touched_up_r2_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listing_photos_classification_status_check" CHECK ("listing_photos"."classification_status" IN ('pending', 'classified', 'failed')),
	CONSTRAINT "listing_photos_classification_generation_check" CHECK ("listing_photos"."classification_generation" >= 1),
	CONSTRAINT "listing_photos_classification_claim_check" CHECK ("listing_photos"."classification_status" = 'pending' OR "listing_photos"."classification_claim_token" IS NULL),
	CONSTRAINT "listing_photos_classification_claim_lease_check" CHECK ("listing_photos"."classification_claim_token" IS NULL OR "listing_photos"."classification_claim_expires_at" IS NOT NULL),
	CONSTRAINT "listing_photos_classification_claim_protocol_check" CHECK ((
        "listing_photos"."classification_claim_token" IS NULL
        AND "listing_photos"."classification_claim_protocol_version" IS NULL
      ) OR (
        "listing_photos"."classification_claim_token" IS NOT NULL
        AND "listing_photos"."classification_claim_protocol_version" IS NOT NULL
        AND "listing_photos"."classification_claim_protocol_version" = 2
      )),
	CONSTRAINT "listing_photos_classification_error_check" CHECK ("listing_photos"."classification_error" IS NULL OR "listing_photos"."classification_error" IN (
        'classification_configuration_unavailable',
        'classification_provider_unavailable',
        'classification_invalid_response',
        'classification_outcome_unknown',
        'classification_claim_expired',
        'classification_internal_error'
      )),
	CONSTRAINT "listing_photos_classification_provider_state_check" CHECK ("listing_photos"."classification_provider_state" IN (
        'not_started',
        'in_flight',
        'result_recorded',
        'outcome_unknown',
        'succeeded'
      )),
	CONSTRAINT "listing_photos_classification_provider_lifecycle_check" CHECK ((
        "listing_photos"."classification_provider_state" = 'not_started'
        AND "listing_photos"."classification_provider_attempt_token" IS NULL
        AND "listing_photos"."classification_provider_started_at" IS NULL
        AND "listing_photos"."classification_provider_result" IS NULL
      ) OR (
        "listing_photos"."classification_provider_state" IN ('in_flight', 'outcome_unknown')
        AND "listing_photos"."classification_provider_attempt_token" IS NOT NULL
        AND "listing_photos"."classification_provider_started_at" IS NOT NULL
        AND "listing_photos"."classification_provider_result" IS NULL
      ) OR (
        "listing_photos"."classification_provider_state" IN ('result_recorded', 'succeeded')
        AND "listing_photos"."classification_provider_attempt_token" IS NOT NULL
        AND "listing_photos"."classification_provider_started_at" IS NOT NULL
        AND "listing_photos"."classification_provider_result" IN (
          'general', 'kitchen', 'bathroom', 'bedroom', 'living', 'dining',
          'balcony', 'hallway', 'exterior', 'pool', 'garage', 'laundry',
          'closet', 'office'
        )
      )),
	CONSTRAINT "listing_photos_classification_provider_status_check" CHECK ((
        "listing_photos"."classification_provider_state" NOT IN ('in_flight', 'result_recorded')
        OR "listing_photos"."classification_status" = 'pending'
      ) AND (
        "listing_photos"."classification_provider_state" <> 'outcome_unknown'
        OR "listing_photos"."classification_status" = 'failed'
      ) AND (
        "listing_photos"."classification_provider_state" <> 'succeeded'
        OR "listing_photos"."classification_status" = 'classified'
      )),
	CONSTRAINT "listing_photos_classification_provider_reconciliation_check" CHECK ((
        "listing_photos"."classification_provider_reconciliation_outcome" IS NULL
        AND "listing_photos"."classification_provider_reconciliation_reason" IS NULL
        AND "listing_photos"."classification_provider_reconciled_attempt_reference" IS NULL
        AND "listing_photos"."classification_provider_reconciled_at" IS NULL
      ) OR (
        "listing_photos"."classification_provider_reconciliation_outcome" IN ('accepted', 'not_completed')
        AND char_length("listing_photos"."classification_provider_reconciliation_reason") BETWEEN 12 AND 500
        AND "listing_photos"."classification_provider_reconciliation_reason" !~ '[[:cntrl:]]'
        AND "listing_photos"."classification_provider_reconciled_attempt_reference" ~ '^[a-f0-9]{64}$'
        AND "listing_photos"."classification_provider_reconciled_at" IS NOT NULL
      ))
);

CREATE TABLE IF NOT EXISTS "listings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"slug" text NOT NULL,
	"status" "listing_status" DEFAULT 'draft' NOT NULL,
	"operation_type" "operation_type",
	"address_full" text NOT NULL,
	"address_public_part" text,
	"price_cents" bigint,
	"currency" text DEFAULT 'USD' NOT NULL,
	"beds" integer,
	"baths" integer,
	"m2" integer,
	"m2_covered" integer,
	"market" "market_code",
	"fees" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"property_type" "property_type",
	"neighborhood" text,
	"parking_spots" integer,
	"floor" text,
	"age" text,
	"orientation" text,
	"disposition" text,
	"public_slug" text,
	"is_published" boolean DEFAULT false NOT NULL,
	"published_at" timestamp with time zone,
	"owner_report_enabled" boolean DEFAULT false NOT NULL,
	"lat" double precision,
	"lng" double precision,
	"amenities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"description_long" text,
	"notes" text,
	"field_visibility" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_sample" boolean DEFAULT false NOT NULL,
	"is_demo" boolean DEFAULT false NOT NULL,
	"accepts_viewings" boolean DEFAULT false NOT NULL,
	"rental_requirements" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "market_holiday_presets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"market_code" text NOT NULL,
	"local_date" date NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "marketing_brand_memory" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"voice_summary" text,
	"preferred_ctas" text[] DEFAULT '{}'::text[] NOT NULL,
	"preferred_hashtags" text[] DEFAULT '{}'::text[] NOT NULL,
	"banned_phrases" text[] DEFAULT '{}'::text[] NOT NULL,
	"successful_phrases" text[] DEFAULT '{}'::text[] NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_generated_at" timestamp with time zone,
	"last_edited_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "marketing_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"listing_id" uuid,
	"post_id" uuid,
	"event" text NOT NULL,
	"opportunity_type" text,
	"template" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "marketing_generation_locks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"request_id" text NOT NULL,
	"locked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"provider_started_at" timestamp with time zone,
	"provider_stage" text,
	"provider_operation" text,
	"workspace_lease_token" uuid,
	"workspace_authority_epoch" bigint,
	CONSTRAINT "marketing_generation_locks_workspace_lease_binding_check" CHECK ((
        "marketing_generation_locks"."workspace_lease_token" IS NULL
        AND "marketing_generation_locks"."workspace_authority_epoch" IS NULL
      ) OR (
        "marketing_generation_locks"."workspace_lease_token" IS NOT NULL
        AND "marketing_generation_locks"."workspace_authority_epoch" IS NOT NULL
      )),
	CONSTRAINT "marketing_generation_locks_provider_stage_check" CHECK ("marketing_generation_locks"."provider_stage" IS NULL OR "marketing_generation_locks"."provider_stage" IN ('touchup_provider', 'campaign_provider')),
	CONSTRAINT "marketing_generation_locks_provider_operation_check" CHECK (COALESCE((
        "marketing_generation_locks"."provider_stage" IS NULL
        AND "marketing_generation_locks"."provider_operation" IS NULL
      ) OR (
        "marketing_generation_locks"."provider_stage" = 'touchup_provider'
        AND "marketing_generation_locks"."provider_operation" = 'touchup'
      ) OR (
        "marketing_generation_locks"."provider_stage" = 'campaign_provider'
        AND "marketing_generation_locks"."provider_operation" IN (
          'campaign_brief',
          'campaign_copy_recommended',
          'campaign_copy_emotional',
          'campaign_copy_direct'
        )
      ),
      false)),
	CONSTRAINT "marketing_generation_locks_stage_binding_check" CHECK ("marketing_generation_locks"."provider_stage" IS NULL OR ("marketing_generation_locks"."provider_started_at" IS NOT NULL AND "marketing_generation_locks"."provider_stage" IN ('touchup_provider', 'campaign_provider')))
);

CREATE TABLE IF NOT EXISTS "marketing_generation_reconciliations" (
	"generation_reference" text PRIMARY KEY NOT NULL,
	"user_id_snapshot" uuid NOT NULL,
	"org_id_snapshot" uuid,
	"request_reference" text NOT NULL,
	"workspace_authority_epoch" bigint,
	"workspace_lease_reference" text,
	"ambiguous_stage" text,
	"ambiguous_operation" text,
	"outcome" text NOT NULL,
	"reason" text NOT NULL,
	"actor_user_id_snapshot" uuid NOT NULL,
	"actor_email_snapshot" text NOT NULL,
	"reconciled_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "marketing_generation_reconciliations_references_check" CHECK ("marketing_generation_reconciliations"."generation_reference" ~ '^[a-f0-9]{64}$'
        AND "marketing_generation_reconciliations"."request_reference" ~ '^([a-f0-9]{64}|v2:[a-f0-9]{64})$'
        AND ("marketing_generation_reconciliations"."workspace_lease_reference" IS NULL OR "marketing_generation_reconciliations"."workspace_lease_reference" ~ '^[a-f0-9]{64}$')),
	CONSTRAINT "marketing_generation_reconciliations_binding_check" CHECK (("marketing_generation_reconciliations"."workspace_authority_epoch" IS NULL) = ("marketing_generation_reconciliations"."workspace_lease_reference" IS NULL)),
	CONSTRAINT "marketing_generation_reconciliations_outcome_check" CHECK ("marketing_generation_reconciliations"."outcome" IN ('confirmed_failure', 'confirmed_success')),
	CONSTRAINT "marketing_generation_reconciliations_ambiguous_stage_check" CHECK ("marketing_generation_reconciliations"."ambiguous_stage" IS NULL OR "marketing_generation_reconciliations"."ambiguous_stage" IN ('touchup_provider', 'campaign_provider')),
	CONSTRAINT "marketing_generation_reconciliations_ambiguous_operation_check" CHECK (COALESCE((
        "marketing_generation_reconciliations"."ambiguous_stage" IS NULL
        AND "marketing_generation_reconciliations"."ambiguous_operation" IS NULL
      ) OR (
        "marketing_generation_reconciliations"."ambiguous_stage" = 'touchup_provider'
        AND "marketing_generation_reconciliations"."ambiguous_operation" = 'touchup'
      ) OR (
        "marketing_generation_reconciliations"."ambiguous_stage" = 'campaign_provider'
        AND "marketing_generation_reconciliations"."ambiguous_operation" IN (
          'legacy_campaign',
          'campaign_brief',
          'campaign_copy_recommended',
          'campaign_copy_emotional',
          'campaign_copy_direct'
        )
      ),
      false)),
	CONSTRAINT "marketing_generation_reconciliations_evidence_check" CHECK (char_length("marketing_generation_reconciliations"."reason") BETWEEN 12 AND 500
        AND "marketing_generation_reconciliations"."reason" !~ E'[\r\n]'
        AND char_length("marketing_generation_reconciliations"."actor_email_snapshot") BETWEEN 3 AND 320)
);

CREATE TABLE IF NOT EXISTS "marketing_post_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"aspect" text NOT NULL,
	"r2_key" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"content_type" text DEFAULT 'image/png' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "marketing_posts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"listing_id" uuid,
	"template" text NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"language" text,
	"caption" text,
	"hashtags" text[] DEFAULT '{}'::text[] NOT NULL,
	"hero_photo_r2_key" text,
	"r2_key_1x1" text,
	"r2_key_9x16" text,
	"scheduled_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"reminder_sent_at" timestamp with time zone,
	"reminder_claimed_at" timestamp with time zone,
	"reminder_claim_token" text,
	"caption_updated_at" timestamp with time zone,
	"generation_meta" jsonb,
	"listing_snapshot" jsonb,
	"template_inputs" jsonb,
	"request_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "match_scores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"listing_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"score" integer NOT NULL,
	"reasoning" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "match_scores_score_range" CHECK ("match_scores"."score" BETWEEN 0 AND 100)
);

CREATE TABLE IF NOT EXISTS "media_ai_disclosures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"subject_kind" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"original_r2_key" text,
	"altered_r2_key" text,
	"provider" text NOT NULL,
	"model" text,
	"technique" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_ai_disclosures_subject_kind_check" CHECK ("media_ai_disclosures"."subject_kind" IN ('listing_photo', 'video', 'marketing_post'))
);

CREATE TABLE IF NOT EXISTS "messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"direction" "message_direction" NOT NULL,
	"sender_jid" text,
	"body_text" text,
	"media" jsonb,
	"ai_meta" jsonb,
	"wa_message_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"kind" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"dedupe_key" text,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "ops_assistant_feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"message_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"rating" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ops_assistant_feedback_rating_check" CHECK ("ops_assistant_feedback"."rating" IN (-1, 1))
);

CREATE TABLE IF NOT EXISTS "ops_assistant_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	"body" text NOT NULL,
	"response_json" jsonb,
	"model" text,
	"latency_ms" integer,
	"prompt_tokens" integer,
	"completion_tokens" integer,
	"cost_usd" numeric(10, 6),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ops_assistant_messages_role_check" CHECK ("ops_assistant_messages"."role" IN ('user','assistant','tool'))
);

CREATE TABLE IF NOT EXISTS "ops_assistant_threads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"title" text,
	"active_page" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "ops_assistant_tool_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"message_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"tool_name" text NOT NULL,
	"arguments_json" jsonb,
	"result_summary" text,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ops_assistant_tool_calls_status_check" CHECK ("ops_assistant_tool_calls"."status" IN ('ok','denied','error'))
);

CREATE TABLE IF NOT EXISTS "org_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" "org_role" DEFAULT 'agent' NOT NULL,
	"token" text NOT NULL,
	"status" "org_invitation_status" DEFAULT 'pending' NOT NULL,
	"invited_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	CONSTRAINT "org_invitations_token_unique" UNIQUE("token")
);

CREATE TABLE IF NOT EXISTS "org_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "org_role" DEFAULT 'agent' NOT NULL,
	"status" "org_member_status" DEFAULT 'active' NOT NULL,
	"monthly_video_cap" integer,
	"monthly_message_cap" integer,
	"monthly_touchup_cap" integer,
	"accepting_leads" boolean DEFAULT true NOT NULL,
	"last_assigned_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"brand_name" text,
	"slug" text NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"lead_visibility" text DEFAULT 'org' NOT NULL,
	"client_visibility" text DEFAULT 'org' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organizations_slug_unique" UNIQUE("slug"),
	CONSTRAINT "organizations_slug_format" CHECK ("organizations"."slug" ~ '^[a-z0-9][a-z0-9-]*$'),
	CONSTRAINT "organizations_lead_visibility_check" CHECK ("organizations"."lead_visibility" IN ('org', 'assigned')),
	CONSTRAINT "organizations_client_visibility_check" CHECK ("organizations"."client_visibility" IN ('org', 'assigned'))
);

CREATE TABLE IF NOT EXISTS "owner_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"listing_id" uuid NOT NULL,
	"period_key" text NOT NULL,
	"stats" jsonb NOT NULL,
	"commentary" text,
	"cost_usd" numeric(10, 6) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "photo_classification_usage" (
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"period_month" date NOT NULL,
	"used" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "photo_classification_usage_used_check" CHECK ("photo_classification_usage"."used" >= 0)
);

CREATE TABLE IF NOT EXISTS "portal_feed_pulls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"portal_id" text NOT NULL,
	"minute_bucket" timestamp with time zone NOT NULL,
	"pull_count" integer DEFAULT 1 NOT NULL,
	"listing_count" integer DEFAULT 0 NOT NULL,
	"rejected_count" integer DEFAULT 0 NOT NULL,
	"status_code" integer DEFAULT 200 NOT NULL,
	"user_agent" text,
	"last_pulled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "registration_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"email" text,
	"role" text DEFAULT 'member' NOT NULL,
	"created_by" uuid,
	"used_by" uuid,
	"used_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "registration_invites_code_unique" UNIQUE("code"),
	CONSTRAINT "registration_invites_role_check" CHECK ("registration_invites"."role" IN ('admin', 'member'))
);

CREATE TABLE IF NOT EXISTS "scheduling_settings" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"slot_length_min" integer DEFAULT 30 NOT NULL,
	"buffer_min" integer DEFAULT 15 NOT NULL,
	"min_notice_hours" integer DEFAULT 12 NOT NULL,
	"horizon_days" integer DEFAULT 21 NOT NULL,
	"hold_expiry_hours" integer DEFAULT 24 NOT NULL,
	"reminder_lead_min" integer DEFAULT 120 NOT NULL,
	"bookings_enabled_default" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "sessions" (
	"session_token" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"expires" timestamp with time zone NOT NULL
);

CREATE TABLE IF NOT EXISTS "usage_counters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"org_id" uuid,
	"member_user_id" uuid,
	"kind" text NOT NULL,
	"period_key" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_counters_count_check" CHECK ("usage_counters"."count" >= 0)
);

CREATE TABLE IF NOT EXISTS "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"email_verified" timestamp with time zone,
	"name" text,
	"image" text,
	"locale" text,
	"brand_name" text,
	"brand_logo_r2_key" text,
	"first_lead_celebrated_at" timestamp with time zone,
	"marketing_opt_out_at" timestamp with time zone,
	"password_hash" text,
	"password_updated_at" timestamp with time zone,
	"role" text DEFAULT 'member' NOT NULL,
	"session_version" integer DEFAULT 1 NOT NULL,
	"failed_login_attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"is_demo" boolean DEFAULT false NOT NULL,
	"active_org_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email"),
	CONSTRAINT "users_role_check" CHECK ("users"."role" IN ('admin', 'member'))
);

CREATE TABLE IF NOT EXISTS "verification_tokens" (
	"identifier" text NOT NULL,
	"token" text NOT NULL,
	"expires" timestamp with time zone NOT NULL,
	CONSTRAINT "verification_tokens_identifier_token_pk" PRIMARY KEY("identifier","token")
);

CREATE TABLE IF NOT EXISTS "video_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"video_id" uuid NOT NULL,
	"event" text NOT NULL,
	"referrer" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "videos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"attempt_token" uuid DEFAULT gen_random_uuid() NOT NULL,
	"legacy_attempt_token" uuid,
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"listing_id" uuid,
	"music_track_id" text,
	"language" text,
	"closing_card_template" text,
	"public_slug" text,
	"status" "video_status" DEFAULT 'queued' NOT NULL,
	"input_type" "input_type" NOT NULL,
	"source_url" text,
	"source_photos" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"listing_meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"vibe" "vibe" DEFAULT 'cinematic' NOT NULL,
	"voiceover" boolean DEFAULT true NOT NULL,
	"aspect_ratios" text[] DEFAULT ARRAY['16:9','9:16']::text[] NOT NULL,
	"output_streamable_url" text,
	"output_master_r2_key" text,
	"output_portrait_r2_key" text,
	"r2_key_9x16" text,
	"r2_key_1x1" text,
	"r2_key_whatsapp" text,
	"whatsapp_cut_bytes" integer,
	"whatsapp_cut_seconds" integer,
	"r2_key_16x9_unbranded" text,
	"error" text,
	"error_display" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "videos_public_slug_unique" UNIQUE("public_slug"),
	CONSTRAINT "videos_whatsapp_cut_bytes_check" CHECK ("videos"."whatsapp_cut_bytes" IS NULL OR "videos"."whatsapp_cut_bytes" > 0)
);

CREATE TABLE IF NOT EXISTS "viewing_calendar_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"viewing_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"external_event_id" text NOT NULL,
	"synced_status" text NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "viewing_flow_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"flow_token" text NOT NULL,
	"user_id" uuid NOT NULL,
	"conversation_id" uuid,
	"listing_id" uuid,
	"buyer_jid" text NOT NULL,
	"offered_slots" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "viewings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"listing_id" uuid,
	"conversation_id" uuid,
	"buyer_jid" text,
	"buyer_name" text,
	"buyer_whatsapp_e164" text,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone NOT NULL,
	"status" "viewing_status" DEFAULT 'pending' NOT NULL,
	"source" "viewing_source" NOT NULL,
	"hold_expires_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"notes" text,
	"outcome" "viewing_outcome",
	"outcome_at" timestamp with time zone,
	"outcome_source" text,
	"outcome_prompted_at" timestamp with time zone,
	"buyer_token" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "viewings_start_before_end_check" CHECK ("start_at" < "end_at")
);

CREATE TABLE IF NOT EXISTS "whatsapp_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"work_jid" text,
	"kapso_customer_id" text,
	"phone_number_id" text,
	"display_phone_number" text,
	"webhook_secret_encrypted" text,
	"connection_type" text DEFAULT 'coexistence' NOT NULL,
	"last_connected_at" timestamp with time zone,
	"last_disconnect_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_sessions_user_id_unique" UNIQUE("user_id")
);

CREATE TABLE IF NOT EXISTS "workspace_mutation_fences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"authority_epoch" bigint DEFAULT 0 NOT NULL,
	"lease_token" uuid,
	"operation_key" text,
	"kind" text,
	"phase" text,
	"captured_scope_kind" text,
	"captured_org_id" uuid,
	"captured_role" "org_role",
	"lease_expires_at" timestamp with time zone,
	"heartbeat_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_mutation_fences_phase_check" CHECK ("workspace_mutation_fences"."phase" IS NULL OR "workspace_mutation_fences"."phase" IN ('reserved', 'provider_in_flight', 'resolution_required')),
	CONSTRAINT "workspace_mutation_fences_coherent_check" CHECK ((
        "workspace_mutation_fences"."lease_token" IS NULL
        AND "workspace_mutation_fences"."operation_key" IS NULL
        AND "workspace_mutation_fences"."kind" IS NULL
        AND "workspace_mutation_fences"."phase" IS NULL
        AND "workspace_mutation_fences"."captured_scope_kind" IS NULL
        AND "workspace_mutation_fences"."captured_org_id" IS NULL
        AND "workspace_mutation_fences"."captured_role" IS NULL
        AND "workspace_mutation_fences"."lease_expires_at" IS NULL
        AND "workspace_mutation_fences"."heartbeat_at" IS NULL
        AND "workspace_mutation_fences"."started_at" IS NULL
      ) OR (
        "workspace_mutation_fences"."lease_token" IS NOT NULL
        AND "workspace_mutation_fences"."operation_key" IS NOT NULL
        AND "workspace_mutation_fences"."kind" IS NOT NULL
        AND "workspace_mutation_fences"."phase" IS NOT NULL
        AND "workspace_mutation_fences"."captured_scope_kind" IS NOT NULL
        AND "workspace_mutation_fences"."lease_expires_at" IS NOT NULL
        AND "workspace_mutation_fences"."heartbeat_at" IS NOT NULL
        AND "workspace_mutation_fences"."started_at" IS NOT NULL
        AND (
          ("workspace_mutation_fences"."captured_scope_kind" = 'personal' AND "workspace_mutation_fences"."captured_org_id" IS NULL AND "workspace_mutation_fences"."captured_role" IS NULL)
          OR
          ("workspace_mutation_fences"."captured_scope_kind" = 'organization' AND "workspace_mutation_fences"."captured_org_id" IS NOT NULL AND "workspace_mutation_fences"."captured_role" IS NOT NULL)
        )
      ))
);

CREATE TABLE IF NOT EXISTS "workspace_mutation_reconciliation_receipts" (
	"user_id" uuid NOT NULL,
	"authority_epoch" bigint NOT NULL,
	"lease_reference" text NOT NULL,
	"outcome" text NOT NULL,
	"kind" text NOT NULL,
	"reconciled_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_mutation_reconciliation_receipts_pk" PRIMARY KEY("user_id","authority_epoch","lease_reference"),
	CONSTRAINT "workspace_mutation_reconciliation_receipts_lease_ref_check" CHECK ("workspace_mutation_reconciliation_receipts"."lease_reference" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "workspace_mutation_reconciliation_receipts_outcome_check" CHECK ("workspace_mutation_reconciliation_receipts"."outcome" IN ('confirmed_success', 'confirmed_failure'))
);

CREATE TABLE IF NOT EXISTS "workspace_upload_intents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"intent_token" uuid DEFAULT gen_random_uuid() NOT NULL,
	"user_id_snapshot" uuid NOT NULL,
	"captured_scope_kind" text NOT NULL,
	"captured_org_id" uuid,
	"captured_role" "org_role",
	"authority_epoch" bigint NOT NULL,
	"object_key" text NOT NULL,
	"purpose" text NOT NULL,
	"expected_content_type" text NOT NULL,
	"expected_bytes" bigint NOT NULL,
	"status" text DEFAULT 'issued' NOT NULL,
	"reservation_token" uuid,
	"reservation_expires_at" timestamp with time zone,
	"provider_started_at" timestamp with time zone,
	"cleanup_job_id" uuid,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"quarantined_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_upload_intents_purpose_check" CHECK ("workspace_upload_intents"."purpose" IN ('generic','voice')),
	CONSTRAINT "workspace_upload_intents_status_check" CHECK ("workspace_upload_intents"."status" IN ('issued','reserved','provider_in_flight','consumed','quarantined')),
	CONSTRAINT "workspace_upload_intents_expected_bytes_check" CHECK ("workspace_upload_intents"."expected_bytes" >= 0),
	CONSTRAINT "workspace_upload_intents_expiry_check" CHECK ("workspace_upload_intents"."expires_at" > "workspace_upload_intents"."issued_at"),
	CONSTRAINT "workspace_upload_intents_scope_check" CHECK ((
        ("workspace_upload_intents"."captured_scope_kind" = 'personal' AND "workspace_upload_intents"."captured_org_id" IS NULL AND "workspace_upload_intents"."captured_role" IS NULL)
        OR
        ("workspace_upload_intents"."captured_scope_kind" = 'organization' AND "workspace_upload_intents"."captured_org_id" IS NOT NULL AND "workspace_upload_intents"."captured_role" IS NOT NULL)
      )),
	CONSTRAINT "workspace_upload_intents_lifecycle_check" CHECK ((
        ("workspace_upload_intents"."status" = 'issued' AND "workspace_upload_intents"."reservation_token" IS NULL AND "workspace_upload_intents"."reservation_expires_at" IS NULL AND "workspace_upload_intents"."provider_started_at" IS NULL AND "workspace_upload_intents"."consumed_at" IS NULL AND "workspace_upload_intents"."quarantined_at" IS NULL AND "workspace_upload_intents"."cleanup_job_id" IS NOT NULL)
        OR
        ("workspace_upload_intents"."status" = 'reserved' AND "workspace_upload_intents"."reservation_token" IS NOT NULL AND "workspace_upload_intents"."reservation_expires_at" IS NOT NULL AND "workspace_upload_intents"."provider_started_at" IS NULL AND "workspace_upload_intents"."consumed_at" IS NULL AND "workspace_upload_intents"."quarantined_at" IS NULL AND "workspace_upload_intents"."cleanup_job_id" IS NOT NULL)
        OR
        ("workspace_upload_intents"."status" = 'provider_in_flight' AND "workspace_upload_intents"."reservation_token" IS NOT NULL AND "workspace_upload_intents"."reservation_expires_at" IS NULL AND "workspace_upload_intents"."provider_started_at" IS NOT NULL AND "workspace_upload_intents"."consumed_at" IS NULL AND "workspace_upload_intents"."quarantined_at" IS NULL AND "workspace_upload_intents"."cleanup_job_id" IS NOT NULL)
        OR
        ("workspace_upload_intents"."status" = 'consumed' AND "workspace_upload_intents"."reservation_token" IS NULL AND "workspace_upload_intents"."reservation_expires_at" IS NULL AND "workspace_upload_intents"."provider_started_at" IS NULL AND "workspace_upload_intents"."consumed_at" IS NOT NULL AND "workspace_upload_intents"."quarantined_at" IS NULL AND "workspace_upload_intents"."cleanup_job_id" IS NULL)
        OR
        ("workspace_upload_intents"."status" = 'quarantined' AND "workspace_upload_intents"."reservation_token" IS NULL AND "workspace_upload_intents"."reservation_expires_at" IS NULL AND "workspace_upload_intents"."provider_started_at" IS NULL AND "workspace_upload_intents"."consumed_at" IS NULL AND "workspace_upload_intents"."quarantined_at" IS NOT NULL AND "workspace_upload_intents"."cleanup_job_id" IS NOT NULL)
      ))
);

DO $$ BEGIN
 ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "agent_calendar_connections" ADD CONSTRAINT "agent_calendar_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "agent_digest_sends" ADD CONSTRAINT "agent_digest_sends_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "agent_profile" ADD CONSTRAINT "agent_profile_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "assistant_escalations" ADD CONSTRAINT "assistant_escalations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "availability_overrides" ADD CONSTRAINT "availability_overrides_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "availability_windows" ADD CONSTRAINT "availability_windows_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "briefing_sends" ADD CONSTRAINT "briefing_sends_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "calendar_busy_blocks" ADD CONSTRAINT "calendar_busy_blocks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "calendar_busy_blocks" ADD CONSTRAINT "calendar_busy_blocks_connection_id_agent_calendar_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."agent_calendar_connections"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "conversation_reads" ADD CONSTRAINT "conversation_reads_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "conversation_reads" ADD CONSTRAINT "conversation_reads_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "conversations" ADD CONSTRAINT "conversations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "conversations" ADD CONSTRAINT "conversations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "conversations" ADD CONSTRAINT "conversations_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "instance_settings" ADD CONSTRAINT "instance_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "job_steps" ADD CONSTRAINT "job_steps_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "lead_events" ADD CONSTRAINT "lead_events_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "lead_events" ADD CONSTRAINT "lead_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "leads" ADD CONSTRAINT "leads_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "leads" ADD CONSTRAINT "leads_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "leads" ADD CONSTRAINT "leads_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "leads" ADD CONSTRAINT "leads_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "leads" ADD CONSTRAINT "leads_merged_into_lead_id_leads_id_fk" FOREIGN KEY ("merged_into_lead_id") REFERENCES "public"."leads"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "listing_events" ADD CONSTRAINT "listing_events_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "listing_events" ADD CONSTRAINT "listing_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "listing_import_batch_items" ADD CONSTRAINT "listing_import_batch_items_batch_id_listing_import_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."listing_import_batches"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "listing_import_batch_items" ADD CONSTRAINT "listing_import_batch_items_import_id_listing_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."listing_imports"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "listing_import_batches" ADD CONSTRAINT "listing_import_batches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "listing_import_batches" ADD CONSTRAINT "listing_import_batches_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "listing_imports" ADD CONSTRAINT "listing_imports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "listing_imports" ADD CONSTRAINT "listing_imports_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "listing_photos" ADD CONSTRAINT "listing_photos_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "listings" ADD CONSTRAINT "listings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "listings" ADD CONSTRAINT "listings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "marketing_brand_memory" ADD CONSTRAINT "marketing_brand_memory_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "marketing_brand_memory" ADD CONSTRAINT "marketing_brand_memory_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "marketing_events" ADD CONSTRAINT "marketing_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "marketing_events" ADD CONSTRAINT "marketing_events_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "marketing_events" ADD CONSTRAINT "marketing_events_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "marketing_events" ADD CONSTRAINT "marketing_events_post_id_marketing_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."marketing_posts"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "marketing_generation_locks" ADD CONSTRAINT "marketing_generation_locks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "marketing_generation_locks" ADD CONSTRAINT "marketing_generation_locks_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "marketing_post_assets" ADD CONSTRAINT "marketing_post_assets_post_id_marketing_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."marketing_posts"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "marketing_posts" ADD CONSTRAINT "marketing_posts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "marketing_posts" ADD CONSTRAINT "marketing_posts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "marketing_posts" ADD CONSTRAINT "marketing_posts_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "match_scores" ADD CONSTRAINT "match_scores_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "match_scores" ADD CONSTRAINT "match_scores_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "media_ai_disclosures" ADD CONSTRAINT "media_ai_disclosures_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "media_ai_disclosures" ADD CONSTRAINT "media_ai_disclosures_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "notifications" ADD CONSTRAINT "notifications_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "ops_assistant_feedback" ADD CONSTRAINT "ops_assistant_feedback_message_id_ops_assistant_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."ops_assistant_messages"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "ops_assistant_feedback" ADD CONSTRAINT "ops_assistant_feedback_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "ops_assistant_messages" ADD CONSTRAINT "ops_assistant_messages_thread_id_ops_assistant_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."ops_assistant_threads"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "ops_assistant_messages" ADD CONSTRAINT "ops_assistant_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "ops_assistant_threads" ADD CONSTRAINT "ops_assistant_threads_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "ops_assistant_tool_calls" ADD CONSTRAINT "ops_assistant_tool_calls_message_id_ops_assistant_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."ops_assistant_messages"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "ops_assistant_tool_calls" ADD CONSTRAINT "ops_assistant_tool_calls_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "org_invitations" ADD CONSTRAINT "org_invitations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "org_invitations" ADD CONSTRAINT "org_invitations_invited_by_user_id_users_id_fk" FOREIGN KEY ("invited_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "org_members" ADD CONSTRAINT "org_members_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "org_members" ADD CONSTRAINT "org_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "organizations" ADD CONSTRAINT "organizations_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "owner_reports" ADD CONSTRAINT "owner_reports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "owner_reports" ADD CONSTRAINT "owner_reports_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "photo_classification_usage" ADD CONSTRAINT "photo_classification_usage_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "photo_classification_usage" ADD CONSTRAINT "photo_classification_usage_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "portal_feed_pulls" ADD CONSTRAINT "portal_feed_pulls_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "registration_invites" ADD CONSTRAINT "registration_invites_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "registration_invites" ADD CONSTRAINT "registration_invites_used_by_users_id_fk" FOREIGN KEY ("used_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "scheduling_settings" ADD CONSTRAINT "scheduling_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "usage_counters" ADD CONSTRAINT "usage_counters_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "usage_counters" ADD CONSTRAINT "usage_counters_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "usage_counters" ADD CONSTRAINT "usage_counters_member_user_id_users_id_fk" FOREIGN KEY ("member_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "users" ADD CONSTRAINT "users_active_org_id_organizations_id_fk" FOREIGN KEY ("active_org_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "video_events" ADD CONSTRAINT "video_events_video_id_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."videos"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "videos" ADD CONSTRAINT "videos_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "videos" ADD CONSTRAINT "videos_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "videos" ADD CONSTRAINT "videos_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "viewing_calendar_events" ADD CONSTRAINT "viewing_calendar_events_viewing_id_viewings_id_fk" FOREIGN KEY ("viewing_id") REFERENCES "public"."viewings"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "viewing_calendar_events" ADD CONSTRAINT "viewing_calendar_events_connection_id_agent_calendar_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."agent_calendar_connections"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "viewing_flow_sessions" ADD CONSTRAINT "viewing_flow_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "viewing_flow_sessions" ADD CONSTRAINT "viewing_flow_sessions_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "viewing_flow_sessions" ADD CONSTRAINT "viewing_flow_sessions_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "viewings" ADD CONSTRAINT "viewings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "viewings" ADD CONSTRAINT "viewings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "viewings" ADD CONSTRAINT "viewings_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "viewings" ADD CONSTRAINT "viewings_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "whatsapp_sessions" ADD CONSTRAINT "whatsapp_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "workspace_mutation_fences" ADD CONSTRAINT "workspace_mutation_fences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "workspace_mutation_fences" ADD CONSTRAINT "workspace_mutation_fences_captured_org_id_organizations_id_fk" FOREIGN KEY ("captured_org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "workspace_mutation_reconciliation_receipts" ADD CONSTRAINT "workspace_mutation_reconciliation_receipts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

CREATE INDEX IF NOT EXISTS "admin_audit_log_created_idx" ON "admin_audit_log" USING btree ("created_at");
CREATE UNIQUE INDEX IF NOT EXISTS "agent_calendar_connections_user_provider_unique" ON "agent_calendar_connections" USING btree ("user_id","provider");
CREATE UNIQUE INDEX IF NOT EXISTS "agent_digest_sends_user_kind_period_unique" ON "agent_digest_sends" USING btree ("user_id","kind","period_key");
CREATE UNIQUE INDEX IF NOT EXISTS "agent_profile_calendar_feed_token_unique" ON "agent_profile" USING btree ("calendar_feed_token") WHERE "agent_profile"."calendar_feed_token" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "assistant_escalations_kind_status_idx" ON "assistant_escalations" USING btree ("kind","status");
CREATE INDEX IF NOT EXISTS "availability_overrides_user_date_idx" ON "availability_overrides" USING btree ("user_id","local_date");
CREATE INDEX IF NOT EXISTS "availability_windows_user_weekday_idx" ON "availability_windows" USING btree ("user_id","weekday");
CREATE UNIQUE INDEX IF NOT EXISTS "briefing_sends_user_date_unique" ON "briefing_sends" USING btree ("user_id","sent_date");
CREATE INDEX IF NOT EXISTS "calendar_busy_blocks_user_start_idx" ON "calendar_busy_blocks" USING btree ("user_id","start_at");
CREATE INDEX IF NOT EXISTS "conversation_reads_user_idx" ON "conversation_reads" USING btree ("user_id");
CREATE UNIQUE INDEX IF NOT EXISTS "conversations_user_buyer_unique" ON "conversations" USING btree ("user_id","buyer_jid") WHERE "conversations"."org_id" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "conversations_org_buyer_unique" ON "conversations" USING btree ("org_id","buyer_jid") WHERE "conversations"."org_id" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "conversations_user_buyer_bsuid_unique" ON "conversations" USING btree ("user_id","buyer_bsuid") WHERE "conversations"."buyer_bsuid" IS NOT NULL AND "conversations"."org_id" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "conversations_org_buyer_bsuid_unique" ON "conversations" USING btree ("org_id","buyer_bsuid") WHERE "conversations"."buyer_bsuid" IS NOT NULL AND "conversations"."org_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "conversations_org_user_last_message_idx" ON "conversations" USING btree ("org_id","user_id","last_message_at");
CREATE INDEX IF NOT EXISTS "conversations_user_last_message_idx" ON "conversations" USING btree ("user_id","last_message_at");
CREATE INDEX IF NOT EXISTS "conversations_listing_id_idx" ON "conversations" USING btree ("listing_id");
CREATE INDEX IF NOT EXISTS "conversations_user_mode_idx" ON "conversations" USING btree ("user_id","mode");
CREATE INDEX IF NOT EXISTS "conversations_pending_contact_idx" ON "conversations" USING btree ("user_id","pending_contact");
CREATE UNIQUE INDEX IF NOT EXISTS "conversations_reply_token_unique" ON "conversations" USING btree ("reply_token") WHERE "conversations"."reply_token" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "conversations_escalation_reping_idx" ON "conversations" USING btree ("mode","last_escalated_at") WHERE "conversations"."last_escalated_at" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "data_cleanup_jobs_status_available_at_idx" ON "data_cleanup_jobs" USING btree ("status","available_at");
CREATE INDEX IF NOT EXISTS "data_cleanup_jobs_user_id_snapshot_idx" ON "data_cleanup_jobs" USING btree ("user_id_snapshot");
CREATE INDEX IF NOT EXISTS "job_outbox_claim_idx" ON "job_outbox" USING btree ("available_at","created_at") WHERE "job_outbox"."status" IN ('pending', 'publishing');
CREATE INDEX IF NOT EXISTS "job_outbox_publishing_owner_idx" ON "job_outbox" USING btree ("claimed_by","claim_token") WHERE "job_outbox"."status" = 'publishing';
CREATE INDEX IF NOT EXISTS "job_steps_video_id_idx" ON "job_steps" USING btree ("video_id");
CREATE INDEX IF NOT EXISTS "lead_events_lead_created_idx" ON "lead_events" USING btree ("lead_id","created_at");
CREATE UNIQUE INDEX IF NOT EXISTS "leads_user_buyer_unique" ON "leads" USING btree ("user_id","buyer_jid") WHERE "leads"."org_id" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "leads_org_buyer_unique" ON "leads" USING btree ("org_id","buyer_jid") WHERE "leads"."org_id" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "leads_user_buyer_bsuid_unique" ON "leads" USING btree ("user_id","buyer_bsuid") WHERE "leads"."buyer_bsuid" IS NOT NULL AND "leads"."org_id" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "leads_org_buyer_bsuid_unique" ON "leads" USING btree ("org_id","buyer_bsuid") WHERE "leads"."buyer_bsuid" IS NOT NULL AND "leads"."org_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "leads_org_user_last_message_idx" ON "leads" USING btree ("org_id","user_id","last_message_at");
CREATE INDEX IF NOT EXISTS "leads_user_last_message_idx" ON "leads" USING btree ("user_id","last_message_at");
CREATE INDEX IF NOT EXISTS "leads_conversation_id_idx" ON "leads" USING btree ("conversation_id");
CREATE INDEX IF NOT EXISTS "leads_listing_id_idx" ON "leads" USING btree ("listing_id");
CREATE INDEX IF NOT EXISTS "leads_stage_idx" ON "leads" USING btree ("user_id","stage");
CREATE INDEX IF NOT EXISTS "leads_dormancy_sweep_idx" ON "leads" USING btree ("state","last_message_at") WHERE "leads"."dormant_at" IS NULL;
CREATE INDEX IF NOT EXISTS "leads_unclaimed_idx" ON "leads" USING btree ("assigned_at") WHERE "leads"."claimed_at" IS NULL AND "leads"."assignment_escalated_at" IS NULL;
CREATE INDEX IF NOT EXISTS "leads_merged_into_idx" ON "leads" USING btree ("merged_into_lead_id") WHERE "leads"."merged_into_lead_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "leads_preferences_gin" ON "leads" USING gin ("preferences");
CREATE INDEX IF NOT EXISTS "listing_events_listing_kind_time_idx" ON "listing_events" USING btree ("listing_id","kind","occurred_at");
CREATE UNIQUE INDEX IF NOT EXISTS "listing_import_batch_items_url_unique" ON "listing_import_batch_items" USING btree ("batch_id","url");
CREATE INDEX IF NOT EXISTS "listing_import_batch_items_batch_idx" ON "listing_import_batch_items" USING btree ("batch_id","status");
CREATE INDEX IF NOT EXISTS "listing_import_batches_org_idx" ON "listing_import_batches" USING btree ("org_id");
CREATE INDEX IF NOT EXISTS "listing_import_batches_user_created_idx" ON "listing_import_batches" USING btree ("user_id","created_at");
CREATE INDEX IF NOT EXISTS "listing_imports_org_user_created_idx" ON "listing_imports" USING btree ("org_id","user_id","created_at");
CREATE INDEX IF NOT EXISTS "listing_imports_user_created_idx" ON "listing_imports" USING btree ("user_id","created_at");
CREATE INDEX IF NOT EXISTS "listing_imports_batch_idx" ON "listing_imports" USING btree ("batch_id");
CREATE INDEX IF NOT EXISTS "listing_photos_listing_order_idx" ON "listing_photos" USING btree ("listing_id","order_index");
CREATE INDEX IF NOT EXISTS "listing_photos_listing_classification_idx" ON "listing_photos" USING btree ("listing_id","classification_status");
CREATE UNIQUE INDEX IF NOT EXISTS "listings_user_slug_unique" ON "listings" USING btree ("user_id","slug") WHERE "listings"."org_id" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "listings_org_slug_unique" ON "listings" USING btree ("org_id","slug") WHERE "listings"."org_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "listings_org_user_status_idx" ON "listings" USING btree ("org_id","user_id","status");
CREATE INDEX IF NOT EXISTS "listings_user_status_idx" ON "listings" USING btree ("user_id","status");
CREATE UNIQUE INDEX IF NOT EXISTS "listings_public_slug_unique" ON "listings" USING btree ("public_slug") WHERE "listings"."public_slug" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "listings_user_is_sample_idx" ON "listings" USING btree ("user_id") WHERE "listings"."is_sample" = true;
CREATE INDEX IF NOT EXISTS "listings_public_visibility_idx" ON "listings" USING btree ("is_published","status","updated_at") WHERE "listings"."is_published" = true AND "listings"."is_sample" = false AND "listings"."is_demo" = false;
CREATE INDEX IF NOT EXISTS "listings_owner_report_enabled_idx" ON "listings" USING btree ("user_id") WHERE "listings"."owner_report_enabled";
CREATE UNIQUE INDEX IF NOT EXISTS "market_holiday_presets_unique" ON "market_holiday_presets" USING btree ("market_code","local_date");
CREATE UNIQUE INDEX IF NOT EXISTS "marketing_brand_memory_personal_user_unique" ON "marketing_brand_memory" USING btree ("user_id") WHERE "marketing_brand_memory"."org_id" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "marketing_brand_memory_org_user_unique" ON "marketing_brand_memory" USING btree ("org_id","user_id") WHERE "marketing_brand_memory"."org_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "marketing_events_org_user_created_idx" ON "marketing_events" USING btree ("org_id","user_id","created_at");
CREATE INDEX IF NOT EXISTS "marketing_events_user_created_idx" ON "marketing_events" USING btree ("user_id","created_at");
CREATE INDEX IF NOT EXISTS "marketing_events_post_created_idx" ON "marketing_events" USING btree ("post_id","created_at");
CREATE INDEX IF NOT EXISTS "marketing_events_listing_created_idx" ON "marketing_events" USING btree ("listing_id","created_at");
CREATE UNIQUE INDEX IF NOT EXISTS "marketing_generation_locks_personal_user_unique" ON "marketing_generation_locks" USING btree ("user_id") WHERE "marketing_generation_locks"."org_id" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "marketing_generation_locks_org_user_unique" ON "marketing_generation_locks" USING btree ("org_id","user_id") WHERE "marketing_generation_locks"."org_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "marketing_generation_locks_locked_at_idx" ON "marketing_generation_locks" USING btree ("locked_at");
CREATE UNIQUE INDEX IF NOT EXISTS "marketing_generation_locks_workspace_lease_unique" ON "marketing_generation_locks" USING btree ("workspace_lease_token") WHERE "marketing_generation_locks"."workspace_lease_token" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "marketing_generation_reconciliations_user_reconciled_idx" ON "marketing_generation_reconciliations" USING btree ("user_id_snapshot","reconciled_at");
CREATE INDEX IF NOT EXISTS "marketing_generation_reconciliations_user_request_idx" ON "marketing_generation_reconciliations" USING btree ("user_id_snapshot","request_reference");
CREATE UNIQUE INDEX IF NOT EXISTS "marketing_post_assets_post_aspect_unique" ON "marketing_post_assets" USING btree ("post_id","aspect");
CREATE INDEX IF NOT EXISTS "marketing_post_assets_post_idx" ON "marketing_post_assets" USING btree ("post_id");
CREATE INDEX IF NOT EXISTS "marketing_posts_org_user_created_idx" ON "marketing_posts" USING btree ("org_id","user_id","created_at");
CREATE INDEX IF NOT EXISTS "marketing_posts_user_created_idx" ON "marketing_posts" USING btree ("user_id","created_at");
CREATE INDEX IF NOT EXISTS "marketing_posts_user_scheduled_idx" ON "marketing_posts" USING btree ("user_id","scheduled_at");
CREATE UNIQUE INDEX IF NOT EXISTS "marketing_posts_user_request_unique" ON "marketing_posts" USING btree ("user_id","request_id") WHERE "marketing_posts"."org_id" IS NULL AND "marketing_posts"."request_id" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "marketing_posts_org_request_unique" ON "marketing_posts" USING btree ("org_id","request_id") WHERE "marketing_posts"."org_id" IS NOT NULL AND "marketing_posts"."request_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "marketing_posts_due_reminder_idx" ON "marketing_posts" USING btree ("scheduled_at") WHERE "marketing_posts"."status" = 'scheduled' AND "marketing_posts"."reminder_sent_at" IS NULL;
CREATE INDEX IF NOT EXISTS "marketing_posts_reminder_claim_idx" ON "marketing_posts" USING btree ("reminder_claimed_at") WHERE "marketing_posts"."status" = 'scheduled' AND "marketing_posts"."reminder_sent_at" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "match_scores_listing_lead_unique" ON "match_scores" USING btree ("listing_id","lead_id");
CREATE INDEX IF NOT EXISTS "match_scores_listing_score_idx" ON "match_scores" USING btree ("listing_id","score");
CREATE INDEX IF NOT EXISTS "media_ai_disclosures_org_idx" ON "media_ai_disclosures" USING btree ("org_id");
CREATE INDEX IF NOT EXISTS "media_ai_disclosures_user_created_idx" ON "media_ai_disclosures" USING btree ("user_id","created_at");
CREATE INDEX IF NOT EXISTS "media_ai_disclosures_subject_idx" ON "media_ai_disclosures" USING btree ("subject_kind","subject_id");
CREATE UNIQUE INDEX IF NOT EXISTS "media_ai_disclosures_altered_key_unique" ON "media_ai_disclosures" USING btree ("altered_r2_key") WHERE "media_ai_disclosures"."altered_r2_key" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "messages_conversation_created_idx" ON "messages" USING btree ("conversation_id","created_at");
CREATE UNIQUE INDEX IF NOT EXISTS "messages_conversation_wa_message_id_unique" ON "messages" USING btree ("conversation_id","wa_message_id") WHERE "messages"."wa_message_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "notifications_user_created_idx" ON "notifications" USING btree ("user_id","created_at");
CREATE INDEX IF NOT EXISTS "notifications_user_unread_idx" ON "notifications" USING btree ("user_id") WHERE "notifications"."read_at" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "notifications_user_dedupe_key_unique" ON "notifications" USING btree ("user_id","dedupe_key") WHERE "notifications"."dedupe_key" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "ops_assistant_feedback_message_user_unique" ON "ops_assistant_feedback" USING btree ("message_id","user_id");
CREATE INDEX IF NOT EXISTS "ops_assistant_messages_thread_time_idx" ON "ops_assistant_messages" USING btree ("thread_id","created_at");
CREATE INDEX IF NOT EXISTS "ops_assistant_messages_user_thread_idx" ON "ops_assistant_messages" USING btree ("user_id","thread_id");
CREATE INDEX IF NOT EXISTS "ops_assistant_threads_user_updated_idx" ON "ops_assistant_threads" USING btree ("user_id","updated_at");
CREATE INDEX IF NOT EXISTS "ops_assistant_tool_calls_message_idx" ON "ops_assistant_tool_calls" USING btree ("message_id");
CREATE INDEX IF NOT EXISTS "org_invitations_org_idx" ON "org_invitations" USING btree ("org_id");
CREATE INDEX IF NOT EXISTS "org_invitations_email_idx" ON "org_invitations" USING btree ("email");
CREATE UNIQUE INDEX IF NOT EXISTS "org_invitations_pending_unique" ON "org_invitations" USING btree ("org_id","email") WHERE "org_invitations"."status" = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS "org_members_org_user_unique" ON "org_members" USING btree ("org_id","user_id");
CREATE INDEX IF NOT EXISTS "org_members_user_idx" ON "org_members" USING btree ("user_id");
CREATE INDEX IF NOT EXISTS "org_members_org_idx" ON "org_members" USING btree ("org_id");
CREATE UNIQUE INDEX IF NOT EXISTS "org_members_one_active_per_user" ON "org_members" USING btree ("user_id") WHERE "org_members"."status" = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS "organizations_owner_unique" ON "organizations" USING btree ("owner_user_id");
CREATE UNIQUE INDEX IF NOT EXISTS "owner_reports_listing_period_unique" ON "owner_reports" USING btree ("listing_id","period_key");
CREATE INDEX IF NOT EXISTS "photo_classification_usage_org_idx" ON "photo_classification_usage" USING btree ("org_id");
CREATE UNIQUE INDEX IF NOT EXISTS "photo_classification_usage_user_month_unique" ON "photo_classification_usage" USING btree ("user_id","period_month") WHERE "photo_classification_usage"."org_id" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "photo_classification_usage_org_month_unique" ON "photo_classification_usage" USING btree ("org_id","period_month") WHERE "photo_classification_usage"."org_id" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "portal_feed_pulls_bucket_unique" ON "portal_feed_pulls" USING btree ("user_id","portal_id","minute_bucket");
CREATE INDEX IF NOT EXISTS "portal_feed_pulls_user_recent_idx" ON "portal_feed_pulls" USING btree ("user_id","last_pulled_at");
CREATE INDEX IF NOT EXISTS "registration_invites_email_idx" ON "registration_invites" USING btree ("email") WHERE "registration_invites"."email" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "usage_counters_personal_unique" ON "usage_counters" USING btree ("owner_user_id","kind","period_key") WHERE "usage_counters"."org_id" IS NULL AND "usage_counters"."member_user_id" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "usage_counters_org_unique" ON "usage_counters" USING btree ("org_id","kind","period_key") WHERE "usage_counters"."org_id" IS NOT NULL AND "usage_counters"."member_user_id" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "usage_counters_org_member_unique" ON "usage_counters" USING btree ("org_id","member_user_id","kind","period_key") WHERE "usage_counters"."org_id" IS NOT NULL AND "usage_counters"."member_user_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "video_events_video_id_idx" ON "video_events" USING btree ("video_id");
CREATE INDEX IF NOT EXISTS "videos_org_user_created_idx" ON "videos" USING btree ("org_id","user_id","created_at");
CREATE INDEX IF NOT EXISTS "videos_user_id_idx" ON "videos" USING btree ("user_id");
CREATE INDEX IF NOT EXISTS "videos_user_created_idx" ON "videos" USING btree ("user_id","created_at");
CREATE INDEX IF NOT EXISTS "videos_listing_id_idx" ON "videos" USING btree ("listing_id") WHERE "videos"."listing_id" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "viewing_calendar_events_unique" ON "viewing_calendar_events" USING btree ("viewing_id","connection_id");
CREATE UNIQUE INDEX IF NOT EXISTS "viewing_flow_sessions_token_unique" ON "viewing_flow_sessions" USING btree ("flow_token");
CREATE INDEX IF NOT EXISTS "viewing_flow_sessions_expiry_idx" ON "viewing_flow_sessions" USING btree ("expires_at") WHERE "viewing_flow_sessions"."consumed_at" IS NULL;
CREATE INDEX IF NOT EXISTS "viewings_org_user_start_idx" ON "viewings" USING btree ("org_id","user_id","start_at");
CREATE INDEX IF NOT EXISTS "viewings_user_start_idx" ON "viewings" USING btree ("user_id","start_at");
CREATE INDEX IF NOT EXISTS "viewings_user_status_idx" ON "viewings" USING btree ("user_id","status");
CREATE INDEX IF NOT EXISTS "viewings_conversation_idx" ON "viewings" USING btree ("conversation_id");
CREATE UNIQUE INDEX IF NOT EXISTS "viewings_buyer_token_unique" ON "viewings" USING btree ("buyer_token") WHERE "viewings"."buyer_token" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "viewings_outcome_pending_idx" ON "viewings" USING btree ("end_at") WHERE "viewings"."status" = 'confirmed' AND "viewings"."outcome" IS NULL;
CREATE INDEX IF NOT EXISTS "whatsapp_sessions_phone_number_id_idx" ON "whatsapp_sessions" USING btree ("phone_number_id");
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_sessions_phone_number_id_unique" ON "whatsapp_sessions" USING btree ("phone_number_id") WHERE "whatsapp_sessions"."phone_number_id" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "workspace_mutation_fences_lease_token_unique" ON "workspace_mutation_fences" USING btree ("lease_token") WHERE "workspace_mutation_fences"."lease_token" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "workspace_mutation_fences_reserved_expiry_idx" ON "workspace_mutation_fences" USING btree ("lease_expires_at") WHERE "workspace_mutation_fences"."phase" = 'reserved';
CREATE UNIQUE INDEX IF NOT EXISTS "workspace_upload_intents_token_unique" ON "workspace_upload_intents" USING btree ("intent_token");
CREATE UNIQUE INDEX IF NOT EXISTS "workspace_upload_intents_object_key_unique" ON "workspace_upload_intents" USING btree ("object_key");
CREATE INDEX IF NOT EXISTS "workspace_upload_intents_user_status_expiry_idx" ON "workspace_upload_intents" USING btree ("user_id_snapshot","status","expires_at");
-- ──────────────────────────────────────────────────────────────────────────────
-- Additional foreign keys & indexes not expressed directly in Drizzle schema
-- ──────────────────────────────────────────────────────────────────────────────

DO $$ BEGIN
  ALTER TABLE "listing_imports"
    ADD CONSTRAINT "listing_imports_batch_id_listing_import_batches_id_fk"
    FOREIGN KEY ("batch_id") REFERENCES "public"."listing_import_batches"("id")
    ON DELETE set null ON UPDATE no action;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "marketing_brand_memory_org_idx"
  ON "marketing_brand_memory" USING btree ("org_id");

CREATE INDEX IF NOT EXISTS "marketing_generation_locks_org_idx"
  ON "marketing_generation_locks" USING btree ("org_id");

-- ──────────────────────────────────────────────────────────────────────────────
-- 1. Viewings double-booking guard (btree_gist EXCLUDE constraint)
-- ──────────────────────────────────────────────────────────────────────────────

DO $do$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'viewings_no_overlap'
      AND conrelid = 'public.viewings'::regclass
  ) THEN
    ALTER TABLE "viewings" ADD CONSTRAINT "viewings_no_overlap"
      EXCLUDE USING gist (
        user_id WITH =,
        tstzrange(start_at, end_at) WITH &&
      ) WHERE (status IN ('pending', 'confirmed'));
  END IF;
END $do$;

-- ──────────────────────────────────────────────────────────────────────────────
-- 2. Conversations buyer-name trigram GIN index (pg_trgm)
-- ──────────────────────────────────────────────────────────────────────────────

CREATE INDEX IF NOT EXISTS conversations_buyer_name_trgm_idx
  ON conversations USING GIN (buyer_name gin_trgm_ops)
  WHERE buyer_name IS NOT NULL;

-- ──────────────────────────────────────────────────────────────────────────────
-- 3. Workspace-scope functions & deferred constraint triggers (SEC-01)
-- ──────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.workspace_scope_is_same(
  left_org_id uuid,
  left_user_id uuid,
  right_org_id uuid,
  right_user_id uuid
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN left_org_id IS NOT NULL AND right_org_id IS NOT NULL
      THEN left_org_id = right_org_id
    WHEN left_org_id IS NULL AND right_org_id IS NULL
      THEN left_user_id = right_user_id
    ELSE false
  END
$$;

CREATE OR REPLACE FUNCTION public.enforce_workspace_link_scope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  argument_index integer := 0;
  current_row jsonb;
  current_org_id uuid;
  current_user_id uuid;
  parent_id uuid;
  parent_org_id uuid;
  parent_user_id uuid;
  parent_rows bigint;
BEGIN -- retained by migrate.ts stripTxControl
  EXECUTE format(
    'SELECT to_jsonb(current_record) FROM %I.%I current_record WHERE id = $1',
    TG_TABLE_SCHEMA, TG_TABLE_NAME
  ) INTO current_row USING NEW.id;
  IF current_row IS NULL THEN
    RETURN NULL;
  END IF;
  current_org_id := NULLIF(current_row ->> 'org_id', '')::uuid;
  current_user_id := (current_row ->> 'user_id')::uuid;

  WHILE argument_index < TG_NARGS LOOP
    parent_id := NULLIF(current_row ->> TG_ARGV[argument_index], '')::uuid;
    IF parent_id IS NOT NULL THEN
      EXECUTE format(
        'SELECT org_id, user_id FROM %I.%I WHERE id = $1',
        TG_TABLE_SCHEMA, TG_ARGV[argument_index + 1]
      )
        INTO parent_org_id, parent_user_id
        USING parent_id;
      GET DIAGNOSTICS parent_rows = ROW_COUNT;
      IF parent_rows = 1 AND NOT public.workspace_scope_is_same(
        current_org_id, current_user_id, parent_org_id, parent_user_id
      ) THEN
        RAISE EXCEPTION '% org_id does not match %.org_id through %',
          TG_TABLE_NAME,
          TG_ARGV[argument_index + 1],
          TG_ARGV[argument_index]
          USING ERRCODE = '23514';
      END IF;
    END IF;
    argument_index := argument_index + 2;
  END LOOP;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS videos_workspace_scope_check ON videos;
CREATE CONSTRAINT TRIGGER videos_workspace_scope_check
  AFTER INSERT OR UPDATE ON videos
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.enforce_workspace_link_scope('listing_id', 'listings');

DROP TRIGGER IF EXISTS conversations_workspace_scope_check ON conversations;
CREATE CONSTRAINT TRIGGER conversations_workspace_scope_check
  AFTER INSERT OR UPDATE ON conversations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.enforce_workspace_link_scope('listing_id', 'listings');

DROP TRIGGER IF EXISTS leads_workspace_scope_check ON leads;
CREATE CONSTRAINT TRIGGER leads_workspace_scope_check
  AFTER INSERT OR UPDATE ON leads
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.enforce_workspace_link_scope(
    'conversation_id', 'conversations', 'listing_id', 'listings'
  );

DROP TRIGGER IF EXISTS viewings_workspace_scope_check ON viewings;
CREATE CONSTRAINT TRIGGER viewings_workspace_scope_check
  AFTER INSERT OR UPDATE ON viewings
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.enforce_workspace_link_scope(
    'listing_id', 'listings', 'conversation_id', 'conversations'
  );

DROP TRIGGER IF EXISTS marketing_posts_workspace_scope_check ON marketing_posts;
CREATE CONSTRAINT TRIGGER marketing_posts_workspace_scope_check
  AFTER INSERT OR UPDATE ON marketing_posts
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.enforce_workspace_link_scope('listing_id', 'listings');

DROP TRIGGER IF EXISTS marketing_events_workspace_scope_check ON marketing_events;
CREATE CONSTRAINT TRIGGER marketing_events_workspace_scope_check
  AFTER INSERT OR UPDATE ON marketing_events
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.enforce_workspace_link_scope(
    'post_id', 'marketing_posts', 'listing_id', 'listings'
  );

CREATE OR REPLACE FUNCTION public.enforce_workspace_two_parent_scope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  current_row jsonb;
  left_id uuid;
  right_id uuid;
  left_org_id uuid;
  left_user_id uuid;
  right_org_id uuid;
  right_user_id uuid;
  left_rows bigint;
  right_rows bigint;
BEGIN -- retained by migrate.ts stripTxControl
  EXECUTE format(
    'SELECT to_jsonb(current_record) FROM %I.%I current_record WHERE id = $1',
    TG_TABLE_SCHEMA, TG_TABLE_NAME
  ) INTO current_row USING NEW.id;
  IF current_row IS NULL THEN
    RETURN NULL;
  END IF;

  left_id := NULLIF(current_row ->> TG_ARGV[0], '')::uuid;
  right_id := NULLIF(current_row ->> TG_ARGV[2], '')::uuid;
  EXECUTE format(
    'SELECT org_id, user_id FROM %I.%I WHERE id = $1',
    TG_TABLE_SCHEMA, TG_ARGV[1]
  )
    INTO left_org_id, left_user_id USING left_id;
  GET DIAGNOSTICS left_rows = ROW_COUNT;
  EXECUTE format(
    'SELECT org_id, user_id FROM %I.%I WHERE id = $1',
    TG_TABLE_SCHEMA, TG_ARGV[3]
  )
    INTO right_org_id, right_user_id USING right_id;
  GET DIAGNOSTICS right_rows = ROW_COUNT;

  IF left_rows = 1 AND right_rows = 1 AND NOT public.workspace_scope_is_same(
    left_org_id, left_user_id, right_org_id, right_user_id
  ) THEN
    RAISE EXCEPTION '% parents % and % have different workspace scopes',
      TG_TABLE_NAME, TG_ARGV[1], TG_ARGV[3]
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS match_scores_workspace_scope_check ON match_scores;
CREATE CONSTRAINT TRIGGER match_scores_workspace_scope_check
  AFTER INSERT OR UPDATE ON match_scores
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.enforce_workspace_two_parent_scope(
    'lead_id', 'leads', 'listing_id', 'listings'
  );

CREATE OR REPLACE FUNCTION public.enforce_workspace_parent_scope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  argument_index integer := 0;
  current_row jsonb;
  current_id uuid;
  current_org_id uuid;
  current_user_id uuid;
  mismatch boolean;
BEGIN -- retained by migrate.ts stripTxControl
  EXECUTE format(
    'SELECT to_jsonb(current_record) FROM %I.%I current_record WHERE id = $1',
    TG_TABLE_SCHEMA, TG_TABLE_NAME
  ) INTO current_row USING NEW.id;
  IF current_row IS NULL THEN
    RETURN NULL;
  END IF;
  current_id := (current_row ->> 'id')::uuid;
  current_org_id := NULLIF(current_row ->> 'org_id', '')::uuid;
  current_user_id := (current_row ->> 'user_id')::uuid;

  WHILE argument_index < TG_NARGS LOOP
    EXECUTE format(
      'SELECT EXISTS (
         SELECT 1 FROM %I.%I
         WHERE %I = $1
           AND NOT %I.workspace_scope_is_same(org_id, user_id, $2, $3)
       )',
      TG_TABLE_SCHEMA, TG_ARGV[argument_index],
      TG_ARGV[argument_index + 1], TG_TABLE_SCHEMA
    ) INTO mismatch USING current_id, current_org_id, current_user_id;
    IF mismatch THEN
      RAISE EXCEPTION 'changing %.org_id would leave cross-scope links in %',
        TG_TABLE_NAME,
        TG_ARGV[argument_index]
        USING ERRCODE = '23514';
    END IF;
    argument_index := argument_index + 2;
  END LOOP;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.enforce_workspace_two_parent_children_scope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  current_row jsonb;
  current_id uuid;
  current_org_id uuid;
  current_user_id uuid;
  mismatch boolean;
BEGIN -- retained by migrate.ts stripTxControl
  EXECUTE format(
    'SELECT to_jsonb(current_record) FROM %I.%I current_record WHERE id = $1',
    TG_TABLE_SCHEMA, TG_TABLE_NAME
  ) INTO current_row USING NEW.id;
  IF current_row IS NULL THEN
    RETURN NULL;
  END IF;
  current_id := (current_row ->> 'id')::uuid;
  current_org_id := NULLIF(current_row ->> 'org_id', '')::uuid;
  current_user_id := (current_row ->> 'user_id')::uuid;

  EXECUTE format(
    'SELECT EXISTS (
       SELECT 1 FROM %I.%I child
       JOIN %I.%I other_parent ON other_parent.id = child.%I
       WHERE child.%I = $1
         AND NOT %I.workspace_scope_is_same(
           other_parent.org_id, other_parent.user_id, $2, $3
         )
     )',
    TG_TABLE_SCHEMA, TG_ARGV[0],
    TG_TABLE_SCHEMA, TG_ARGV[3], TG_ARGV[2], TG_ARGV[1],
    TG_TABLE_SCHEMA
  ) INTO mismatch USING current_id, current_org_id, current_user_id;
  IF mismatch THEN
    RAISE EXCEPTION 'changing %.org_id would leave cross-scope links in %',
      TG_TABLE_NAME, TG_ARGV[0]
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS listings_workspace_children_scope_check ON listings;
CREATE CONSTRAINT TRIGGER listings_workspace_children_scope_check
  AFTER UPDATE ON listings
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (
    OLD.org_id IS DISTINCT FROM NEW.org_id
    OR (OLD.org_id IS NULL AND NEW.org_id IS NULL
      AND OLD.user_id IS DISTINCT FROM NEW.user_id)
  )
  EXECUTE FUNCTION public.enforce_workspace_parent_scope(
    'videos', 'listing_id',
    'conversations', 'listing_id',
    'leads', 'listing_id',
    'viewings', 'listing_id',
    'marketing_posts', 'listing_id',
    'marketing_events', 'listing_id'
  );

DROP TRIGGER IF EXISTS listings_match_scores_scope_check ON listings;
CREATE CONSTRAINT TRIGGER listings_match_scores_scope_check
  AFTER UPDATE ON listings
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (
    OLD.org_id IS DISTINCT FROM NEW.org_id
    OR (OLD.org_id IS NULL AND NEW.org_id IS NULL
      AND OLD.user_id IS DISTINCT FROM NEW.user_id)
  )
  EXECUTE FUNCTION public.enforce_workspace_two_parent_children_scope(
    'match_scores', 'listing_id', 'lead_id', 'leads'
  );

DROP TRIGGER IF EXISTS conversations_workspace_children_scope_check ON conversations;
CREATE CONSTRAINT TRIGGER conversations_workspace_children_scope_check
  AFTER UPDATE ON conversations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (
    OLD.org_id IS DISTINCT FROM NEW.org_id
    OR (OLD.org_id IS NULL AND NEW.org_id IS NULL
      AND OLD.user_id IS DISTINCT FROM NEW.user_id)
  )
  EXECUTE FUNCTION public.enforce_workspace_parent_scope(
    'leads', 'conversation_id', 'viewings', 'conversation_id'
  );

DROP TRIGGER IF EXISTS leads_match_scores_scope_check ON leads;
CREATE CONSTRAINT TRIGGER leads_match_scores_scope_check
  AFTER UPDATE ON leads
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (
    OLD.org_id IS DISTINCT FROM NEW.org_id
    OR (OLD.org_id IS NULL AND NEW.org_id IS NULL
      AND OLD.user_id IS DISTINCT FROM NEW.user_id)
  )
  EXECUTE FUNCTION public.enforce_workspace_two_parent_children_scope(
    'match_scores', 'lead_id', 'listing_id', 'listings'
  );

DROP TRIGGER IF EXISTS marketing_posts_workspace_children_scope_check ON marketing_posts;
CREATE CONSTRAINT TRIGGER marketing_posts_workspace_children_scope_check
  AFTER UPDATE ON marketing_posts
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (
    OLD.org_id IS DISTINCT FROM NEW.org_id
    OR (OLD.org_id IS NULL AND NEW.org_id IS NULL
      AND OLD.user_id IS DISTINCT FROM NEW.user_id)
  )
  EXECUTE FUNCTION public.enforce_workspace_parent_scope('marketing_events', 'post_id');

-- ──────────────────────────────────────────────────────────────────────────────
-- 4. Active-team-assignee fence functions & triggers (SEC-02)
-- ──────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.enforce_active_team_assignee()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN -- retained by migrate.ts stripTxControl
  IF NEW.org_id IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM 1 FROM public.users WHERE id = NEW.user_id FOR UPDATE;
  PERFORM 1
  FROM public.org_members
  WHERE org_id = NEW.org_id
    AND user_id = NEW.user_id
    AND status = 'active'
    AND role IN ('manager', 'agent')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'active_team_assignee_required',
      MESSAGE = 'Team work must be assigned to an active manager or agent';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_no_assigned_team_work_on_member_removal()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN -- retained by migrate.ts stripTxControl
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IS DISTINCT FROM 'active'
       OR OLD.role NOT IN ('manager', 'agent')
    THEN
      RETURN OLD;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = OLD.user_id)
       OR NOT EXISTS (SELECT 1 FROM public.organizations WHERE id = OLD.org_id)
    THEN
      RETURN OLD;
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.status IS DISTINCT FROM 'active'
       OR (
         NEW.status = 'active'
         AND NEW.role IN ('manager', 'agent')
         AND NEW.org_id IS NOT DISTINCT FROM OLD.org_id
         AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id
       )
    THEN
      RETURN NEW;
    END IF;
  END IF;

  IF (
       EXISTS (SELECT 1 FROM public.listings WHERE org_id = OLD.org_id AND user_id = OLD.user_id)
       OR EXISTS (SELECT 1 FROM public.conversations WHERE org_id = OLD.org_id AND user_id = OLD.user_id)
       OR EXISTS (SELECT 1 FROM public.leads WHERE org_id = OLD.org_id AND user_id = OLD.user_id)
       OR EXISTS (SELECT 1 FROM public.videos WHERE org_id = OLD.org_id AND user_id = OLD.user_id)
       OR EXISTS (SELECT 1 FROM public.listing_imports WHERE org_id = OLD.org_id AND user_id = OLD.user_id)
       OR EXISTS (SELECT 1 FROM public.viewings WHERE org_id = OLD.org_id AND user_id = OLD.user_id)
       OR EXISTS (SELECT 1 FROM public.marketing_posts WHERE org_id = OLD.org_id AND user_id = OLD.user_id)
       OR EXISTS (SELECT 1 FROM public.marketing_events WHERE org_id = OLD.org_id AND user_id = OLD.user_id)
       OR EXISTS (SELECT 1 FROM public.marketing_brand_memory WHERE org_id = OLD.org_id AND user_id = OLD.user_id)
       OR EXISTS (SELECT 1 FROM public.marketing_generation_locks WHERE org_id = OLD.org_id AND user_id = OLD.user_id)
     )
  THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'team_membership_has_assigned_work',
      MESSAGE = 'active Team membership cannot be removed while assigned Team work remains';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS org_members_no_assigned_team_work ON public.org_members;
CREATE TRIGGER org_members_no_assigned_team_work
BEFORE DELETE OR UPDATE OF status, role, org_id, user_id ON public.org_members
FOR EACH ROW EXECUTE FUNCTION public.enforce_no_assigned_team_work_on_member_removal();

DROP TRIGGER IF EXISTS listings_active_team_assignee ON public.listings;
CREATE TRIGGER listings_active_team_assignee
BEFORE INSERT OR UPDATE OF user_id, org_id ON public.listings
FOR EACH ROW EXECUTE FUNCTION public.enforce_active_team_assignee();

DROP TRIGGER IF EXISTS conversations_active_team_assignee ON public.conversations;
CREATE TRIGGER conversations_active_team_assignee
BEFORE INSERT OR UPDATE OF user_id, org_id ON public.conversations
FOR EACH ROW EXECUTE FUNCTION public.enforce_active_team_assignee();

DROP TRIGGER IF EXISTS leads_active_team_assignee ON public.leads;
CREATE TRIGGER leads_active_team_assignee
BEFORE INSERT OR UPDATE OF user_id, org_id ON public.leads
FOR EACH ROW EXECUTE FUNCTION public.enforce_active_team_assignee();

DROP TRIGGER IF EXISTS videos_active_team_assignee ON public.videos;
CREATE TRIGGER videos_active_team_assignee
BEFORE INSERT OR UPDATE OF user_id, org_id ON public.videos
FOR EACH ROW EXECUTE FUNCTION public.enforce_active_team_assignee();

DROP TRIGGER IF EXISTS listing_imports_active_team_assignee ON public.listing_imports;
CREATE TRIGGER listing_imports_active_team_assignee
BEFORE INSERT OR UPDATE OF user_id, org_id ON public.listing_imports
FOR EACH ROW EXECUTE FUNCTION public.enforce_active_team_assignee();

DROP TRIGGER IF EXISTS viewings_active_team_assignee ON public.viewings;
CREATE TRIGGER viewings_active_team_assignee
BEFORE INSERT OR UPDATE OF user_id, org_id ON public.viewings
FOR EACH ROW EXECUTE FUNCTION public.enforce_active_team_assignee();

DROP TRIGGER IF EXISTS marketing_posts_active_team_assignee ON public.marketing_posts;
CREATE TRIGGER marketing_posts_active_team_assignee
BEFORE INSERT OR UPDATE OF user_id, org_id ON public.marketing_posts
FOR EACH ROW EXECUTE FUNCTION public.enforce_active_team_assignee();

DROP TRIGGER IF EXISTS marketing_events_active_team_assignee ON public.marketing_events;
CREATE TRIGGER marketing_events_active_team_assignee
BEFORE INSERT OR UPDATE OF user_id, org_id ON public.marketing_events
FOR EACH ROW EXECUTE FUNCTION public.enforce_active_team_assignee();

DROP TRIGGER IF EXISTS marketing_brand_memory_active_team_assignee ON public.marketing_brand_memory;
CREATE TRIGGER marketing_brand_memory_active_team_assignee
BEFORE INSERT OR UPDATE OF user_id, org_id ON public.marketing_brand_memory
FOR EACH ROW EXECUTE FUNCTION public.enforce_active_team_assignee();

DROP TRIGGER IF EXISTS marketing_generation_locks_active_team_assignee ON public.marketing_generation_locks;
CREATE TRIGGER marketing_generation_locks_active_team_assignee
BEFORE INSERT OR UPDATE OF user_id, org_id ON public.marketing_generation_locks
FOR EACH ROW EXECUTE FUNCTION public.enforce_active_team_assignee();

-- ──────────────────────────────────────────────────────────────────────────────
-- 5. Workspace mutation fence functions & triggers (AUTH-01)
-- ──────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.seed_workspace_mutation_fence()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN -- retained by migrate.ts stripTxControl
  INSERT INTO public.workspace_mutation_fences (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS users_seed_workspace_mutation_fence ON public.users;
CREATE TRIGGER users_seed_workspace_mutation_fence
AFTER INSERT ON public.users
FOR EACH ROW EXECUTE FUNCTION public.seed_workspace_mutation_fence();

CREATE OR REPLACE FUNCTION public.prevent_user_delete_with_open_workspace_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN -- retained by migrate.ts stripTxControl
  IF NOT pg_try_advisory_xact_lock(72101, hashtext(OLD.id::text)) THEN
    RAISE EXCEPTION USING
      ERRCODE = '55P03',
      MESSAGE = 'workspace authority transition is busy';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.workspace_mutation_fences
    WHERE user_id = OLD.id AND phase IS NOT NULL
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '55006',
      MESSAGE = 'user has an open workspace mutation',
      HINT = 'Resolve or compensate the provider mutation before deleting the account.';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS users_block_open_workspace_mutation_delete ON public.users;
CREATE TRIGGER users_block_open_workspace_mutation_delete
BEFORE DELETE ON public.users
FOR EACH ROW EXECUTE FUNCTION public.prevent_user_delete_with_open_workspace_mutation();

-- ──────────────────────────────────────────────────────────────────────────────
-- 6. Organization & user display-name validation function & CHECKs (VALID-01)
-- ──────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.org_display_name_chars_valid(value text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
STRICT
PARALLEL SAFE
AS $org_display_name_chars_valid$
DECLARE
  chars text[] := regexp_split_to_array(value, '');
  char_count integer := cardinality(chars);
  i integer;
  j integer;
  k integer;
  cp integer;
  neighbour_cp integer;
  has_visible_base boolean := false;
  mark_ranges CONSTANT int4multirange := '{[768,880),[1155,1162),[1425,1470),[1471,1472),[1473,1475),[1476,1478),[1479,1480),[1552,1563),[1611,1632),[1648,1649),[1750,1757),[1759,1765),[1767,1769),[1770,1774),[1809,1810),[1840,1867),[1958,1969),[2027,2036),[2045,2046),[2070,2074),[2075,2084),[2085,2088),[2089,2094),[2137,2140),[2200,2208),[2250,2274),[2275,2308),[2362,2365),[2366,2384),[2385,2392),[2402,2404),[2433,2436),[2492,2493),[2494,2501),[2503,2505),[2507,2510),[2519,2520),[2530,2532),[2558,2559),[2561,2564),[2620,2621),[2622,2627),[2631,2633),[2635,2638),[2641,2642),[2672,2674),[2677,2678),[2689,2692),[2748,2749),[2750,2758),[2759,2762),[2763,2766),[2786,2788),[2810,2816),[2817,2820),[2876,2877),[2878,2885),[2887,2889),[2891,2894),[2901,2904),[2914,2916),[2946,2947),[3006,3011),[3014,3017),[3018,3022),[3031,3032),[3072,3077),[3132,3133),[3134,3141),[3142,3145),[3146,3150),[3157,3159),[3170,3172),[3201,3204),[3260,3261),[3262,3269),[3270,3273),[3274,3278),[3285,3287),[3298,3300),[3315,3316),[3328,3332),[3387,3389),[3390,3397),[3398,3401),[3402,3406),[3415,3416),[3426,3428),[3457,3460),[3530,3531),[3535,3541),[3542,3543),[3544,3552),[3570,3572),[3633,3634),[3636,3643),[3655,3663),[3761,3762),[3764,3773),[3784,3791),[3864,3866),[3893,3894),[3895,3896),[3897,3898),[3902,3904),[3953,3973),[3974,3976),[3981,3992),[3993,4029),[4038,4039),[4139,4159),[4182,4186),[4190,4193),[4194,4197),[4199,4206),[4209,4213),[4226,4238),[4239,4240),[4250,4254),[4957,4960),[5906,5910),[5938,5941),[5970,5972),[6002,6004),[6068,6100),[6109,6110),[6155,6158),[6159,6160),[6277,6279),[6313,6314),[6432,6444),[6448,6460),[6679,6684),[6741,6751),[6752,6781),[6783,6784),[6832,6863),[6912,6917),[6964,6981),[7019,7028),[7040,7043),[7073,7086),[7142,7156),[7204,7224),[7376,7379),[7380,7401),[7405,7406),[7412,7413),[7415,7418),[7616,7680),[8400,8433),[11503,11506),[11647,11648),[11744,11776),[12330,12336),[12441,12443),[42607,42611),[42612,42622),[42654,42656),[42736,42738),[43010,43011),[43014,43015),[43019,43020),[43043,43048),[43052,43053),[43136,43138),[43188,43206),[43232,43250),[43263,43264),[43302,43310),[43335,43348),[43392,43396),[43443,43457),[43493,43494),[43561,43575),[43587,43588),[43596,43598),[43643,43646),[43696,43697),[43698,43701),[43703,43705),[43710,43712),[43713,43714),[43755,43760),[43765,43767),[44003,44011),[44012,44014),[64286,64287),[65024,65040),[65056,65072),[66045,66046),[66272,66273),[66422,66427),[68097,68100),[68101,68103),[68108,68112),[68152,68155),[68159,68160),[68325,68327),[68900,68904),[69291,69293),[69373,69376),[69446,69457),[69506,69510),[69632,69635),[69688,69703),[69744,69745),[69747,69749),[69759,69763),[69808,69819),[69826,69827),[69888,69891),[69927,69941),[69957,69959),[70003,70004),[70016,70019),[70067,70081),[70089,70093),[70094,70096),[70188,70200),[70206,70207),[70209,70210),[70367,70379),[70400,70404),[70459,70461),[70462,70469),[70471,70473),[70475,70478),[70487,70488),[70498,70500),[70502,70509),[70512,70517),[70709,70727),[70750,70751),[70832,70852),[71087,71094),[71096,71105),[71132,71134),[71216,71233),[71339,71352),[71453,71468),[71724,71739),[71984,71990),[71991,71993),[71995,71999),[72000,72001),[72002,72004),[72145,72152),[72154,72161),[72164,72165),[72193,72203),[72243,72250),[72251,72255),[72263,72264),[72273,72284),[72330,72346),[72751,72759),[72760,72768),[72850,72872),[72873,72887),[73009,73015),[73018,73019),[73020,73022),[73023,73030),[73031,73032),[73098,73103),[73104,73106),[73107,73112),[73459,73463),[73472,73474),[73475,73476),[73524,73531),[73534,73539),[78912,78913),[78919,78934),[92912,92917),[92976,92983),[94031,94032),[94033,94088),[94095,94099),[94180,94181),[94192,94194),[113821,113823),[118528,118574),[118576,118599),[119141,119146),[119149,119155),[119163,119171),[119173,119180),[119210,119214),[119362,119365),[121344,121399),[121403,121453),[121461,121462),[121476,121477),[121499,121504),[121505,121520),[122880,122887),[122888,122905),[122907,122914),[122915,122917),[122918,122923),[123023,123024),[123184,123191),[123566,123567),[123628,123632),[124140,124144),[125136,125143),[125252,125259),[917760,918000)}'::int4multirange;
  extended_pictographic_ranges CONSTANT int4multirange := '{[169,170),[174,175),[8252,8253),[8265,8266),[8482,8483),[8505,8506),[8596,8602),[8617,8619),[8986,8988),[9000,9001),[9096,9097),[9167,9168),[9193,9204),[9208,9211),[9410,9411),[9642,9644),[9654,9655),[9664,9665),[9723,9727),[9728,9734),[9735,9747),[9748,9862),[9872,9990),[9992,10003),[10004,10005),[10006,10007),[10013,10014),[10017,10018),[10024,10025),[10035,10037),[10052,10053),[10055,10056),[10060,10061),[10062,10063),[10067,10070),[10071,10072),[10083,10088),[10133,10136),[10145,10146),[10160,10161),[10175,10176),[10548,10550),[11013,11016),[11035,11037),[11088,11089),[11093,11094),[12336,12337),[12349,12350),[12951,12952),[12953,12954),[126976,127232),[127245,127248),[127279,127280),[127340,127346),[127358,127360),[127374,127375),[127377,127387),[127405,127462),[127489,127504),[127514,127515),[127535,127536),[127538,127547),[127548,127552),[127561,127995),[128000,128318),[128326,128592),[128640,128768),[128884,128896),[128981,129024),[129036,129040),[129096,129104),[129114,129120),[129160,129168),[129198,129280),[129292,129339),[129340,129350),[129351,129792),[130048,131070)}'::int4multirange;
  arabic_letter_ranges CONSTANT int4multirange := '{[1568,1611),[1646,1648),[1649,1748),[1749,1750),[1765,1767),[1774,1776),[1786,1789),[1791,1792),[1872,1920),[2160,2184),[2185,2191),[2208,2250),[64336,64434),[64467,64830),[64848,64912),[64914,64968),[65008,65020),[65136,65141),[65142,65277),[126464,126468),[126469,126496),[126497,126499),[126500,126501),[126503,126504),[126505,126515),[126516,126520),[126521,126522),[126523,126524),[126530,126531),[126535,126536),[126537,126538),[126539,126540),[126541,126544),[126545,126547),[126548,126549),[126551,126552),[126553,126554),[126555,126556),[126557,126558),[126559,126560),[126561,126563),[126564,126565),[126567,126571),[126572,126579),[126580,126584),[126585,126589),[126590,126591),[126592,126602),[126603,126620),[126625,126628),[126629,126634),[126635,126652)}'::int4multirange;
  arabic_mark_ranges CONSTANT int4multirange := '{[1552,1563),[1611,1632),[1648,1649),[1750,1757),[1759,1765),[1767,1769),[1770,1774),[2200,2208),[2250,2274),[2275,2304),[66272,66273),[69373,69376)}'::int4multirange;
  whitespace_ranges CONSTANT int4multirange := '{[9,14),[32,33),[133,134),[160,161),[5760,5761),[8192,8203),[8232,8234),[8239,8240),[8287,8288),[12288,12289)}'::int4multirange;
  format_ranges CONSTANT int4multirange := '{[173,174),[1536,1542),[1564,1565),[1757,1758),[1807,1808),[2192,2194),[2274,2275),[6158,6159),[8203,8208),[8234,8239),[8288,8293),[8294,8304),[65279,65280),[65529,65532),[69821,69822),[69837,69838),[78896,78912),[113824,113828),[119155,119163),[917505,917506),[917536,917632)}'::int4multirange;
  variation_selector_ranges CONSTANT int4multirange := '{[65024,65040),[917760,918000)}'::int4multirange;
  emoji_modifier_ranges CONSTANT int4multirange := '{[127995,128000)}'::int4multirange;
BEGIN
  IF char_count IS NULL OR char_count = 0 THEN
    RETURN false;
  END IF;

  -- PostgreSQL btrim(text) only trims ASCII space by default. Mirror the
  -- application boundary contract for every Unicode White_Space code point.
  IF ascii(chars[1]) <@ whitespace_ranges
    OR ascii(chars[char_count]) <@ whitespace_ranges
  THEN
    RETURN false;
  END IF;

  FOR i IN 1..char_count LOOP
    cp := ascii(chars[i]);
    IF cp <= 31 OR cp BETWEEN 127 AND 159 THEN
      RETURN false;
    END IF;

    IF cp <@ variation_selector_ranges THEN
      IF i = 1 THEN RETURN false; END IF;
      neighbour_cp := ascii(chars[i - 1]);
      IF neighbour_cp <@ mark_ranges
        OR neighbour_cp <@ whitespace_ranges
        OR neighbour_cp <@ format_ranges
        OR neighbour_cp <@ emoji_modifier_ranges
        OR neighbour_cp <= 31
        OR neighbour_cp BETWEEN 127 AND 159
      THEN
        RETURN false;
      END IF;
      CONTINUE;
    END IF;

    IF cp = 8205 THEN -- ZWJ: Extended_Pictographic Extend* ZWJ Extended_Pictographic
      j := i - 1;
      WHILE j >= 1 LOOP
        neighbour_cp := ascii(chars[j]);
        EXIT WHEN NOT (
          neighbour_cp <@ variation_selector_ranges
          OR neighbour_cp <@ emoji_modifier_ranges
        );
        j := j - 1;
      END LOOP;
      IF j < 1 OR i = char_count
        OR NOT (ascii(chars[j]) <@ extended_pictographic_ranges)
        OR NOT (ascii(chars[i + 1]) <@ extended_pictographic_ranges)
      THEN
        RETURN false;
      END IF;
      CONTINUE;
    END IF;

    IF cp = 8204 THEN -- ZWNJ: conservative Arabic-script ContextJ
      j := i - 1;
      WHILE j >= 1 AND ascii(chars[j]) <@ arabic_mark_ranges LOOP
        j := j - 1;
      END LOOP;
      k := i + 1;
      WHILE k <= char_count AND ascii(chars[k]) <@ arabic_mark_ranges LOOP
        k := k + 1;
      END LOOP;
      IF j < 1 OR k > char_count
        OR NOT (ascii(chars[j]) <@ arabic_letter_ranges)
        OR NOT (ascii(chars[k]) <@ arabic_letter_ranges)
      THEN
        RETURN false;
      END IF;
      CONTINUE;
    END IF;

    IF cp <@ format_ranges THEN
      RETURN false;
    END IF;
    IF NOT (cp <@ mark_ranges)
      AND NOT (cp <@ whitespace_ranges)
      AND NOT (cp <@ emoji_modifier_ranges)
    THEN
      has_visible_base := true;
    END IF;
  END LOOP;

  RETURN has_visible_base;
END;
$org_display_name_chars_valid$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'organizations_name_display_check'
      AND conrelid = 'public.organizations'::regclass
  ) THEN
    ALTER TABLE public.organizations
      ADD CONSTRAINT organizations_name_display_check CHECK (
        char_length(name) BETWEEN 2 AND 80
        AND public.org_display_name_chars_valid(name)
      );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'organizations_brand_name_display_check'
      AND conrelid = 'public.organizations'::regclass
  ) THEN
    ALTER TABLE public.organizations
      ADD CONSTRAINT organizations_brand_name_display_check CHECK (
        brand_name IS NULL OR (
          char_length(brand_name) BETWEEN 2 AND 80
          AND public.org_display_name_chars_valid(brand_name)
        )
      );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'users_brand_name_display_check'
      AND conrelid = 'public.users'::regclass
  ) THEN
    ALTER TABLE public.users
      ADD CONSTRAINT users_brand_name_display_check CHECK (
        brand_name IS NULL OR (
          char_length(brand_name) BETWEEN 2 AND 80
          AND public.org_display_name_chars_valid(brand_name)
        )
      );
  END IF;
END $$;

-- ──────────────────────────────────────────────────────────────────────────────
-- 7. Video legacy_attempt_token immutability & marketing legacy reconciliation
-- ──────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.prevent_video_legacy_attempt_token_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN -- retained by migrate.ts stripTxControl
  IF NEW.legacy_attempt_token IS DISTINCT FROM OLD.legacy_attempt_token THEN
    RAISE EXCEPTION 'videos.legacy_attempt_token is immutable'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS videos_legacy_attempt_token_immutable ON public.videos;
CREATE TRIGGER videos_legacy_attempt_token_immutable
  BEFORE UPDATE OF legacy_attempt_token ON public.videos
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_video_legacy_attempt_token_change();

CREATE OR REPLACE FUNCTION public.enforce_marketing_legacy_reconciliation_source()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  source_lock_id uuid;
  source_generation_reference text;
BEGIN -- retained by migrate.ts stripTxControl
  IF NEW.ambiguous_operation IS DISTINCT FROM 'legacy_campaign' THEN
    RETURN NEW;
  END IF;

  BEGIN
    source_lock_id := NULLIF(
      current_setting('reeltor.legacy_marketing_generation_lock_id', true),
      ''
    )::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    source_lock_id := NULL;
  END;
  source_generation_reference := NULLIF(
    current_setting('reeltor.legacy_marketing_generation_reference', true),
    ''
  );

  IF source_lock_id IS NULL
    OR source_generation_reference IS DISTINCT FROM NEW.generation_reference
    OR NOT EXISTS (
      SELECT 1
      FROM public.marketing_generation_locks AS source_lock
      WHERE source_lock.id = source_lock_id
        AND source_lock.user_id = NEW.user_id_snapshot
        AND source_lock.org_id IS NOT DISTINCT FROM NEW.org_id_snapshot
        AND source_lock.provider_stage = 'campaign_provider'
        AND source_lock.provider_operation = 'legacy_campaign'
        AND NEW.generation_reference = encode(
          sha256(convert_to(source_lock.id::text, 'UTF8')),
          'hex'
        )
    )
  THEN
    RAISE EXCEPTION
      'legacy campaign reconciliation requires its exact preserved generation lock'
      USING ERRCODE = '23514',
            CONSTRAINT = 'marketing_generation_reconciliations_legacy_source_check';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS marketing_generation_reconciliations_legacy_source
  ON public.marketing_generation_reconciliations;
CREATE TRIGGER marketing_generation_reconciliations_legacy_source
BEFORE INSERT OR UPDATE OF ambiguous_operation, generation_reference,
  user_id_snapshot, org_id_snapshot
ON public.marketing_generation_reconciliations
FOR EACH ROW
EXECUTE FUNCTION public.enforce_marketing_legacy_reconciliation_source();
