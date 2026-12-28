"use server";

import { amenityLabels } from '@reeltor/i18n';
import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import {
  actorRecordPredicate,
  agentProfile,
  acquireMarketingGenerationLock,
  advanceMarketingGenerationProviderStage,
  db,
  finalizeMarketingGeneration,
  getMarketingBrandMemory,
  getMarketingPostPackageForAgent,
  getSettings,
  listingPhotos,
  listings,
  lockWorkspaceTransition,
  markMarketingGenerationOutcomeUnknown,
  markMarketingGenerationCampaignOperation,
  markMarketingGenerationProviderStarted,
  MarketingGenerationRequestAlreadySucceededError,
  MarketingGenerationSettlementRequiredError,
  marketingMemoryPromptContext,
  marketingPostAssets,
  marketingPosts,
  recordMarketingEvent,
  resolveBrandName,
  resolveWorkspaceScope,
  settleMarketingGenerationKnownFailure,
  users,
  workspaceOrgId,
  WorkspaceMutationInProgressError,
  WorkspaceMutationLeaseLostError,
  WorkspaceMutationViewerError,
  type MarketingGenerationIntent,
  type MarketingGenerationProviderOperation,
  type MarketingGenerationProviderStage,
  type MarketingGenerationSettlementCallback,
  type MarketingPostPackage,
  resolveBrandLogoKey,
  type WorkspaceScope,
} from "@reeltor/db";
import { publicListingTitle } from "@reeltor/listings/public-title";
import { publicFacts } from "@/lib/public-facts";
import { getMarketProfile } from "@reeltor/listings/markets";
import type { AreaUnit } from "@reeltor/media/overlay-stats";
import { OpenAiCompatibleClient, type LlmJsonMode } from "@reeltor/conversation";
import {
  renderMarketingPoster,
  type BrandPalette,
  type MarketingPosterInput,
} from "@reeltor/media/marketing-poster";
import { touchupImage } from "@reeltor/media/touchup";
import {
  deleteObjects,
  getObjectBuffer,
  putObject,
} from "@reeltor/storage-notify/r2";
import { env } from "@/env";
import { resolveActorOrFail } from "@/lib/action-auth";
import { assertNotViewer, ViewerReadOnlyError } from "@/lib/org-context";
import { buildCarouselSlidePlan } from "@/lib/marketing/carousel";
import { normalizeStorageError } from "@/lib/storage-error";
import {
  normalizePostLanguage,
  posterLangForDialect,
  resolvePostLanguage,
  type PostLang,
} from "@/lib/marketing/language";
import { formatOpenHouseWhen } from "@/lib/marketing/open-house";
import { formatPostPrice } from "@/lib/marketing/price";
import { generateCaption, type CaptionInput } from "@/lib/marketing/caption";
import { generateCampaignCreativeBrief } from "@/lib/marketing/creative-brief";
import { generateCampaignCopy } from "@/lib/marketing/campaign-copy";
import {
  campaignFromGenerationMeta,
  type MarketingCampaignMeta,
  type MarketingCampaignVariant,
} from "@/lib/marketing/campaign";
import {
  applyMarketingImageTreatment,
  MarketingImageTreatmentProviderOutcomeUnknown,
  type MarketingImageTreatmentMode,
  type MarketingImageTreatmentPreset,
} from "@/lib/marketing/image-treatment";
import { selectMarketingHeroPhoto } from "@/lib/marketing/photo-selection";
import type { MarketingOpportunityType } from "@/lib/marketing/opportunities";
import { classifyProviderFailure } from "@/lib/provider-mutation";
import {
  ASPECT_DIMENSIONS,
  DEFAULT_POST_ASPECTS,
  isListingTemplate,
  normalizeAspects,
  normalizeTemplate,
  type MarketingAspect,
  type MarketingTemplate,
} from "@/lib/marketing/model";

export type GenerateError =
  | "subscription_required"
  | "viewer_read_only"
  // Stale session: a still-valid JWT whose user row is gone (deleted or purged
  // account). ensureUser() throws for it, which used to escape every marketing
  // action as an unhandled error instead of a typed result.
  | "unauthorized"
  | "team_access_revoked"
  | "team_subscription_required"
  | "insufficient_credits"
  | "listing_not_found"
  | "photo_not_found"
  | "no_photo"
  | "no_public_photo"
  | "missing_required_field"
  | "invalid_template"
  | "invalid_aspect"
  | "generation_in_progress"
  | "generation_result_unavailable"
  | "insufficient_touchup_credits"
  | "touchup_cap_reached"
  | "render_failed"
  | "upload_failed"
  | "save_failed";

class MarketingAssetUploadError extends Error {}

class MarketingProviderOutcomeUnknown extends Error {
  constructor(readonly resultError: Extract<GenerateError, "render_failed">) {
    super(resultError);
    this.name = "MarketingProviderOutcomeUnknown";
  }
}

class MarketingGenerationIntentLostError extends Error {}

class CaptionProviderOutcomeUnknown extends Error {}

export interface GenerateMarketingPostInput {
  requestId: string;
  listingId?: string;
  heroPhotoId?: string;
  template: MarketingTemplate;
  aspects: MarketingAspect[];
  templateInputs?: Record<string, string>;
  imageTreatment?: {
    mode: "off" | "apply";
    preset?: MarketingImageTreatmentPreset;
  };
}

export interface MarketingCopyPack {
  description: string;
  socialBlurb: string;
  emailTeaser: string;
}

export type GenerateResult =
  | {
      ok: true;
      postId: string;
      caption: string;
      hashtags: string[];
      copyPack?: MarketingCopyPack;
      campaign?: MarketingCampaignMeta;
      assets: Array<{
        aspect: MarketingAspect;
        key: string;
        width: number;
        height: number;
      }>;
      remainingPostCredits: number;
    }
  | { ok: false; error: GenerateError };

/**
 * Read-only (role 'viewer') team members cannot mutate org marketing posts.
 * Returns a typed fail the caller returns verbatim; null means "not a viewer,
 * proceed". No-op for solo users and manager/agent members.
 */
async function viewerReadOnlyFail(): Promise<{
  ok: false;
  error: "viewer_read_only";
} | null> {
  try {
    await assertNotViewer();
    return null;
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return { ok: false, error: "viewer_read_only" };
    }
    throw err;
  }
}

function assertScopeMayMutate(scope: WorkspaceScope): void {
  if (scope.kind === "organization" && scope.role === "viewer") {
    throw new ViewerReadOnlyError();
  }
}

const REQUEST_ID_MAX_LENGTH = 128;
const TEMPLATE_INPUT_MAX_LENGTH = 240;
const CAPTION_MAX_LENGTH = 2_000;
const HASHTAG_MAX_LENGTH = 80;
const HASHTAG_MAX_COUNT = 12;
const CAPTION_REGEN_COOLDOWN_MS = 5 * 60 * 1000;
const CAPTION_RESERVATION_TTL_MS = 10 * 60 * 1000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEMPLATE_INPUT_KEYS = [
  "openHouseWhen",
  "openHouseNote",
  "oldPrice",
  "brandHeadline",
  "brandCta",
] as const;
const IMAGE_TREATMENT_MODES = ["off", "apply"] as const;
const IMAGE_TREATMENT_PRESETS = [
  "marketing_clean",
  "marketing_warm",
  "marketing_exterior",
] as const satisfies readonly MarketingImageTreatmentPreset[];
const CLIENT_MARKETING_EVENTS = [
  "asset_downloaded",
  "campaign_downloaded",
  "caption_copied",
  "copy_copied",
  "share_started",
  "variant_selected",
] as const;
type ClientMarketingEvent = (typeof CLIENT_MARKETING_EVENTS)[number];
const MARKETING_OPPORTUNITY_TYPES = [
  "launch_listing",
  "refresh_stale_listing",
  "price_improvement",
  "promote_video",
  "promote_touched_up_photos",
  "seller_proof",
  "lead_reactivation",
  "brand_authority",
] as const satisfies readonly MarketingOpportunityType[];

async function createMarketingLlm(maxAttempts?: number): Promise<{
  llm: OpenAiCompatibleClient;
  apiKeyConfigured: boolean;
}> {
  const s = await getSettings([
    "LLM_BASE_URL",
    "LLM_API_KEY",
    "LLM_MODEL",
    "LLM_JSON_MODE",
  ]).catch(
    (): Record<string, string | undefined> => ({
      LLM_API_KEY: env.OPENROUTER_API_KEY,
      LLM_MODEL: env.OPENROUTER_CHAT_MODEL,
    }),
  );
  const rawKey = (s.LLM_API_KEY ?? env.OPENROUTER_API_KEY ?? "").trim();
  const apiKey = rawKey && rawKey !== "placeholder" ? rawKey : undefined;
  const baseUrl = s.LLM_BASE_URL?.trim() || undefined;
  const model = s.LLM_MODEL?.trim() || env.OPENROUTER_CHAT_MODEL || undefined;
  const rawJsonMode = s.LLM_JSON_MODE?.trim().toLowerCase();
  const jsonMode: LlmJsonMode | undefined =
    rawJsonMode === "auto" ||
    rawJsonMode === "json_schema" ||
    rawJsonMode === "json_object" ||
    rawJsonMode === "none"
      ? rawJsonMode
      : undefined;
  const apiKeyConfigured = Boolean(apiKey || baseUrl);
  const llm = new OpenAiCompatibleClient({
    baseUrl,
    apiKey: apiKey ?? env.OPENROUTER_API_KEY,
    model,
    role: "marketing",
    ...(jsonMode ? { jsonMode } : {}),
    ...(maxAttempts ? { maxAttempts } : {}),
  });
  return { llm, apiKeyConfigured };
}

/** Safe-ish diagnostic fields for marketing generation failures (no secrets). */
function generationFailureError(error: unknown): {
  name?: string;
  message: string;
  stack?: string;
} {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      ...(error.stack ? { stack: error.stack } : {}),
    };
  }
  return { message: String(error) };
}

function aspectFromDb(value: string): MarketingAspect | null {
  return normalizeAspects([value])[0] ?? null;
}

function requestedAspects(values: unknown): MarketingAspect[] | null {
  if (!Array.isArray(values) || values.length === 0) return null;
  const aspects = normalizeAspects(values);
  if (aspects.length !== values.length) return null;
  if (new Set(aspects).size !== aspects.length) return null;
  return aspects;
}

function normalizeRequestId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const requestId = value.trim();
  if (!requestId || requestId.length > REQUEST_ID_MAX_LENGTH) return null;
  return requestId;
}

function normalizeTemplateInputs(
  values: unknown,
): Record<string, string> | null {
  if (values == null) return {};
  if (
    typeof values !== "object" ||
    Array.isArray(values) ||
    Object.getPrototypeOf(values) !== Object.prototype
  ) {
    return null;
  }

  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (
      !TEMPLATE_INPUT_KEYS.includes(key as (typeof TEMPLATE_INPUT_KEYS)[number])
    ) {
      return null;
    }
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (trimmed.length > TEMPLATE_INPUT_MAX_LENGTH) return null;
    if (trimmed) out[key] = trimmed;
  }
  return out;
}

function normalizeImageTreatment(value: unknown): {
  mode: MarketingImageTreatmentMode;
  preset: MarketingImageTreatmentPreset;
} | null {
  if (value == null) return { mode: "off", preset: "marketing_clean" };
  if (
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const allowedKeys = new Set(["mode", "preset"]);
  if (Object.keys(record).some((key) => !allowedKeys.has(key))) return null;
  const mode = record.mode;
  if (
    typeof mode !== "string" ||
    !(IMAGE_TREATMENT_MODES as readonly string[]).includes(mode)
  ) {
    return null;
  }
  const preset = record.preset ?? "marketing_clean";
  if (
    typeof preset !== "string" ||
    !(IMAGE_TREATMENT_PRESETS as readonly string[]).includes(preset)
  ) {
    return null;
  }
  return {
    mode: mode as MarketingImageTreatmentMode,
    preset: preset as MarketingImageTreatmentPreset,
  };
}

function copyPackFromMeta(
  meta: Record<string, unknown> | null | undefined,
): MarketingCopyPack | undefined {
  const pack = objectRecord(meta?.copyPack);
  const description = stringValue(pack, "description");
  const socialBlurb = stringValue(pack, "socialBlurb");
  const emailTeaser = stringValue(pack, "emailTeaser");
  if (!description && !socialBlurb && !emailTeaser) return undefined;
  return {
    description: description ?? "",
    socialBlurb: socialBlurb ?? "",
    emailTeaser: emailTeaser ?? "",
  };
}

function isUniqueRequestConflict(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === "object") {
    const candidate = err as {
      code?: unknown;
      message?: unknown;
      detail?: unknown;
      cause?: unknown;
      constraint?: unknown;
    };
    if (
      candidate.code === "23505" &&
      (candidate.constraint == null ||
        candidate.constraint === "marketing_posts_user_request_unique")
    ) {
      return true;
    }
    if (
      [candidate.message, candidate.detail].some(
        (value) =>
          typeof value === "string" &&
          value.includes("marketing_posts_user_request_unique"),
      )
    ) {
      return true;
    }
    return isUniqueRequestConflict(candidate.cause);
  }
  return typeof err === "string" && err.toLowerCase().includes("duplicate key");
}

async function existingPackageResultForRequest(
  userId: string,
  scope: WorkspaceScope,
  requestId: string,
  attempts = 1,
): Promise<Extract<GenerateResult, { ok: true }> | null> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const [existing] = await db
      .select({ id: marketingPosts.id })
      .from(marketingPosts)
      .where(
        and(
          actorRecordPredicate(scope, marketingPosts),
          eq(marketingPosts.requestId, requestId),
        ),
      )
      .limit(1);

    if (existing) {
      const pkg = await getMarketingPostPackageForAgent(
        userId,
        existing.id,
        scope,
      );
      if (pkg) {
        const generationMeta = objectRecord(pkg.generationMeta);
        return {
          ok: true,
          postId: pkg.id,
          caption: pkg.caption ?? "",
          hashtags: pkg.hashtags ?? [],
          copyPack: copyPackFromMeta(generationMeta),
          campaign: campaignFromGenerationMeta(generationMeta) ?? undefined,
          assets: pkg.assets
            .map((asset) => {
              const aspect = aspectFromDb(asset.aspect);
              return aspect
                ? {
                    aspect,
                    key: asset.r2Key,
                    width: asset.width,
                    height: asset.height,
                  }
                : null;
            })
            .filter((asset): asset is NonNullable<typeof asset> =>
              Boolean(asset),
            ),
          remainingPostCredits: 999,
        };
      }
    }

    if (attempt < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  return null;
}

declare global {
  var __reeltorMarketingGenerationLocks: Map<string, Promise<void>> | undefined;
}

function marketingGenerationLocks(): Map<string, Promise<void>> {
  return (
    globalThis.__reeltorMarketingGenerationLocks ??
    (globalThis.__reeltorMarketingGenerationLocks = new Map())
  );
}

async function withMarketingGenerationSlot(
  userId: string,
  scope: WorkspaceScope,
  requestId: string,
  generate: (intent: {
    generationToken: string;
    scope: WorkspaceScope;
    beginProvider: (
      stage?: Extract<
        MarketingGenerationProviderStage,
        "touchup_provider" | "campaign_provider"
      >,
    ) => Promise<WorkspaceScope>;
    beginCampaignOperation: (
      operation: Extract<
        MarketingGenerationProviderOperation,
        | "campaign_copy_recommended"
        | "campaign_copy_emotional"
        | "campaign_copy_direct"
      >,
    ) => Promise<WorkspaceScope>;
    finalize: <T>(
      callback: MarketingGenerationSettlementCallback<T>,
    ) => Promise<T>;
  }) => Promise<GenerateResult>,
): Promise<GenerateResult> {
  const locks = marketingGenerationLocks();
  const prior = locks.get(userId);
  if (prior) {
    await prior.catch(() => undefined);
    return withMarketingGenerationSlot(userId, scope, requestId, generate);
  }

  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  locks.set(userId, current);

  try {
    const existing = await existingPackageResultForRequest(
      userId,
      scope,
      requestId,
    );
    if (existing) return existing;

    let exactIntent: MarketingGenerationIntent | null = null;
    let terminalSettled = false;
    const settleKnownFailure = async (): Promise<void> => {
      if (!exactIntent || terminalSettled) return;
      await settleMarketingGenerationKnownFailure(exactIntent);
      terminalSettled = true;
    };
    try {
      const intent = await acquireMarketingGenerationLock({
        userId,
        scope,
        requestId,
        now: new Date(),
      });
      if (!intent) return { ok: false, error: "generation_in_progress" };
      exactIntent = intent;

      const currentScope = intent.scope;
      const existingAfterAcquire = await existingPackageResultForRequest(
        userId,
        currentScope,
        requestId,
      );
      if (existingAfterAcquire) {
        await settleKnownFailure();
        return existingAfterAcquire;
      }

      let providerScope: WorkspaceScope | null = null;
      const runtimeIntent = {
        generationToken: intent.generationToken,
        scope: intent.scope,
        beginProvider: async (
          stage: Extract<
            MarketingGenerationProviderStage,
            "touchup_provider" | "campaign_provider"
          > = "campaign_provider",
        ) => {
          const started = providerScope
            ? await advanceMarketingGenerationProviderStage({ intent, stage })
            : await markMarketingGenerationProviderStarted({
                intent,
                startedAt: new Date(),
                stage,
              });
          if (!started) throw new MarketingGenerationIntentLostError();
          providerScope = started;
          runtimeIntent.scope = started;
          return started;
        },
        beginCampaignOperation: async (
          operation: Extract<
            MarketingGenerationProviderOperation,
            | "campaign_copy_recommended"
            | "campaign_copy_emotional"
            | "campaign_copy_direct"
          >,
        ) => {
          const started = await markMarketingGenerationCampaignOperation({
            intent,
            operation,
          });
          providerScope = started;
          runtimeIntent.scope = started;
          return started;
        },
        finalize: async <T>(
          callback: MarketingGenerationSettlementCallback<T>,
        ) => {
          const settled = await finalizeMarketingGeneration(intent, callback);
          terminalSettled = true;
          return settled;
        },
      };
      const result = await generate(runtimeIntent);
      // Every returned failure is known. Only an explicit transport ambiguity
      // throws MarketingProviderOutcomeUnknown and preserves the intent.
      await settleKnownFailure();
      return result;
    } catch (err) {
      if (err instanceof MarketingGenerationSettlementRequiredError) {
        return { ok: false, error: "generation_in_progress" };
      }
      if (
        err instanceof MarketingProviderOutcomeUnknown ||
        err instanceof MarketingImageTreatmentProviderOutcomeUnknown
      ) {
        if (exactIntent) {
          try {
            await markMarketingGenerationOutcomeUnknown(exactIntent);
          } catch (markError) {
            // Expiry normalization may have already made the same conservative
            // resolution_required transition. Never clear the domain intent.
            if (!(markError instanceof WorkspaceMutationLeaseLostError)) {
              throw markError;
            }
          }
        }
        return {
          ok: false,
          error:
            err instanceof MarketingProviderOutcomeUnknown
              ? err.resultError
              : "render_failed",
        };
      }
      try {
        await settleKnownFailure();
      } catch (settleError) {
        if (settleError instanceof MarketingGenerationSettlementRequiredError) {
          return { ok: false, error: "generation_in_progress" };
        }
        if (!(settleError instanceof WorkspaceMutationLeaseLostError)) {
          throw settleError;
        }
      }
      if (
        err instanceof ViewerReadOnlyError ||
        err instanceof WorkspaceMutationViewerError
      ) {
        return { ok: false, error: "viewer_read_only" };
      }
      if (err instanceof MarketingGenerationRequestAlreadySucceededError) {
        return { ok: false, error: "generation_result_unavailable" };
      }
      if (
        err instanceof MarketingGenerationIntentLostError ||
        err instanceof WorkspaceMutationInProgressError ||
        err instanceof WorkspaceMutationLeaseLostError
      ) {
        return { ok: false, error: "generation_in_progress" };
      }
      throw err;
    }
  } finally {
    release();
    if (locks.get(userId) === current) {
      locks.delete(userId);
    }
  }
}

function statsFromListing(listing: {
  beds: number | null;
  baths: number | null;
  m2: number | null;
}, areaUnit: AreaUnit) {
  return {
    areaUnit,
    beds: listing.beds ?? undefined,
    baths: listing.baths ?? undefined,
    m2: listing.m2 ?? undefined,
  };
}

function objectRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringValue(
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function numberValue(
  record: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function statsFromSnapshot(
  snapshot: Record<string, unknown>,
): CaptionInput["stats"] {
  const stats = objectRecord(snapshot.stats);
  const out = {
    beds: numberValue(stats, "beds"),
    baths: numberValue(stats, "baths"),
    m2: numberValue(stats, "m2"),
    // Posts saved before the unit was recorded were written in m².
    areaUnit: stats.areaUnit === "sqft" ? ("sqft" as const) : ("m2" as const),
  };
  return out.beds || out.baths || out.m2 ? out : undefined;
}

function langFromPost(language: string | null): PostLang {
  return normalizePostLanguage(language);
}

/** Template inputs as copy: the stored open-house value is a raw ISO string. */
function displayTemplateInputs<T extends { openHouseWhen?: string }>(
  inputs: T,
  lang: PostLang,
): T {
  return inputs.openHouseWhen
    ? { ...inputs, openHouseWhen: formatOpenHouseWhen(inputs.openHouseWhen, lang) }
    : inputs;
}

function captionInputFromPostPackage(
  pkg: MarketingPostPackage,
  apiKeyConfigured: boolean,
): CaptionInput {
  const template = normalizeTemplate(pkg.template) ?? "just_listed";
  const snapshot = objectRecord(pkg.listingSnapshot);
  const templateInputs = normalizeTemplateInputs(pkg.templateInputs) ?? {};
  return {
    lang: langFromPost(pkg.language),
    template,
    propertyType: stringValue(snapshot, "propertyType"),
    addressPublic:
      stringValue(snapshot, "addressPublic") ?? stringValue(snapshot, "label"),
    neighborhood: stringValue(snapshot, "neighborhood"),
    price: stringValue(snapshot, "price"),
    oldPrice: templateInputs.oldPrice,
    stats: statsFromSnapshot(snapshot),
    templateInputs: displayTemplateInputs(
      templateInputs,
      langFromPost(pkg.language),
    ),
    apiKeyConfigured,
  };
}

function captionRegenerationLimited(
  pkg: MarketingPostPackage,
  now: Date,
): boolean {
  const meta = objectRecord(pkg.generationMeta);
  const state = stringValue(meta, "captionRegenerationState");
  if (state === "provider_in_flight") return true;
  if (state === "reserved") {
    // Rows reserved by the previous release have no dedicated reservedAt.
    // Their lastCaptionRegeneratedAt was written at reservation time, so use
    // it as the rollout-safe lease clock instead of replaying at 5 minutes.
    const reservedValue =
      stringValue(meta, "captionRegenerationReservedAt") ??
      stringValue(meta, "lastCaptionRegeneratedAt");
    const reservedAt = reservedValue ? new Date(reservedValue) : null;
    if (
      reservedAt &&
      Number.isFinite(reservedAt.getTime()) &&
      now.getTime() - reservedAt.getTime() < CAPTION_RESERVATION_TTL_MS
    ) {
      return true;
    }
  }
  const value = stringValue(meta, "lastCaptionRegeneratedAt");
  if (!value) return false;
  const last = new Date(value);
  return (
    Number.isFinite(last.getTime()) &&
    now.getTime() - last.getTime() < CAPTION_REGEN_COOLDOWN_MS
  );
}

async function acquireCaptionRegenerationSlot(args: {
  userId: string;
  postId: string;
  now: Date;
}): Promise<{
  generationMeta: Record<string, unknown>;
  scope: WorkspaceScope;
  generationToken: string;
} | null> {
  const generationToken = randomUUID();
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, args.userId);
    const scope = await resolveWorkspaceScope(args.userId, tx);
    assertScopeMayMutate(scope);
    const [row] = await tx
      .update(marketingPosts)
      .set({
        generationMeta: sql`coalesce(${marketingPosts.generationMeta}, '{}'::jsonb) || jsonb_build_object(
          'lastCaptionRegeneratedAt', clock_timestamp()::text,
          'captionRegenerationToken', ${generationToken}::text,
          'captionRegenerationState', 'reserved',
          'captionRegenerationReservedAt', clock_timestamp()::text
        )`,
      })
      .where(
        and(
          eq(marketingPosts.id, args.postId),
          actorRecordPredicate(scope, marketingPosts),
          sql`coalesce(${marketingPosts.generationMeta}->>'captionRegenerationState', '') <> 'provider_in_flight'`,
          sql`(
            coalesce(${marketingPosts.generationMeta}->>'captionRegenerationState', '') <> 'reserved'
            OR coalesce(
              ${marketingPosts.generationMeta}->>'captionRegenerationReservedAt',
              ${marketingPosts.generationMeta}->>'lastCaptionRegeneratedAt'
            ) IS NULL
            OR coalesce(
              ${marketingPosts.generationMeta}->>'captionRegenerationReservedAt',
              ${marketingPosts.generationMeta}->>'lastCaptionRegeneratedAt'
            )::timestamptz
              <= clock_timestamp() - (${CAPTION_RESERVATION_TTL_MS} * interval '1 millisecond')
          )`,
          sql`(
          ${marketingPosts.generationMeta}->>'lastCaptionRegeneratedAt' IS NULL
          OR (${marketingPosts.generationMeta}->>'lastCaptionRegeneratedAt')::timestamptz
            <= clock_timestamp() - (${CAPTION_REGEN_COOLDOWN_MS} * interval '1 millisecond')
        )`,
        ),
      )
      .returning({ generationMeta: marketingPosts.generationMeta });
    return row?.generationMeta
      ? {
          generationMeta: objectRecord(row.generationMeta),
          scope,
          generationToken,
        }
      : null;
  });
}

async function markCaptionRegenerationProviderStarted(args: {
  userId: string;
  postId: string;
  generationToken: string;
}): Promise<WorkspaceScope | null> {
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, args.userId);
    const scope = await resolveWorkspaceScope(args.userId, tx);
    assertScopeMayMutate(scope);
    const [row] = await tx
      .update(marketingPosts)
      .set({
        generationMeta: sql`jsonb_set(${marketingPosts.generationMeta}, '{captionRegenerationState}', '"provider_in_flight"'::jsonb, true)`,
      })
      .where(
        and(
          eq(marketingPosts.id, args.postId),
          actorRecordPredicate(scope, marketingPosts),
          sql`${marketingPosts.generationMeta}->>'captionRegenerationToken' = ${args.generationToken}`,
          sql`${marketingPosts.generationMeta}->>'captionRegenerationState' = 'reserved'`,
        ),
      )
      .returning({ id: marketingPosts.id });
    return row ? scope : null;
  });
}

async function settleCaptionRegenerationKnownFailure(args: {
  userId: string;
  postId: string;
  generationToken: string;
}): Promise<void> {
  await db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, args.userId);
    await tx
      .update(marketingPosts)
      .set({
        generationMeta: sql`coalesce(${marketingPosts.generationMeta}, '{}'::jsonb) || jsonb_build_object(
          'captionRegenerationState', 'known_failure',
          'captionRegenerationSettledAt', clock_timestamp()::text
        )`,
      })
      .where(
        and(
          eq(marketingPosts.id, args.postId),
          sql`${marketingPosts.generationMeta}->>'captionRegenerationToken' = ${args.generationToken}`,
          sql`${marketingPosts.generationMeta}->>'captionRegenerationState' IN ('reserved', 'provider_in_flight')`,
        ),
      );
  });
}

function cleanCaption(value: string): string {
  return value.trim().slice(0, CAPTION_MAX_LENGTH);
}

function cleanHashtags(values: string[]): string[] {
  return values
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => value.slice(0, HASHTAG_MAX_LENGTH))
    .slice(0, HASHTAG_MAX_COUNT);
}

function actionRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function uuidValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  return UUID_RE.test(id) ? id : null;
}

function postIdFromArgs(args: unknown): string | null {
  const record = actionRecord(args);
  return uuidValue(record?.postId);
}

function captionUpdateArgs(args: unknown): {
  postId: string;
  caption: string;
  hashtags: string[];
} | null {
  const record = actionRecord(args);
  if (!record) return null;
  const postId = postIdFromArgs(record);
  const caption = record.caption;
  const hashtags = record.hashtags;
  if (!postId || typeof caption !== "string" || !Array.isArray(hashtags)) {
    return null;
  }
  if (!hashtags.every((value) => typeof value === "string")) return null;
  return { postId, caption, hashtags };
}

function scheduleArgs(
  args: unknown,
): { postId: string; scheduledAt: Date } | null {
  const record = actionRecord(args);
  if (!record) return null;
  const postId = postIdFromArgs(record);
  const scheduledAtValue = record.scheduledAt;
  if (!postId || typeof scheduledAtValue !== "string") return null;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(scheduledAtValue)) return null;
  const scheduledAt = new Date(scheduledAtValue);
  if (!Number.isFinite(scheduledAt.getTime())) return null;
  if (scheduledAt.getTime() <= Date.now()) return null;
  return { postId, scheduledAt };
}

function duplicateArgs(
  args: unknown,
): { postId: string; requestId: string } | null {
  const record = actionRecord(args);
  if (!record) return null;
  const postId = postIdFromArgs(record);
  const requestId = normalizeRequestId(record.requestId);
  return postId && requestId ? { postId, requestId } : null;
}

function cleanEventMetadataValue(value: unknown): unknown {
  if (typeof value === "string") return value.trim().slice(0, 240);
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "boolean" || value == null) return value;
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim().slice(0, 120))
      .filter(Boolean)
      .slice(0, 12);
  }
  return undefined;
}

function cleanEventMetadata(value: unknown): Record<string, unknown> | null {
  if (value == null) return {};
  if (
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return null;
  }
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(value).slice(0, 16)) {
    const cleanKey = key.trim().slice(0, 64);
    if (!cleanKey) continue;
    const cleanValue = cleanEventMetadataValue(raw);
    if (cleanValue !== undefined) out[cleanKey] = cleanValue;
  }
  return out;
}

function marketingPostEventArgs(args: unknown): {
  postId: string;
  event: ClientMarketingEvent;
  metadata: Record<string, unknown>;
} | null {
  const record = actionRecord(args);
  if (!record) return null;
  const postId = postIdFromArgs(record);
  const event = record.event;
  const metadata = cleanEventMetadata(record.metadata);
  if (!postId || typeof event !== "string" || !metadata) return null;
  if (!(CLIENT_MARKETING_EVENTS as readonly string[]).includes(event)) {
    return null;
  }
  return { postId, event: event as ClientMarketingEvent, metadata };
}

function opportunityDismissArgs(args: unknown): {
  listingId: string | null;
  opportunityType: MarketingOpportunityType;
} | null {
  const record = actionRecord(args);
  if (!record) return null;
  const listingIdValue = record.listingId;
  const listingId =
    listingIdValue == null || listingIdValue === ""
      ? null
      : uuidValue(listingIdValue);
  if (listingIdValue != null && listingIdValue !== "" && !listingId) {
    return null;
  }
  const opportunityType = record.opportunityType;
  if (
    typeof opportunityType !== "string" ||
    !(MARKETING_OPPORTUNITY_TYPES as readonly string[]).includes(
      opportunityType,
    )
  ) {
    return null;
  }
  return {
    listingId,
    opportunityType: opportunityType as MarketingOpportunityType,
  };
}

function combinedToneSummary(
  profileToneSummary: string | null | undefined,
  memoryContext: string,
): string | undefined {
  const combined = [profileToneSummary, memoryContext]
    .filter((value): value is string => Boolean(value?.trim()))
    .join("\n\n");
  return combined || undefined;
}

export async function generateMarketingPostAction(
  input: GenerateMarketingPostInput,
): Promise<GenerateResult> {
  const inputRecord = actionRecord(input);
  if (!inputRecord) return { ok: false, error: "missing_required_field" };

  const template = normalizeTemplate(inputRecord.template);
  if (!template) return { ok: false, error: "invalid_template" };

  const aspects = requestedAspects(inputRecord.aspects);
  if (!aspects) return { ok: false, error: "invalid_aspect" };

  const requestId = normalizeRequestId(inputRecord.requestId);
  if (!requestId) return { ok: false, error: "missing_required_field" };

  const templateInputs = normalizeTemplateInputs(inputRecord.templateInputs);
  if (!templateInputs) return { ok: false, error: "missing_required_field" };
  const imageTreatment = normalizeImageTreatment(inputRecord.imageTreatment);
  if (!imageTreatment) return { ok: false, error: "missing_required_field" };

  const listingId = uuidValue(inputRecord.listingId);
  const heroPhotoId = uuidValue(inputRecord.heroPhotoId);
  if (inputRecord.listingId != null && !listingId) {
    return { ok: false, error: "listing_not_found" };
  }
  if (inputRecord.heroPhotoId != null && !heroPhotoId) {
    return { ok: false, error: "photo_not_found" };
  }

  if (template === "open_house" && !templateInputs.openHouseWhen) {
    return { ok: false, error: "missing_required_field" };
  }
  if (isListingTemplate(template) && !listingId) {
    return { ok: false, error: "listing_not_found" };
  }

  const actor = await resolveActorOrFail();
  if (!actor.ok) return { ok: false, error: actor.error };
  const user = actor.user;
  const workspaceScope = await resolveWorkspaceScope(user.id);

  // FIX B: read-only (viewer) team members must not spend the pool on marketing
  // generation. No-op for solo users and manager/agent members.
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return { ok: false, error: "viewer_read_only" };
    }
    throw err;
  }

  let authorizedListing: typeof listings.$inferSelect | null = null;
  if (isListingTemplate(template)) {
    const [row] = await db
      .select()
      .from(listings)
      .where(
        and(
          eq(listings.id, listingId!),
          actorRecordPredicate(workspaceScope, listings),
        ),
      );
    // Samples are private guided-tour fixtures. Reject them before entering
    // either the in-memory or database generation-lock path, including for
    // zero-credit accounts. Preserve the existing paid-gate behavior for an
    // opaque/missing id; the callback still rejects it authoritatively.
    if (row?.isSample) {
      return { ok: false, error: "listing_not_found" };
    }
    authorizedListing = row ?? null;
  }

  return withMarketingGenerationSlot(
    user.id,
    workspaceScope,
    requestId,
    async (intent) => {
        const [profile] = await db
          .select()
          .from(agentProfile)
          .where(eq(agentProfile.userId, user.id));

        // Team members inherit the COMPANY brand; solo users / un-branded orgs
        // resolve to their personal brandName (today's value). Each usage keeps its
        // own downstream fallback (profile.displayName / 'Brand post' / null).
        const resolvedBrandName = await resolveBrandName(user.id);

        let listing: typeof listings.$inferSelect | null = null;
        let photo: typeof listingPhotos.$inferSelect | null = null;
        let heroBytes: Buffer | undefined;
        let heroPhotoKey: string | null = null;
        const postId = randomUUID();
        const pendingTreatmentUpload: {
          current: {
            key: string;
            bytes: Buffer;
            contentType: string;
          } | null;
        } = { current: null };
        let imageTreatmentMeta: MarketingCampaignMeta["imageTreatment"] = {
          used: false,
          sourcePhotoKey: null,
          treatedPhotoKey: null,
          preset: null,
          creditKind: null,
        };

        if (isListingTemplate(template)) {
          const [currentListing] = await db
            .select()
            .from(listings)
            .where(
              and(
                eq(listings.id, listingId!),
                actorRecordPredicate(intent.scope, listings),
              ),
            );
          listing = currentListing?.isSample ? null : (currentListing ?? null);
          if (!listing) return { ok: false, error: "listing_not_found" };

          const allPhotos = await db
            .select()
            .from(listingPhotos)
            .where(eq(listingPhotos.listingId, listing.id))
            .orderBy(asc(listingPhotos.orderIndex));
          if (allPhotos.length === 0) return { ok: false, error: "no_photo" };
          const photos = allPhotos.filter((p) => p.isPublic);
          if (photos.length === 0) return { ok: false, error: "no_public_photo" };

          photo = selectMarketingHeroPhoto(photos, heroPhotoId);
          if (!photo) return { ok: false, error: "photo_not_found" };

          const treatment = await applyMarketingImageTreatment(
            {
              userId: user.id,
              orgId: workspaceOrgId(intent.scope),
              artifactId: postId,
              listingId: listing.id,
              photoId: photo.id,
              sourceKey: photo.r2Key,
              touchedUpKey: photo.touchedUpR2Key,
              mode: imageTreatment.mode,
              preset: imageTreatment.preset,
            },
            {
              getObjectBuffer,
              beforeProvider: async () => {
                await intent.beginProvider("touchup_provider");
              },
              touchupImage,
              putObject: async (key, bytes, contentType) => {
                pendingTreatmentUpload.current = { key, bytes, contentType };
              },
            },
          );
          if (!treatment.ok) {
            return {
              ok: false,
              error:
                treatment.error === "treatment_failed"
                  ? "render_failed"
                  : treatment.error,
            };
          }
          heroPhotoKey = treatment.finalPhotoKey;
          imageTreatmentMeta = {
            used: treatment.used,
            sourcePhotoKey: treatment.sourcePhotoKey,
            treatedPhotoKey: treatment.treatedPhotoKey,
            preset: treatment.preset,
            creditKind: treatment.creditSpent ? "touchup" : null,
          };
          if (
            pendingTreatmentUpload.current &&
            pendingTreatmentUpload.current.key === heroPhotoKey
          ) {
            heroBytes = pendingTreatmentUpload.current.bytes;
          } else {
            try {
              heroBytes = await getObjectBuffer(heroPhotoKey);
            } catch (err) {
              console.error({
                event: "marketing_hero_photo_read_failed",
                template,
                userId: user.id,
                postId,
                objectKey: heroPhotoKey,
                error: normalizeStorageError(err),
              });
              return { ok: false, error: "render_failed" };
            }
          }
        }

        const lang: PostLang = resolvePostLanguage(
          listing?.market ?? profile?.market ?? null,
          user.locale ?? null,
        );
        const posterLang = posterLangForDialect(lang);
        // Posts are public: only use the fields the agent made public.
        const facts = listing ? publicFacts(listing) : null;
        const factsLabel = facts ? publicListingTitle(facts, lang) : undefined;
        const price = facts
          ? formatPostPrice(facts.priceCents, facts.currency, lang, facts.operationType)
          : undefined;
        const areaUnit = getMarketProfile(
          listing?.market ?? profile?.market ?? null,
        ).areaUnit;
        const stats = facts ? statsFromListing(facts, areaUnit) : undefined;

        let brandLogo: Buffer | undefined;
        const brandLogoKey = await resolveBrandLogoKey(user.id);
        if (brandLogoKey) {
          try {
            brandLogo = await getObjectBuffer(brandLogoKey);
          } catch {
            brandLogo = undefined;
          }
        }

        // The durable marketing intent, not an in-memory HTTP loop, owns
        // response-loss recovery. A hidden retry could create multiple paid
        // provider outcomes behind one reconciliation reference.
        const { llm, apiKeyConfigured } = await createMarketingLlm(1);
        const brandMemoryContext = marketingMemoryPromptContext(
          await getMarketingBrandMemory(user.id),
        );
        const toneSummary = combinedToneSummary(
          profile?.toneSummary ?? undefined,
          brandMemoryContext,
        );
        const campaignInput = {
          lang,
          template,
          propertyType: facts?.propertyType ?? undefined,
          addressPublic: facts?.addressPublicPart ?? undefined,
          neighborhood: facts?.neighborhood ?? undefined,
          price,
          oldPrice: templateInputs.oldPrice,
          stats,
          amenities: facts?.amenities
            ? amenityLabels(facts.amenities, lang)
            : undefined,
          toneSummary,
          agentFocus: profile?.focus ?? undefined,
          agentCity: profile?.city ?? undefined,
          brandName: resolvedBrandName ?? profile?.displayName ?? undefined,
          templateInputs: displayTemplateInputs(templateInputs, lang),
          apiKeyConfigured,
        };
        let campaignCreative: Awaited<
          ReturnType<typeof generateCampaignCreativeBrief>
        >;
        let campaignCopies: Awaited<ReturnType<typeof generateCampaignCopy>>[];
        try {
          await intent.beginProvider("campaign_provider");
          campaignCreative = await generateCampaignCreativeBrief(
            llm,
            campaignInput,
            { providerFailureMode: "throw" },
          );
          campaignCopies = [];
          for (const variant of campaignCreative.variants) {
            await intent.beginCampaignOperation(
              `campaign_copy_${variant.id}` as const,
            );
            campaignCopies.push(
              await generateCampaignCopy(
                llm,
                {
                  ...campaignInput,
                  variant,
                },
                { providerFailureMode: "throw" },
              ),
            );
          }
        } catch (err) {
          if (
            err instanceof ViewerReadOnlyError ||
            err instanceof MarketingGenerationIntentLostError ||
            err instanceof WorkspaceMutationLeaseLostError
          ) {
            throw err;
          }
          const disposition = classifyProviderFailure(err);
          console.error({
            event: "marketing_campaign_provider_failed",
            template,
            userId: user.id,
            postId,
            disposition,
            error: generationFailureError(err),
          });
          if (disposition === "outcome_unknown") {
            // The durable intent owns the paid reference until an operator
            // confirms whether the campaign request succeeded or failed.
            throw new MarketingProviderOutcomeUnknown("render_failed");
          }
          // No more-specific GenerateError exists for LLM/copy failures yet;
          // keep render_failed for the client and rely on the structured log.
          return { ok: false, error: "render_failed" };
        }

        const posterInputBase: MarketingPosterInput = {
          heroPhoto: heroBytes,
          price,
          oldPrice: templateInputs.oldPrice,
          addressPublic: factsLabel,
          stats,
          areaUnit,
          brandName: resolvedBrandName ?? profile?.displayName ?? undefined,
          brandLogo,
          palette: (profile?.palette as BrandPalette | null) ?? undefined,
          lang: posterLang,
          openHouseWhen: formatOpenHouseWhen(templateInputs.openHouseWhen, lang),
          openHouseNote: templateInputs.openHouseNote,
          brandHeadline: templateInputs.brandHeadline,
          brandCta: templateInputs.brandCta,
        };

        const uploadedAssets: Array<{
          aspect: MarketingAspect;
          key: string;
          width: number;
          height: number;
          slideIndex?: number;
        }> = [];
        const stagedAssetBytes = new Map<string, Buffer>();
        const stagedAssetMeta = new Map<
          string,
          { variantId: string; aspect: MarketingAspect }
        >();
        const uploadedKeys: string[] = [];
        const variants: MarketingCampaignVariant[] = [];

        // Carousel plan is free (satori only) and computed once per generation.
        const carouselPlan = listing
          ? buildCarouselSlidePlan(
              (
                await db
                  .select()
                  .from(listingPhotos)
                  .where(
                    and(
                      eq(listingPhotos.listingId, listing.id),
                      eq(listingPhotos.isPublic, true),
                    ),
                  )
                  .orderBy(asc(listingPhotos.orderIndex))
              ).map((p) => ({
                id: p.id,
                r2Key: p.r2Key,
                touchedUpR2Key: p.touchedUpR2Key,
                roomTag: p.roomTag,
                orderIndex: p.orderIndex,
              })),
              { heroPhotoId: photo?.id ?? null },
            )
          : [];

        for (const [
          variantIndex,
          variantCreative,
        ] of campaignCreative.variants.entries()) {
          const copy = campaignCopies[variantIndex];
          if (!copy) {
            return { ok: false, error: "render_failed" };
          }
          const creative = {
            ...variantCreative.creative,
            visualStyle: variantCreative.visualStyle,
            angle: variantCreative.angle,
          };
          const variantAssets: MarketingCampaignVariant["assets"] = [];

          for (const aspect of aspects) {
            const dims = ASPECT_DIMENSIONS[aspect];
            const key = `users/${user.id}/marketing/${postId}/${variantCreative.id}/${template}.${aspect}.png`;
            let png: Buffer;
            try {
              png = await renderMarketingPoster(
                { ...posterInputBase, creative },
                { template, aspect },
              );
            } catch (err) {
              console.error({
                event: "marketing_poster_render_failed",
                template,
                userId: user.id,
                postId,
                variantId: variantCreative.id,
                aspect,
                error: generationFailureError(err),
              });
              return { ok: false, error: "render_failed" };
            }

            const asset = {
              aspect,
              key,
              width: dims.width,
              height: dims.height,
              slideIndex: 0,
            };
            uploadedAssets.push(asset);
            stagedAssetBytes.set(key, png);
            stagedAssetMeta.set(key, {
              variantId: variantCreative.id,
              aspect,
            });
            variantAssets.push(asset);

            // Slide 0 is the hero poster already staged above. Slides 1..n are
            // the same template with a different photo and no repeated headline,
            // so the deck reads as a walkthrough rather than n copies of the ad.
            for (const slide of carouselPlan.slice(1)) {
              let slideBytes: Buffer;
              try {
                slideBytes = await getObjectBuffer(slide.r2Key);
              } catch {
                continue;
              }
              const slideKey = `users/${user.id}/marketing/${postId}/${variantCreative.id}/${template}.${aspect}.slide${slide.index}.png`;
              let slidePng: Buffer;
              try {
                slidePng = await renderMarketingPoster(
                  {
                    ...posterInputBase,
                    heroPhoto: slideBytes,
                    creative: {
                      ...creative,
                      headline: undefined,
                      subheadline: undefined,
                    },
                  },
                  { template, aspect },
                );
              } catch {
                continue;
              }
              const slideAsset = {
                aspect,
                key: slideKey,
                width: dims.width,
                height: dims.height,
                slideIndex: slide.index,
              };
              uploadedAssets.push(slideAsset);
              stagedAssetBytes.set(slideKey, slidePng);
              stagedAssetMeta.set(slideKey, {
                variantId: variantCreative.id,
                aspect,
              });
              variantAssets.push(slideAsset);
            }
          }

          variants.push({
            id: variantCreative.id,
            label: variantCreative.label,
            visualStyle: variantCreative.visualStyle,
            angle: variantCreative.angle,
            targetBuyer: variantCreative.targetBuyer,
            selectedPhotoRole: variantCreative.selectedPhotoRole,
            recommendationReason: variantCreative.recommendationReason,
            creative,
            caption: cleanCaption(copy.caption),
            hashtags: cleanHashtags(copy.hashtags),
            copyPack: copy.copyPack,
            assets: variantAssets,
          });
        }

        const recommended =
          variants.find(
            (variant) => variant.id === campaignCreative.recommendedVariantId,
          ) ??
          variants[0] ??
          null;
        if (!recommended) {
          return { ok: false, error: "render_failed" };
        }

        const recommendedIndex = variants.findIndex(
          (variant) => variant.id === recommended.id,
        );
        const recommendedCopyMeta =
          recommendedIndex >= 0
            ? campaignCopies[recommendedIndex]?.meta
            : undefined;
        const campaign: MarketingCampaignMeta = {
          campaignVersion: 2,
          recommendedVariantId: recommended.id,
          recommendation: {
            opportunityType: null,
            score: 0,
            reasons: [campaignCreative.recommendationReason].filter(Boolean),
          },
          variants,
          imageTreatment: imageTreatmentMeta,
        };
        const uploadedRecommendedAssets = recommended.assets;
        const copyPack = recommended.copyPack;

        const listingSnapshot = listing
          ? {
              id: listing.id,
              label: factsLabel,
              addressPublic: facts?.addressPublicPart ?? null,
              neighborhood: facts?.neighborhood ?? null,
              price,
              stats,
              propertyType: facts?.propertyType ?? null,
            }
          : {
              label: resolvedBrandName ?? profile?.displayName ?? "Brand post",
              brandName: resolvedBrandName ?? profile?.displayName ?? null,
            };
        const generationMeta = {
          template,
          aspects,
          renderer: "satori-sharp",
          caption: recommendedCopyMeta ?? { fallback: false },
          creative: recommended.creative,
          creativeBrief: campaignCreative.meta ?? { fallback: false },
          copyPack,
          ...(recommendedCopyMeta ? { copy: recommendedCopyMeta } : {}),
          campaign,
        };

        try {
          await intent.finalize(async (tx, currentWorkspaceScope) => {
            // finalizeMarketingGeneration owns the transition lock, verifies
            // that live authority still equals the captured Agent/Manager
            // scope, and clears both domain + common fences atomically. This
            // callback is the only place allowed to upload, persist, or debit.
            const currentCreditScope = {
              userId: user.id,
              orgId: workspaceOrgId(currentWorkspaceScope),
            };
            await tx.execute(
              sql`SELECT pg_advisory_xact_lock(hashtextextended(${`account-delete:${user.id}`}, 0))`,
            );
            const [currentUser] = await tx
              .select({ id: users.id })
              .from(users)
              .where(eq(users.id, user.id))
              .for("update")
              .limit(1);
            if (!currentUser) throw new Error("marketing owner was deleted");
            if (listing) {
              const [currentListing] = await tx
                .select({ id: listings.id })
                .from(listings)
                .where(
                  and(
                    eq(listings.id, listing.id),
                    actorRecordPredicate(currentWorkspaceScope, listings),
                  ),
                )
                .for("update")
                .limit(1);
              if (!currentListing) {
                throw new Error("marketing listing assignment changed");
              }
            }

            const upload = async (
              key: string,
              bytes: Buffer,
              contentType: string,
            ) => {
              // Include the current key before the request: if R2 commits but the
              // response is lost, compensation still attempts its deletion.
              uploadedKeys.push(key);
              try {
                await putObject(key, bytes, contentType);
              } catch (cause) {
                const meta = stagedAssetMeta.get(key);
                console.error({
                  event: "marketing_asset_upload_failed",
                  operation: "r2.putObject",
                  postId,
                  template,
                  variantId: meta?.variantId ?? "treatment",
                  aspect: meta?.aspect ?? "source",
                  objectKey: key,
                  error: normalizeStorageError(cause),
                });
                throw new MarketingAssetUploadError(
                  `marketing asset upload failed: ${
                    cause instanceof Error ? cause.message : String(cause)
                  }`,
                );
              }
            };
            if (pendingTreatmentUpload.current) {
              await upload(
                pendingTreatmentUpload.current.key,
                pendingTreatmentUpload.current.bytes,
                pendingTreatmentUpload.current.contentType,
              );
            }
            for (const asset of uploadedAssets) {
              const bytes = stagedAssetBytes.get(asset.key);
              if (!bytes) throw new Error("staged marketing asset missing");
              await upload(asset.key, bytes, "image/png");
            }

            await tx.insert(marketingPosts).values({
              id: postId,
              userId: user.id,
              orgId: currentCreditScope.orgId,
              listingId: listing?.id ?? null,
              template,
              status: "ready",
              language: lang,
              caption: recommended.caption,
              hashtags: recommended.hashtags,
              heroPhotoR2Key: heroPhotoKey,
              r2Key1x1:
                uploadedRecommendedAssets.find(
                  (asset) => asset.aspect === "1x1",
                )?.key ?? null,
              r2Key9x16:
                uploadedRecommendedAssets.find(
                  (asset) => asset.aspect === "9x16",
                )?.key ?? null,
              requestId,
              listingSnapshot,
              templateInputs,
              generationMeta,
            });
            // marketing_post_assets is unique on (post_id, aspect). Carousel
            // follow-up slides share the aspect and live only in generationMeta
            // / campaign assets (with slideIndex); only the hero slide is a
            // first-class downloadable row.
            await tx.insert(marketingPostAssets).values(
              uploadedRecommendedAssets
                .filter((asset) => (asset.slideIndex ?? 0) === 0)
                .map((asset) => ({
                  postId,
                  aspect: asset.aspect,
                  r2Key: asset.key,
                  width: asset.width,
                  height: asset.height,
                  contentType: "image/png",
                })),
            );
            await recordMarketingEvent({
              tx,
              userId: user.id,
              listingId: listing?.id ?? null,
              postId,
              event: "post_generated",
              template,
              metadata: {
                caption: recommended.caption,
                hashtags: recommended.hashtags,
                aspects,
                requestId,
              },
            });
          });
        } catch (err) {
          if (uploadedKeys.length > 0) await deleteObjects(uploadedKeys);
          if (isUniqueRequestConflict(err)) {
            const currentScope = await resolveWorkspaceScope(user.id);
            const existingAfterConflict = await existingPackageResultForRequest(
              user.id,
              currentScope,
              requestId,
              5,
            );
            if (existingAfterConflict) {
              return existingAfterConflict;
            }
          }
          if (err instanceof MarketingAssetUploadError) {
            return { ok: false, error: "upload_failed" };
          }
          return { ok: false, error: "save_failed" };
        }

        return {
          ok: true,
          postId,
          caption: recommended.caption,
          hashtags: recommended.hashtags,
          copyPack,
          campaign,
          assets: uploadedRecommendedAssets,
          remainingPostCredits: 999,
        };
    },
  );
}

export async function updateMarketingPostCaptionAction(args: {
  postId: string;
  caption: string;
  hashtags: string[];
}): Promise<
  | { ok: true }
  | {
      ok: false;
      error:
        | "post_not_found"
        | "missing_required_field"
        | "viewer_read_only"
        | "unauthorized"
        | "save_failed";
    }
> {
  const parsed = captionUpdateArgs(args);
  if (!parsed) return { ok: false, error: "missing_required_field" };
  const actor = await resolveActorOrFail();
  if (!actor.ok) return { ok: false, error: actor.error };
  const user = actor.user;
  const viewerFail = await viewerReadOnlyFail();
  if (viewerFail) return viewerFail;
  const caption = cleanCaption(parsed.caption);
  const hashtags = cleanHashtags(parsed.hashtags);
  try {
    const updated = await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, user.id);
      const currentScope = await resolveWorkspaceScope(user.id, tx);
      assertScopeMayMutate(currentScope);
      const rows = await tx
        .update(marketingPosts)
        .set({
          caption,
          hashtags,
          captionUpdatedAt: new Date(),
        })
        .where(
          and(
            eq(marketingPosts.id, parsed.postId),
            actorRecordPredicate(currentScope, marketingPosts),
          ),
        )
        .returning({
          id: marketingPosts.id,
          listingId: marketingPosts.listingId,
          template: marketingPosts.template,
        });
      const row = rows[0];
      if (!row) return false;
      await recordMarketingEvent({
        tx,
        userId: user.id,
        listingId: row.listingId,
        postId: row.id,
        event: "caption_updated",
        template: row.template,
        metadata: { caption, hashtags },
      });
      return true;
    });
    return updated ? { ok: true } : { ok: false, error: "post_not_found" };
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return { ok: false, error: "viewer_read_only" };
    }
    return { ok: false, error: "save_failed" };
  }
}

export async function scheduleMarketingPostAction(args: {
  postId: string;
  scheduledAt: string;
}): Promise<
  | { ok: true }
  | {
      ok: false;
      error:
        | "post_not_found"
        | "missing_required_field"
        | "viewer_read_only"
        | "unauthorized"
        | "save_failed";
    }
> {
  const parsed = scheduleArgs(args);
  if (!parsed) return { ok: false, error: "missing_required_field" };
  const actor = await resolveActorOrFail();
  if (!actor.ok) return { ok: false, error: actor.error };
  const user = actor.user;
  const viewerFail = await viewerReadOnlyFail();
  if (viewerFail) return viewerFail;
  try {
    const rows = await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, user.id);
      const currentScope = await resolveWorkspaceScope(user.id, tx);
      assertScopeMayMutate(currentScope);
      return tx
        .update(marketingPosts)
        .set({
          status: "scheduled",
          scheduledAt: parsed.scheduledAt,
          publishedAt: null,
          reminderSentAt: null,
        })
        .where(
          and(
            eq(marketingPosts.id, parsed.postId),
            actorRecordPredicate(currentScope, marketingPosts),
          ),
        )
        .returning({ id: marketingPosts.id });
    });
    return rows[0] ? { ok: true } : { ok: false, error: "post_not_found" };
  } catch (err) {
    if (err instanceof ViewerReadOnlyError)
      return { ok: false, error: "viewer_read_only" };
    return { ok: false, error: "save_failed" };
  }
}

export async function unscheduleMarketingPostAction(args: {
  postId: string;
}): Promise<
  | { ok: true }
  | {
      ok: false;
      error:
        | "post_not_found"
        | "missing_required_field"
        | "viewer_read_only"
        | "unauthorized"
        | "save_failed";
    }
> {
  const postId = postIdFromArgs(args);
  if (!postId) return { ok: false, error: "missing_required_field" };
  const actor = await resolveActorOrFail();
  if (!actor.ok) return { ok: false, error: actor.error };
  const user = actor.user;
  const viewerFail = await viewerReadOnlyFail();
  if (viewerFail) return viewerFail;
  try {
    const rows = await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, user.id);
      const currentScope = await resolveWorkspaceScope(user.id, tx);
      assertScopeMayMutate(currentScope);
      return tx
        .update(marketingPosts)
        .set({
          status: "ready",
          scheduledAt: null,
          publishedAt: null,
          reminderSentAt: null,
        })
        .where(
          and(
            eq(marketingPosts.id, postId),
            actorRecordPredicate(currentScope, marketingPosts),
          ),
        )
        .returning({ id: marketingPosts.id });
    });
    return rows[0] ? { ok: true } : { ok: false, error: "post_not_found" };
  } catch (err) {
    if (err instanceof ViewerReadOnlyError)
      return { ok: false, error: "viewer_read_only" };
    return { ok: false, error: "save_failed" };
  }
}

export async function markMarketingPostPublishedAction(args: {
  postId: string;
}): Promise<
  | { ok: true }
  | {
      ok: false;
      error:
        | "post_not_found"
        | "missing_required_field"
        | "viewer_read_only"
        | "unauthorized"
        | "save_failed";
    }
> {
  const postId = postIdFromArgs(args);
  if (!postId) return { ok: false, error: "missing_required_field" };
  const actor = await resolveActorOrFail();
  if (!actor.ok) return { ok: false, error: actor.error };
  const user = actor.user;
  const viewerFail = await viewerReadOnlyFail();
  if (viewerFail) return viewerFail;
  try {
    const updated = await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, user.id);
      const currentScope = await resolveWorkspaceScope(user.id, tx);
      assertScopeMayMutate(currentScope);
      const rows = await tx
        .update(marketingPosts)
        .set({
          status: "published",
          publishedAt: new Date(),
          scheduledAt: null,
          reminderSentAt: null,
        })
        .where(
          and(
            eq(marketingPosts.id, postId),
            actorRecordPredicate(currentScope, marketingPosts),
          ),
        )
        .returning({
          id: marketingPosts.id,
          listingId: marketingPosts.listingId,
          template: marketingPosts.template,
        });
      const row = rows[0];
      if (!row) return false;
      await recordMarketingEvent({
        tx,
        userId: user.id,
        listingId: row.listingId,
        postId: row.id,
        event: "post_published",
        template: row.template,
      });
      return true;
    });
    return updated ? { ok: true } : { ok: false, error: "post_not_found" };
  } catch (err) {
    if (err instanceof ViewerReadOnlyError)
      return { ok: false, error: "viewer_read_only" };
    return { ok: false, error: "save_failed" };
  }
}

export async function archiveMarketingPostAction(args: {
  postId: string;
}): Promise<
  | { ok: true }
  | {
      ok: false;
      error:
        | "post_not_found"
        | "missing_required_field"
        | "viewer_read_only"
        | "unauthorized"
        | "save_failed";
    }
> {
  const postId = postIdFromArgs(args);
  if (!postId) return { ok: false, error: "missing_required_field" };
  const actor = await resolveActorOrFail();
  if (!actor.ok) return { ok: false, error: actor.error };
  const user = actor.user;
  const viewerFail = await viewerReadOnlyFail();
  if (viewerFail) return viewerFail;
  try {
    const updated = await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, user.id);
      const currentScope = await resolveWorkspaceScope(user.id, tx);
      assertScopeMayMutate(currentScope);
      const rows = await tx
        .update(marketingPosts)
        .set({ status: "archived", scheduledAt: null, reminderSentAt: null })
        .where(
          and(
            eq(marketingPosts.id, postId),
            actorRecordPredicate(currentScope, marketingPosts),
          ),
        )
        .returning({
          id: marketingPosts.id,
          listingId: marketingPosts.listingId,
          template: marketingPosts.template,
        });
      const row = rows[0];
      if (!row) return false;
      await recordMarketingEvent({
        tx,
        userId: user.id,
        listingId: row.listingId,
        postId: row.id,
        event: "post_archived",
        template: row.template,
      });
      return true;
    });
    return updated ? { ok: true } : { ok: false, error: "post_not_found" };
  } catch (err) {
    if (err instanceof ViewerReadOnlyError)
      return { ok: false, error: "viewer_read_only" };
    return { ok: false, error: "save_failed" };
  }
}

export async function regenerateMarketingCaptionAction(args: {
  postId: string;
}): Promise<
  | { ok: true; caption: string; hashtags: string[] }
  | {
      ok: false;
      error:
        | "subscription_required"
        | "viewer_read_only"
        | "unauthorized"
        | "post_not_found"
        | "missing_required_field"
        | "rate_limited"
        | "save_failed";
    }
> {
  const postId = postIdFromArgs(args);
  if (!postId) return { ok: false, error: "missing_required_field" };
  const actor = await resolveActorOrFail();
  if (!actor.ok) return { ok: false, error: actor.error };
  const user = actor.user;
  // FIX B: read-only (viewer) team members must not spend the pool on caption
  // regeneration (LLM cost). No-op for solo users and manager/agent members.
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return { ok: false, error: "viewer_read_only" };
    }
    throw err;
  }
  const pkg = await getMarketingPostPackageForAgent(user.id, postId);
  if (!pkg) return { ok: false, error: "post_not_found" };
  const now = new Date();
  if (captionRegenerationLimited(pkg, now)) {
    return { ok: false, error: "rate_limited" };
  }

  let intent: Awaited<ReturnType<typeof acquireCaptionRegenerationSlot>> = null;
  try {
    intent = await acquireCaptionRegenerationSlot({
      userId: user.id,
      postId,
      now,
    });
    if (!intent) return { ok: false, error: "rate_limited" };
    const captionIntent = intent;

    const { llm, apiKeyConfigured } = await createMarketingLlm();
    const captionInput = captionInputFromPostPackage(pkg, apiKeyConfigured);
    captionInput.toneSummary = combinedToneSummary(
      captionInput.toneSummary,
      marketingMemoryPromptContext(await getMarketingBrandMemory(user.id)),
    );
    const providerStarted = await markCaptionRegenerationProviderStarted({
      userId: user.id,
      postId,
      generationToken: captionIntent.generationToken,
    });
    if (!providerStarted) return { ok: false, error: "rate_limited" };
    let out: Awaited<ReturnType<typeof generateCaption>>;
    try {
      out = await generateCaption(llm, captionInput);
    } catch (err) {
      if (classifyProviderFailure(err) === "outcome_unknown") {
        throw new CaptionProviderOutcomeUnknown();
      }
      await settleCaptionRegenerationKnownFailure({
        userId: user.id,
        postId,
        generationToken: captionIntent.generationToken,
      });
      return { ok: false, error: "save_failed" };
    }
    const caption = cleanCaption(out.caption);
    const hashtags = cleanHashtags(out.hashtags);
    const updated = await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, user.id);
      const rows = await tx
        .update(marketingPosts)
        .set({
          caption,
          hashtags,
          captionUpdatedAt: now,
          generationMeta: {
            ...captionIntent.generationMeta,
            caption: out.meta ?? { fallback: false },
            lastCaptionRegeneratedAt: now.toISOString(),
            captionRegenerationToken: captionIntent.generationToken,
            captionRegenerationState: "completed",
          },
        })
        .where(
          and(
            eq(marketingPosts.id, postId),
            sql`${marketingPosts.generationMeta}->>'captionRegenerationToken' = ${captionIntent.generationToken}`,
            sql`${marketingPosts.generationMeta}->>'captionRegenerationState' = 'provider_in_flight'`,
          ),
        )
        .returning({
          id: marketingPosts.id,
          listingId: marketingPosts.listingId,
          template: marketingPosts.template,
        });
      const row = rows[0];
      if (!row) return false;
      await recordMarketingEvent({
        tx,
        userId: user.id,
        listingId: row.listingId,
        postId: row.id,
        event: "caption_regenerated",
        template: row.template,
        metadata: { caption, hashtags },
      });
      return true;
    });
    if (!updated) {
      await settleCaptionRegenerationKnownFailure({
        userId: user.id,
        postId,
        generationToken: captionIntent.generationToken,
      });
      return { ok: false, error: "post_not_found" };
    }
    return { ok: true, caption, hashtags };
  } catch (err) {
    if (intent && !(err instanceof CaptionProviderOutcomeUnknown)) {
      await settleCaptionRegenerationKnownFailure({
        userId: user.id,
        postId,
        generationToken: intent.generationToken,
      }).catch(() => undefined);
    }
    if (err instanceof ViewerReadOnlyError) {
      return { ok: false, error: "viewer_read_only" };
    }
    return { ok: false, error: "save_failed" };
  }
}

export async function recordMarketingPostEventAction(args: {
  postId: string;
  event: ClientMarketingEvent;
  metadata?: Record<string, unknown>;
}): Promise<
  | { ok: true }
  | {
      ok: false;
      error:
        | "post_not_found"
        | "missing_required_field"
        | "viewer_read_only"
        | "unauthorized"
        | "save_failed";
    }
> {
  const parsed = marketingPostEventArgs(args);
  if (!parsed) return { ok: false, error: "missing_required_field" };
  const actor = await resolveActorOrFail();
  if (!actor.ok) return { ok: false, error: actor.error };
  const user = actor.user;
  const viewerFail = await viewerReadOnlyFail();
  if (viewerFail) return viewerFail;
  try {
    const found = await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, user.id);
      const currentScope = await resolveWorkspaceScope(user.id, tx);
      assertScopeMayMutate(currentScope);
      const [post] = await tx
        .select({
          id: marketingPosts.id,
          listingId: marketingPosts.listingId,
          template: marketingPosts.template,
        })
        .from(marketingPosts)
        .where(
          and(
            eq(marketingPosts.id, parsed.postId),
            actorRecordPredicate(currentScope, marketingPosts),
          ),
        )
        .limit(1);
      if (!post) return false;
      await recordMarketingEvent({
        tx,
        userId: user.id,
        listingId: post.listingId,
        postId: post.id,
        event: parsed.event,
        template: post.template,
        metadata: parsed.metadata,
      });
      return true;
    });
    return found ? { ok: true } : { ok: false, error: "post_not_found" };
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return { ok: false, error: "viewer_read_only" };
    }
    return { ok: false, error: "save_failed" };
  }
}

export async function dismissMarketingOpportunityAction(args: {
  listingId?: string | null;
  opportunityType: MarketingOpportunityType;
}): Promise<
  | { ok: true }
  | {
      ok: false;
      error:
        | "listing_not_found"
        | "missing_required_field"
        | "viewer_read_only"
        | "unauthorized"
        | "save_failed";
    }
> {
  const parsed = opportunityDismissArgs(args);
  if (!parsed) return { ok: false, error: "missing_required_field" };
  const actor = await resolveActorOrFail();
  if (!actor.ok) return { ok: false, error: actor.error };
  const user = actor.user;
  const viewerFail = await viewerReadOnlyFail();
  if (viewerFail) return viewerFail;
  try {
    const found = await db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, user.id);
      const currentScope = await resolveWorkspaceScope(user.id, tx);
      assertScopeMayMutate(currentScope);
      if (parsed.listingId) {
        const [listing] = await tx
          .select({ id: listings.id })
          .from(listings)
          .where(
            and(
              eq(listings.id, parsed.listingId),
              actorRecordPredicate(currentScope, listings),
            ),
          )
          .limit(1);
        if (!listing) return false;
      }
      await recordMarketingEvent({
        tx,
        userId: user.id,
        listingId: parsed.listingId,
        event: "opportunity_dismissed",
        opportunityType: parsed.opportunityType,
      });
      return true;
    });
    return found ? { ok: true } : { ok: false, error: "listing_not_found" };
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return { ok: false, error: "viewer_read_only" };
    }
    return { ok: false, error: "save_failed" };
  }
}

export async function duplicateMarketingPostAction(args: {
  postId: string;
  requestId: string;
}): Promise<
  | GenerateResult
  | { ok: false; error: "post_not_found" | "missing_required_field" }
> {
  const parsed = duplicateArgs(args);
  if (!parsed) return { ok: false, error: "missing_required_field" };
  const actor = await resolveActorOrFail();
  if (!actor.ok) return { ok: false, error: actor.error };
  const user = actor.user;
  const pkg = await getMarketingPostPackageForAgent(user.id, parsed.postId);
  if (!pkg) return { ok: false, error: "post_not_found" };

  const template = normalizeTemplate(pkg.template);
  if (!template) return { ok: false, error: "invalid_template" };
  const aspects = pkg.assets
    .map((asset) => aspectFromDb(asset.aspect))
    .filter((aspect): aspect is MarketingAspect => Boolean(aspect));
  return generateMarketingPostAction({
    requestId: parsed.requestId,
    listingId: pkg.listingId ?? undefined,
    template,
    aspects,
    templateInputs: normalizeTemplateInputs(pkg.templateInputs) ?? {},
  });
}

/** One-tap post-ready package: story + feed images, caption, and listing copy. */
export async function quickPostAction(input: {
  listingId?: string;
  template: MarketingTemplate;
  templateInputs?: Record<string, string>;
  heroPhotoId?: string;
  imageTreatment?: GenerateMarketingPostInput["imageTreatment"];
  /**
   * Client-held id so Retry re-submits idempotently (F2). Generation is
   * requestId-idempotent: withMarketingGenerationSlot returns the committed
   * package for a repeated (userId, requestId), backed by the
   * marketing_posts_user_request_unique constraint. Falls back to a fresh
   * UUID when absent or malformed.
   */
  requestId?: string;
}): Promise<GenerateResult> {
  return generateMarketingPostAction({
    requestId: normalizeRequestId(input?.requestId) ?? randomUUID(),
    listingId: input.listingId,
    heroPhotoId: input.heroPhotoId,
    template: input.template,
    aspects: [...DEFAULT_POST_ASPECTS],
    templateInputs: input.templateInputs ?? {},
    imageTreatment: input.imageTreatment,
  });
}
