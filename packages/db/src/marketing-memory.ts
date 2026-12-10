import { eq } from "drizzle-orm";
import { db } from "./client";
import {
  actorRecordPredicate,
  lockWorkspaceTransition,
  resolveWorkspaceScope,
  workspaceOrgId,
  type WorkspaceScopeExecutor,
} from "./workspace-scope";
import {
  marketingBrandMemory,
  marketingEvents,
  marketingPosts,
  listings,
  type MarketingBrandMemory,
  type MarketingEvent,
} from "./schema";
import { WorkspaceMutationViewerError } from "./workspace-mutation-fence";

export type MarketingEventName =
  | "post_generated"
  | "caption_updated"
  | "caption_regenerated"
  | "post_published"
  | "post_archived"
  | "asset_downloaded"
  | "campaign_downloaded"
  | "caption_copied"
  | "copy_copied"
  | "share_started"
  | "variant_selected"
  | "listing_price_changed"
  | "opportunity_dismissed";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type DbLike = typeof db | Transaction;

export interface UpsertMarketingBrandMemoryInput {
  userId: string;
  voiceSummary?: string | null;
  preferredCtas?: string[];
  preferredHashtags?: string[];
  bannedPhrases?: string[];
  successfulPhrases?: string[];
  metadata?: Record<string, unknown>;
  lastGeneratedAt?: Date | null;
  lastEditedAt?: Date | null;
}

export interface RecordMarketingEventInput {
  userId: string;
  listingId?: string | null;
  postId?: string | null;
  event: MarketingEventName;
  opportunityType?: string | null;
  template?: string | null;
  metadata?: Record<string, unknown>;
  tx?: Transaction;
}

function cleanString(value: string): string | null {
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 240) : null;
}

function cleanList(values: string[] | undefined, max = 20): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values ?? []) {
    const cleaned = cleanString(value);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= max) break;
  }
  return out;
}

function mergeUnique(
  existing: string[] | null | undefined,
  incoming: string[] | undefined,
  max = 20,
): string[] {
  return cleanList([...(existing ?? []), ...(incoming ?? [])], max);
}

function stringArrayFromMetadata(
  metadata: Record<string, unknown> | undefined,
  key: string,
): string[] {
  const value = metadata?.[key];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function captionPhraseFromMetadata(
  metadata: Record<string, unknown> | undefined,
): string[] {
  const caption = metadata?.caption;
  if (typeof caption !== "string") return [];
  const firstLine = caption
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean);
  const cleaned = firstLine ? cleanString(firstLine) : null;
  return cleaned ? [cleaned] : [];
}

function metadataRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function countMapFromMetadata(
  metadata: Record<string, unknown> | null | undefined,
  key: string,
): Record<string, number> {
  const record = metadataRecord(metadata?.[key]);
  const out: Record<string, number> = {};
  for (const [name, value] of Object.entries(record)) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      out[name] = value;
    }
  }
  return out;
}

function incrementCount(
  counts: Record<string, number>,
  value: string | null,
): Record<string, number> {
  if (!value) return counts;
  return { ...counts, [value]: (counts[value] ?? 0) + 1 };
}

function topCountValue(counts: Record<string, number>): string | null {
  return (
    Object.entries(counts).sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    )[0]?.[0] ?? null
  );
}

function variantSelectionMemoryMetadata(
  existing: MarketingBrandMemory | null,
  metadata: Record<string, unknown>,
): Record<string, unknown> | null {
  const visualStyle = cleanString(
    typeof metadata.visualStyle === "string" ? metadata.visualStyle : "",
  );
  const angle = cleanString(
    typeof metadata.angle === "string" ? metadata.angle : "",
  );
  const variantId = cleanString(
    typeof metadata.variantId === "string" ? metadata.variantId : "",
  );

  const preferredVisualStyles = incrementCount(
    countMapFromMetadata(existing?.metadata, "preferredVisualStyles"),
    visualStyle,
  );
  const preferredCreativeAngles = incrementCount(
    countMapFromMetadata(existing?.metadata, "preferredCreativeAngles"),
    angle,
  );
  const preferredVariantIds = incrementCount(
    countMapFromMetadata(existing?.metadata, "preferredVariantIds"),
    variantId,
  );

  const out: Record<string, unknown> = {};
  if (Object.keys(preferredVisualStyles).length > 0) {
    out.preferredVisualStyles = preferredVisualStyles;
    out.topVisualStyle = topCountValue(preferredVisualStyles);
  }
  if (Object.keys(preferredCreativeAngles).length > 0) {
    out.preferredCreativeAngles = preferredCreativeAngles;
    out.topCreativeAngle = topCountValue(preferredCreativeAngles);
  }
  if (Object.keys(preferredVariantIds).length > 0) {
    out.preferredVariantIds = preferredVariantIds;
    out.topVariantId = topCountValue(preferredVariantIds);
  }

  return Object.keys(out).length > 0 ? out : null;
}

async function existingMemory(
  userId: string,
  client: DbLike = db,
): Promise<MarketingBrandMemory | null> {
  const scope = await resolveWorkspaceScope(
    userId,
    client as WorkspaceScopeExecutor,
  );
  const [row] = await client
    .select()
    .from(marketingBrandMemory)
    .where(actorRecordPredicate(scope, marketingBrandMemory))
    .limit(1);
  return row ?? null;
}

export async function getMarketingBrandMemory(
  userId: string,
): Promise<MarketingBrandMemory | null> {
  return existingMemory(userId);
}

export async function upsertMarketingBrandMemory(
  input: UpsertMarketingBrandMemoryInput,
  client?: Transaction,
): Promise<MarketingBrandMemory> {
  if (!client) {
    return db.transaction((tx) => upsertMarketingBrandMemory(input, tx));
  }
  await lockWorkspaceTransition(client, input.userId);
  const scope = await resolveWorkspaceScope(input.userId, client);
  if (scope.kind === "organization" && scope.role === "viewer") {
    throw new WorkspaceMutationViewerError();
  }
  const existing = await existingMemory(input.userId, client);
  const now = new Date();
  const next = {
    voiceSummary:
      input.voiceSummary === undefined
        ? (existing?.voiceSummary ?? null)
        : (cleanString(input.voiceSummary ?? "") ?? null),
    preferredCtas: mergeUnique(existing?.preferredCtas, input.preferredCtas),
    preferredHashtags: mergeUnique(
      existing?.preferredHashtags,
      input.preferredHashtags,
    ),
    bannedPhrases: mergeUnique(existing?.bannedPhrases, input.bannedPhrases),
    successfulPhrases: mergeUnique(
      existing?.successfulPhrases,
      input.successfulPhrases,
      12,
    ),
    metadata: { ...(existing?.metadata ?? {}), ...(input.metadata ?? {}) },
    lastGeneratedAt:
      input.lastGeneratedAt === undefined
        ? (existing?.lastGeneratedAt ?? null)
        : input.lastGeneratedAt,
    lastEditedAt:
      input.lastEditedAt === undefined
        ? (existing?.lastEditedAt ?? null)
        : input.lastEditedAt,
    updatedAt: now,
  };

  if (existing) {
    const [row] = await client
      .update(marketingBrandMemory)
      .set(next)
      .where(actorRecordPredicate(scope, marketingBrandMemory))
      .returning();
    return row!;
  }

  const [row] = await client
    .insert(marketingBrandMemory)
    .values({ userId: input.userId, orgId: workspaceOrgId(scope), ...next })
    .returning();
  return row!;
}

export async function recordMarketingEvent(
  input: RecordMarketingEventInput,
): Promise<MarketingEvent> {
  if (!input.tx) {
    return db.transaction((tx) => recordMarketingEvent({ ...input, tx }));
  }
  const client = input.tx;
  await lockWorkspaceTransition(client, input.userId);
  const metadata = input.metadata ?? {};
  const scope = await resolveWorkspaceScope(input.userId, client);
  if (scope.kind === "organization" && scope.role === "viewer") {
    throw new WorkspaceMutationViewerError();
  }
  let orgId = workspaceOrgId(scope);
  if (input.postId) {
    const [post] = await client
      .select({ orgId: marketingPosts.orgId, userId: marketingPosts.userId })
      .from(marketingPosts)
      .where(eq(marketingPosts.id, input.postId))
      .limit(1);
    if (!post || post.userId !== input.userId)
      throw new Error("marketing post not owned by actor");
    orgId = post.orgId;
  } else if (input.listingId) {
    const [listing] = await client
      .select({ orgId: listings.orgId, userId: listings.userId })
      .from(listings)
      .where(eq(listings.id, input.listingId))
      .limit(1);
    if (!listing || listing.userId !== input.userId)
      throw new Error("listing not owned by actor");
    orgId = listing.orgId;
  }
  const [event] = await client
    .insert(marketingEvents)
    .values({
      userId: input.userId,
      orgId,
      listingId: input.listingId ?? null,
      postId: input.postId ?? null,
      event: input.event,
      opportunityType: input.opportunityType ?? null,
      template: input.template ?? null,
      metadata,
    })
    .returning();

  if (
    input.event === "post_generated" ||
    input.event === "caption_updated" ||
    input.event === "caption_regenerated" ||
    input.event === "post_published"
  ) {
    const now = new Date();
    await upsertMarketingBrandMemory(
      {
        userId: input.userId,
        preferredCtas: stringArrayFromMetadata(metadata, "ctas"),
        preferredHashtags: stringArrayFromMetadata(metadata, "hashtags"),
        successfulPhrases: captionPhraseFromMetadata(metadata),
        lastGeneratedAt: input.event === "post_generated" ? now : undefined,
        lastEditedAt:
          input.event === "caption_updated" ||
          input.event === "caption_regenerated"
            ? now
            : undefined,
      },
      client,
    );
  }

  if (input.event === "variant_selected") {
    const variantMetadata = variantSelectionMemoryMetadata(
      await existingMemory(input.userId, client),
      metadata,
    );
    if (variantMetadata) {
      await upsertMarketingBrandMemory(
        {
          userId: input.userId,
          metadata: variantMetadata,
        },
        client,
      );
    }
  }

  return event!;
}

function stringMetadataValue(
  metadata: Record<string, unknown>,
  key: string,
): string | null {
  const value = metadata[key];
  return typeof value === "string" && value.trim() ? value : null;
}

export function marketingMemoryPromptContext(
  memory: MarketingBrandMemory | null | undefined,
): string {
  if (!memory) return "";
  const lines = [
    "Brand memory:",
    memory.voiceSummary && `Voice: ${memory.voiceSummary}`,
    memory.preferredCtas.length &&
      `Preferred CTAs: ${memory.preferredCtas.join(", ")}`,
    memory.preferredHashtags.length &&
      `Preferred hashtags: ${memory.preferredHashtags.join(", ")}`,
    stringMetadataValue(memory.metadata, "topVisualStyle") &&
      `Preferred visual style: ${stringMetadataValue(
        memory.metadata,
        "topVisualStyle",
      )}`,
    stringMetadataValue(memory.metadata, "topCreativeAngle") &&
      `Preferred creative angle: ${stringMetadataValue(
        memory.metadata,
        "topCreativeAngle",
      )}`,
    memory.bannedPhrases.length && `Avoid: ${memory.bannedPhrases.join(", ")}`,
    memory.successfulPhrases.length &&
      `Works well: ${memory.successfulPhrases.join(" | ")}`,
  ].filter(Boolean);
  return lines.length > 1 ? lines.join("\n") : "";
}
