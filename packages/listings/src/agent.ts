import { eq, sql } from 'drizzle-orm';
import {
  agentProfile,
  db,
  lockWorkspaceTransition,
  resolveWorkspaceScope,
  WorkspaceMutationViewerError,
  type AgentFocus,
  type AgentKnowledge,
  type QualificationQuestionOverride,
  type AgentProfile,
  type BrandPalette,
  type RentalRequirements,
} from '@reeltor/db';
import type { MarketCode } from './markets';

export interface AgentProfileInput {
  slug: string;
  displayName: string;
  personalWhatsappE164?: string | null;
  bio?: string | null;
  specialty?: string | null;
  city?: string | null;
  avatarR2Key?: string | null;
  languages?: string[];
  palette?: BrandPalette | null;
  // Wave 5b — profile completeness / trust signals.
  licenseNumber?: string | null;
  areasServed?: string[];
  instagramHandle?: string | null;
  tiktokHandle?: string | null;
  businessHours?: string | null;
  timezone?: string | null;
  closingCardTemplate?: string | null;
  market?: MarketCode | null;
  webChatAiEnabled?: boolean;
  /** Opt-in voice-note AI replies (0106). Default false when omitted. */
  voiceRepliesEnabled?: boolean;
  /** Daily cap for voice replies; null means use the product default. */
  voiceReplyDailyCap?: number | null;
  /** Opt-in interactive shortlist carousels (0107). Default false. */
  interactiveCarouselEnabled?: boolean;
  rentalRequirements?: RentalRequirements | null;
  agentKnowledge?: AgentKnowledge | null;
  focus?: AgentFocus | null;
  priceBand?: string | null;
  onboardingListingUrl?: string | null;
  autonomyLevel?: 'auto' | 'suggest';
  /** Named AI (0115). Empty/undefined leaves unnamed; explicit null clears. */
  aiName?: string | null;
  aiTone?: 'warm' | 'direct' | 'formal' | null;
  qualificationQuestions?: QualificationQuestionOverride[] | null;
}

// Curated IANA timezones for the markets Realtor serves. The settings select
// and the service share this list so an invalid/unknown zone is rejected to
// null rather than persisted. Friendly labels are derived in the UI.
export const ALLOWED_TIMEZONES = [
  'America/Argentina/Buenos_Aires',
  'America/Sao_Paulo',
  'America/Santiago',
  'America/Bogota',
  'America/Mexico_City',
  'America/Lima',
  'America/Montevideo',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Phoenix',
  'America/Anchorage',
  'Pacific/Honolulu',
  'America/Tijuana',
  'America/Cancun',
  'America/Manaus',
  'Europe/Madrid',
  'Atlantic/Canary',
  'Europe/London',
  'Asia/Dubai',
  'UTC',
] as const;

const ALLOWED_TZ_SET = new Set<string>(ALLOWED_TIMEZONES);

// A social handle may arrive as "@name", "name", or a pasted profile URL.
// Keep only the handle characters Instagram/TikTok allow.
export function sanitizeHandle(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let h = raw.trim();
  if (!h) return null;
  // Drop a pasted URL prefix (e.g. https://instagram.com/name?x=1 → name).
  const urlMatch = h.match(/(?:tiktok\.com\/@?|instagram\.com\/)([^/?#]+)/i);
  if (urlMatch?.[1]) {
    h = urlMatch[1];
  } else if (/(?:tiktok|instagram)\.com/i.test(h)) {
    // A bare domain or path-less profile URL (e.g. "instagram.com",
    // "www.tiktok.com/") — there's no handle to extract. Stripping the dots
    // would mint a fake handle ("instagramcom") that links nowhere, so reject.
    return null;
  }
  h = h.replace(/^@+/, '').replace(/[^A-Za-z0-9._]/g, '');
  if (!h) return null;
  return h.slice(0, 30);
}

// Trim, drop blanks, dedupe case-insensitively (keeping first spelling),
// cap each entry's length and the total count.
export function sanitizeAreas(raw: string[] | undefined): string[] {
  if (!raw || raw.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    const trimmed = entry.trim().slice(0, 60);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= 20) break;
  }
  return out;
}

function sanitizeTimezone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.trim();
  return ALLOWED_TZ_SET.has(t) ? t : null;
}

export class AgentProfileSlugTakenError extends Error {
  constructor(slug: string) {
    super(`agent profile slug already taken: ${slug}`);
    this.name = 'AgentProfileSlugTakenError';
  }
}

export interface UpsertAgentProfileOptions {
  /**
   * Permit a read-only team member to write THEIR OWN agent_profile row.
   *
   * `agent_profile.user_id` is the actor, so this row is personal — it is not
   * org-scoped content the way a listing or a lead is. Fencing it off from
   * Viewers locks them out of the product entirely: an invited Viewer inherits
   * app access from the org owner but has no profile, and `decideAppGate`
   * redirects every /app route back to the onboarding interview until one
   * exists. Denying the write there makes the interview unfinishable, so the
   * bounce never ends.
   *
   * Opt-in per call rather than dropped outright: only the onboarding intake
   * has this "the actor is minting their own identity" shape. Every other
   * caller (settings save, the legacy onboarding action) edits a profile the
   * team can already see and keeps the fence.
   */
  allowViewerSelfIntake?: boolean;
}

export async function upsertAgentProfile(
  userId: string,
  input: AgentProfileInput,
  options: UpsertAgentProfileOptions = {},
): Promise<AgentProfile> {
  const slug = input.slug.trim().toLowerCase();
  const displayName = input.displayName.trim();
  const phone = input.personalWhatsappE164?.trim() || null;
  if (!slug) throw new Error('slug is required');
  if (!displayName) throw new Error('displayName is required');

  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, userId);
    const scope = await resolveWorkspaceScope(userId, tx);
    if (
      !options.allowViewerSelfIntake &&
      scope.kind === 'organization' &&
      scope.role === 'viewer'
    ) {
      throw new WorkspaceMutationViewerError();
    }

    const [conflict] = await tx
      .select({ userId: agentProfile.userId })
      .from(agentProfile)
      .where(eq(agentProfile.slug, slug));
    if (conflict && conflict.userId !== userId) {
      throw new AgentProfileSlugTakenError(slug);
    }

    // Slug changes are reversible — but old shared URLs would 404 unless we
    // remember where the agent has lived. Capture the previous slug into the
    // history array on every change so /u/<old> can 301 to /u/<new>.
    const [existing] = await tx
      .select({
        slug: agentProfile.slug,
        previousSlugs: agentProfile.previousSlugs,
      })
      .from(agentProfile)
      .where(eq(agentProfile.userId, userId));
    const slugChanged = existing && existing.slug !== slug;

    const now = new Date();
    const baseValues = {
      slug,
      displayName,
      personalWhatsappE164: phone ?? undefined,
      bio: input.bio?.trim() || null,
      specialty: input.specialty?.trim() || null,
      city: input.city?.trim() || null,
      avatarR2Key:
        input.avatarR2Key === undefined ? undefined : input.avatarR2Key || null,
      languages: input.languages ?? [],
      palette: input.palette ?? null,
      // License and business hours are free text rendered on public pages —
      // cap them so a pathological paste can't bloat a row or the layout. The
      // settings inputs enforce the same maxLengths client-side.
      licenseNumber: input.licenseNumber?.trim().slice(0, 60) || null,
      areasServed: sanitizeAreas(input.areasServed),
      instagramHandle: sanitizeHandle(input.instagramHandle),
      tiktokHandle: sanitizeHandle(input.tiktokHandle),
      businessHours: input.businessHours?.trim().slice(0, 120) || null,
      timezone: sanitizeTimezone(input.timezone),
      closingCardTemplate: input.closingCardTemplate ?? null,
      market: input.market !== undefined ? input.market : null,
      webChatAiEnabled: input.webChatAiEnabled ?? true,
      voiceRepliesEnabled: input.voiceRepliesEnabled ?? false,
      voiceReplyDailyCap:
        input.voiceReplyDailyCap === undefined
          ? null
          : input.voiceReplyDailyCap,
      interactiveCarouselEnabled: input.interactiveCarouselEnabled ?? false,
      rentalRequirements:
        input.rentalRequirements !== undefined
          ? input.rentalRequirements
          : null,
      agentKnowledge:
        input.agentKnowledge !== undefined ? input.agentKnowledge : null,
      qualificationQuestions:
        input.qualificationQuestions !== undefined
          ? input.qualificationQuestions
          : null,
      focus: input.focus !== undefined ? input.focus ?? null : null,
      priceBand:
        input.priceBand !== undefined ? input.priceBand?.trim() || null : null,
      onboardingListingUrl:
        input.onboardingListingUrl !== undefined
          ? input.onboardingListingUrl?.trim() || null
          : null,
      autonomyLevel: input.autonomyLevel ?? 'auto',
      // Named AI (0115). Only materialize when the caller passed the field so
      // unrelated profile saves (onboarding without name, etc.) don't wipe it.
      aiName:
        input.aiName === undefined
          ? null
          : input.aiName?.trim().slice(0, 40) || null,
      aiTone: input.aiTone === undefined ? null : input.aiTone ?? null,
      updatedAt: now,
    } as const;

    const insertValues = {
      userId,
      ...baseValues,
      // For brand-new profiles avatarR2Key undefined means "no avatar". Drop
      // it from the insert so the column-default kicks in.
      ...(input.avatarR2Key === undefined ? { avatarR2Key: null } : {}),
    };

    // What the caller says nothing about stays: the interview knows no bio.
    const given = (field: keyof AgentProfileInput & keyof typeof baseValues) =>
      input[field] === undefined ? {} : { [field]: baseValues[field] };
    const updateSet: Record<string, unknown> = {
      slug: baseValues.slug,
      displayName: baseValues.displayName,
      // Only update the personal number when one was explicitly provided.
      // When the caller omits it (onboarding without WhatsApp), leave the
      // existing value untouched so a later save-number action isn't clobbered.
      ...(baseValues.personalWhatsappE164 !== undefined
        ? { personalWhatsappE164: baseValues.personalWhatsappE164 }
        : {}),
      ...given('bio'),
      ...given('specialty'),
      ...given('city'),
      ...given('languages'),
      ...given('palette'),
      ...given('licenseNumber'),
      ...given('areasServed'),
      ...given('instagramHandle'),
      ...given('tiktokHandle'),
      ...given('businessHours'),
      ...given('timezone'),
      ...given('closingCardTemplate'),
      ...given('market'),
      ...(input.webChatAiEnabled !== undefined
        ? { webChatAiEnabled: input.webChatAiEnabled }
        : {}),
      ...(input.voiceRepliesEnabled !== undefined
        ? { voiceRepliesEnabled: input.voiceRepliesEnabled }
        : {}),
      ...(input.voiceReplyDailyCap !== undefined
        ? { voiceReplyDailyCap: input.voiceReplyDailyCap }
        : {}),
      ...(input.interactiveCarouselEnabled !== undefined
        ? { interactiveCarouselEnabled: input.interactiveCarouselEnabled }
        : {}),
      ...(input.rentalRequirements !== undefined
        ? { rentalRequirements: input.rentalRequirements }
        : {}),
      ...(input.agentKnowledge !== undefined
        ? { agentKnowledge: input.agentKnowledge }
        : {}),
      ...(input.qualificationQuestions !== undefined
        ? { qualificationQuestions: input.qualificationQuestions }
        : {}),
      ...(input.focus !== undefined ? { focus: baseValues.focus } : {}),
      ...(input.priceBand !== undefined ? { priceBand: baseValues.priceBand } : {}),
      ...(input.onboardingListingUrl !== undefined
        ? { onboardingListingUrl: baseValues.onboardingListingUrl }
        : {}),
      ...(input.autonomyLevel !== undefined
        ? { autonomyLevel: input.autonomyLevel }
        : {}),
      ...(input.aiName !== undefined ? { aiName: baseValues.aiName } : {}),
      ...(input.aiTone !== undefined ? { aiTone: baseValues.aiTone } : {}),
      updatedAt: baseValues.updatedAt,
    };
    if (baseValues.avatarR2Key !== undefined) {
      updateSet.avatarR2Key = baseValues.avatarR2Key;
    }
    if (slugChanged && existing) {
      updateSet.previousSlugs = sql`array_append(${agentProfile.previousSlugs}, ${existing.slug})`;
    }

    const [row] = await tx
      .insert(agentProfile)
      .values(insertValues)
      .onConflictDoUpdate({
        target: agentProfile.userId,
        set: updateSet,
      })
      .returning();
    if (!row) throw new Error('upsertAgentProfile returned no row');
    return row;
  });
}

export async function getAgentProfileByUserId(
  userId: string,
): Promise<AgentProfile | null> {
  const [row] = await db
    .select()
    .from(agentProfile)
    .where(eq(agentProfile.userId, userId));
  return row ?? null;
}

/**
 * Focused single-column update of the agent's personal WhatsApp number.
 *
 * Unlike upsertAgentProfile — which rewrites the entire profile row — this
 * touches ONLY personal_whatsapp_e164 (+ updatedAt). That lets surfaces like
 * the inline "save number" field on the WhatsApp tab persist just the number
 * without clobbering bio / palette / areas / languages. The caller validates
 * the E.164 shape; the agent_profile CHECK constraint is the backstop.
 *
 * Assumes the profile row already exists (the app gate requires a complete
 * profile before any /app route renders), so a missing row is a no-op UPDATE
 * rather than a partially-formed insert. Returns the number of rows touched so
 * callers can tell "saved" from "no profile to save onto".
 */
export async function updatePersonalWhatsappNumber(
  userId: string,
  personalWhatsappE164: string,
): Promise<number> {
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, userId);
    const scope = await resolveWorkspaceScope(userId, tx);
    if (scope.kind === 'organization' && scope.role === 'viewer') {
      throw new WorkspaceMutationViewerError();
    }
    const updated = await tx
      .update(agentProfile)
      .set({ personalWhatsappE164, updatedAt: new Date() })
      .where(eq(agentProfile.userId, userId))
      .returning({ userId: agentProfile.userId });
    return updated.length;
  });
}
