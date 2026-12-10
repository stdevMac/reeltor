'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { ensureUser } from '@/lib/ensure-user';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { isOwnUploadKey } from '@/lib/r2-key-guard';
import { checkUploadedObjectSize } from '@/lib/upload-object-size';
import {
  AgentProfileSlugTakenError,
  getAgentProfileByUserId,
  getQualificationSchema,
  upsertAgentProfile,
  type MarketCode,
} from '@reeltor/listings';
import type { BrandPalette, QualificationQuestionOverride, RentalRequirements } from '@reeltor/db';
import { isClosingTemplate } from '@reeltor/media/closing-templates';
import { phonesMatch, settingsSchema } from './schema';
import { getPairedWorkPhone } from '@/lib/paired-work-phone';
import {
  KnowledgeTooManyError,
  parseAgentKnowledgeForm,
  resolveKnowledgeAllowance,
  settleAgentKnowledge,
} from './_knowledge';

const WORKSPACE_KNOWLEDGE_CAP = 50;

const HEX_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

// The areas chip input posts a JSON array in a hidden field. Parse it
// defensively — a malformed value degrades to no areas rather than a 500.
function parseAreas(raw: FormDataEntryValue | null): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === 'string');
  } catch {
    return [];
  }
}

function pickHex(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return HEX_RE.test(value) ? value : undefined;
}

class InvalidRentalRequirementsError extends Error {}

function parseRentalRequirementsForm(formData: FormData): RentalRequirements | null {
  const num = (name: string, min: number, max: number): number | null => {
    const raw = String(formData.get(name) ?? '').trim().replace(',', '.');
    if (!raw) return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min || n > max) throw new InvalidRentalRequirementsError(name);
    return n;
  };
  const incomeMultiple = num('rentalIncomeMultiple', 1, 10);
  const upfrontMonths = num('rentalUpfrontMonths', 0, 12);
  const guarantees = [
    ...formData.getAll('rentalGuarantees').map((v) => String(v ?? '').trim()),
    ...parseAreas(formData.get('rentalGuaranteesExtra')),
  ].filter(Boolean);
  const deduped = [...new Set(guarantees)];
  const petsRaw = String(formData.get('rentalPets') ?? '');
  const petsAllowed = petsRaw === 'yes' ? true : petsRaw === 'no' ? false : null;
  const otherConditions =
    String(formData.get('rentalOtherConditions') ?? '').trim().slice(0, 500) || null;
  if (
    incomeMultiple === null && upfrontMonths === null && deduped.length === 0 &&
    petsAllowed === null && otherConditions === null
  ) {
    return null;
  }
  return { incomeMultiple, acceptedGuarantees: deduped, upfrontMonths, petsAllowed, otherConditions };
}

export type SettingsActionErrorCode =
  | 'slug_taken'
  | 'invalid_slug'
  | 'invalid_phone'
  | 'invalid_display_name'
  | 'invalid_languages'
  | 'invalid_rental_requirements'
  | 'knowledge_too_many'
  | 'viewer_read_only'
  | 'same_number'
  | 'generic';

// Which settings tab the agent was on when they hit save, so the redirect
// returns them there instead of snapping back to the first tab. Only the
// three form-bearing tabs can submit; anything else falls back to 'profile'.
const FORM_TABS = ['profile', 'credentials', 'brand', 'alquileres', 'conocimiento', 'ai'] as const;
function tabSuffix(formData: FormData): string {
  const raw = String(formData.get('activeTab') ?? '');
  return (FORM_TABS as readonly string[]).includes(raw) ? `&tab=${raw}` : '';
}


/**
 * The AI tab posts one checkbox per registry question (`qualificationEnabled`)
 * plus an optional relabel input per key. We always write the FULL merged list
 * so the stored row is self-describing and an unchecked box is a real `false`,
 * not an absence. Unknown keys can't enter: we iterate the registry, not the
 * form.
 */
function parseQualificationForm(
  formData: FormData,
  market: MarketCode | null,
): QualificationQuestionOverride[] {
  const enabled = new Set(
    formData.getAll('qualificationEnabled').map((v) => String(v ?? '').trim()),
  );
  return getQualificationSchema(market).questions.map((def) => {
    const raw = String(formData.get(`qualificationLabel:${def.key}`) ?? '').trim();
    return {
      key: def.key,
      label: raw.length > 0 ? raw.slice(0, 160) : def.label,
      enabled: enabled.has(def.key),
    };
  });
}

export async function saveAgentProfileAction(
  locale: string,
  formData: FormData,
): Promise<void> {
  const user = await ensureUser();
  const tab = tabSuffix(formData);
  // Read-only (role 'viewer') team members cannot edit the org agent profile.
  // No-op for solo users and manager/agent members. Runs before any parse/write.
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      redirect(`/${locale}/app/settings?error=viewer_read_only${tab}`);
      return;
    }
    throw err;
  }
  const workspaceKnowledgeCap = WORKSPACE_KNOWLEDGE_CAP;
  // Knowledge entries are workspace-scoped for Team: one shared pool across
  // every active member, never one per seat. `maxEntries` is that headroom
  // FLOORED at what this member already has saved, because the form re-posts
  // their whole list on every save — without the floor, a teammate claiming
  // the last of the pool (or a lapsed subscription) would make every future
  // save of ANY setting die on KnowledgeTooManyError. Growth past the
  // workspace cap is still refused. See _knowledge.ts.
  //
  // Pre-flight only: this snapshot rejects an over-cap paste before any work
  // happens, but two teammates saving at once read the same numbers, so the
  // authority is settleAgentKnowledge below, which repeats the identical rule
  // against a count taken inside its own locked transaction.
  const knowledgeAllowance = await resolveKnowledgeAllowance(
    user.id,
    workspaceKnowledgeCap,
  );
  // Unchecked checkboxes post nothing; a checked one posts its value. Treat
  // "field present" as true. The settings form always mounts this input (the
  // profile panel is hidden, not unmounted), so a save always carries a
  // concrete boolean — never undefined — which keeps the agent's choice sticky.
  const webChatAiEnabled = formData.get('webChatAi') != null;
  const voiceRepliesEnabled = formData.get('voiceReplies') != null;
  const interactiveCarouselEnabled = formData.get('interactiveCarousel') != null;
  const voiceReplyDailyCapRaw = String(formData.get('voiceReplyDailyCap') ?? '').trim();
  const voiceReplyDailyCapParsed = voiceReplyDailyCapRaw
    ? Number.parseInt(voiceReplyDailyCapRaw, 10)
    : null;
  const voiceReplyDailyCap =
    voiceReplyDailyCapParsed !== null &&
    Number.isFinite(voiceReplyDailyCapParsed) &&
    voiceReplyDailyCapParsed >= 0 &&
    voiceReplyDailyCapParsed <= 500
      ? voiceReplyDailyCapParsed
      : null;
  // The settings form now submits one "languages" checkbox per checked
  // locale. Older form posts (and any test that still sends languagesCsv)
  // keep working — we just fall back to the CSV string.
  const checkbox = formData
    .getAll('languages')
    .map((v) => String(v ?? '').trim())
    .filter(Boolean);
  const languagesCsv =
    checkbox.length > 0
      ? checkbox.join(',')
      : String(formData.get('languagesCsv') ?? '');

  let parsed: z.infer<typeof settingsSchema>;
  try {
    parsed = settingsSchema.parse({
      slug: formData.get('slug') ?? '',
      displayName: formData.get('displayName') ?? '',
      bio: formData.get('bio') ?? '',
      specialty: formData.get('specialty') ?? '',
      city: formData.get('city') ?? '',
      avatarR2Key: formData.get('avatarR2Key') ?? '',
      personalWhatsappE164: formData.get('personalWhatsappE164') ?? '',
      languagesCsv,
      palettePrimary: formData.get('palettePrimary') ?? '',
      paletteAccent: formData.get('paletteAccent') ?? '',
      paletteBackground: formData.get('paletteBackground') ?? '',
      paletteText: formData.get('paletteText') ?? '',
      closingCardTemplate: formData.get('closingCardTemplate') ?? '',
      licenseNumber: formData.get('licenseNumber') ?? '',
      instagramHandle: formData.get('instagramHandle') ?? '',
      tiktokHandle: formData.get('tiktokHandle') ?? '',
      businessHours: formData.get('businessHours') ?? '',
      timezone: formData.get('timezone') ?? '',
      areasServed: parseAreas(formData.get('areasServed')),
      market: (formData.get('market') as string | null) || null,
      autonomyLevel: (formData.get('autonomyLevel') as string | null) ?? 'auto',
      aiName: formData.get('aiName') ?? '',
      aiTone: formData.get('aiTone') ?? '',
    });
    var rentalRequirements = parseRentalRequirementsForm(formData);
    var agentKnowledge = parseAgentKnowledgeForm(
      formData,
      knowledgeAllowance.maxEntries,
    );
  } catch (err) {
    if (err instanceof KnowledgeTooManyError) {
      redirect(`/${locale}/app/settings?error=knowledge_too_many${tab}`);
      return;
    }
    if (err instanceof InvalidRentalRequirementsError) {
      redirect(`/${locale}/app/settings?error=invalid_rental_requirements${tab}`);
      return;
    }
    const message = (err as z.ZodError).issues[0]?.message ?? '';
    const code: SettingsActionErrorCode =
      message === 'invalid_slug'
        ? 'invalid_slug'
        : message === 'invalid_phone'
          ? 'invalid_phone'
          : message === 'invalid_display_name'
            ? 'invalid_display_name'
            : message === 'invalid_languages'
              ? 'invalid_languages'
              : 'generic';
    redirect(`/${locale}/app/settings?error=${code}${tab}`);
    // redirect() throws NEXT_REDIRECT in production, but a mocked redirect in
    // tests does not — return so we don't fall through into palette parsing
    // with `parsed` still undefined (mirrors the rental-requirements path).
    return;
  }

  const workPhone = await getPairedWorkPhone(user.id);
  const currentProfile = await getAgentProfileByUserId(user.id);
  const newlyMatchesWork =
    parsed.personalWhatsappE164 &&
    phonesMatch(parsed.personalWhatsappE164, workPhone) &&
    !phonesMatch(parsed.personalWhatsappE164, currentProfile?.personalWhatsappE164);
  if (newlyMatchesWork) {
    redirect(`/${locale}/app/settings?error=same_number${tab}`);
    return;
  }

  const palette: BrandPalette = {};
  const primary = pickHex(parsed.palettePrimary);
  const accent = pickHex(parsed.paletteAccent);
  const background = pickHex(parsed.paletteBackground);
  const text = pickHex(parsed.paletteText);
  if (primary) palette.primary = primary;
  if (accent) palette.accent = accent;
  if (background) palette.background = background;
  if (text) palette.text = text;
  const paletteOut = Object.keys(palette).length > 0 ? palette : null;

  // Tenant-isolation: the avatar is served on public surfaces (/u /p /v, OG
  // images) and baked into rendered videos. Reject any avatarR2Key that isn't
  // namespaced to this user's upload directory so an agent can't point their
  // public avatar at another tenant's private object (IDOR). Mirrors the
  // brandLogoR2Key guard in /api/me — see lib/r2-key-guard.ts.
  if (parsed.avatarR2Key && !isOwnUploadKey(user.id, parsed.avatarR2Key)) {
    redirect(`/${locale}/app/settings?error=generic${tab}`);
    // redirect() throws NEXT_REDIRECT in prod but a mocked redirect in tests
    // does not — return so we don't fall through into the persisting upsert.
    return;
  }
  if (parsed.avatarR2Key) {
    const sizeCheck = await checkUploadedObjectSize(parsed.avatarR2Key);
    if (!sizeCheck.ok) {
      redirect(`/${locale}/app/settings?error=generic${tab}`);
      return;
    }
  }

  try {
    await upsertAgentProfile(user.id, {
      slug: parsed.slug,
      displayName: parsed.displayName,
      bio: parsed.bio,
      specialty: parsed.specialty,
      city: parsed.city,
      avatarR2Key: parsed.avatarR2Key,
      // Empty → undefined so upsertAgentProfile skips writing the column and
      // leaves any existing number untouched (same contract as onboarding).
      personalWhatsappE164: parsed.personalWhatsappE164 || undefined,
      languages: parsed.languagesCsv,
      palette: paletteOut,
      closingCardTemplate: isClosingTemplate(parsed.closingCardTemplate)
        ? parsed.closingCardTemplate
        : null,
      licenseNumber: parsed.licenseNumber,
      areasServed: parsed.areasServed,
      instagramHandle: parsed.instagramHandle,
      tiktokHandle: parsed.tiktokHandle,
      businessHours: parsed.businessHours,
      timezone: parsed.timezone,
      market: parsed.market,
      webChatAiEnabled,
      voiceRepliesEnabled,
      voiceReplyDailyCap,
      interactiveCarouselEnabled,
      rentalRequirements,
      // NOT written here. agent_knowledge draws on a WORKSPACE-wide pool, so
      // its write has to serialize with every other member's; this upsert
      // holds only the actor's own workspace-transition lock and could not
      // make that arithmetic sound. `undefined` leaves the column untouched on
      // update (and defaults to NULL on a first insert) — settleAgentKnowledge
      // below is the single writer, under the pool lock. Keeping the rest of
      // the profile HERE is deliberate: a full pool must never stop an agent
      // from saving their palette, timezone, or AI settings.
      agentKnowledge: undefined,
      autonomyLevel: parsed.autonomyLevel,
      aiName: parsed.aiName,
      aiTone: parsed.aiTone,
      qualificationQuestions: parseQualificationForm(formData, parsed.market),
    });
  } catch (err) {
    if (err instanceof AgentProfileSlugTakenError) {
      redirect(`/${locale}/app/settings?error=slug_taken${tab}`);
    }
    redirect(`/${locale}/app/settings?error=generic${tab}`);
  }

  // Knowledge lands last, in its own transaction, because it is the only field
  // whose ceiling is shared with other people: the count that decides it has
  // to be taken under the workspace pool lock, with the row already in place.
  // A rejection here rolls back only the knowledge write — the profile fields
  // above stay saved — and reuses the same error param the pre-flight check
  // uses, so the agent sees one message for one rule.
  try {
    await settleAgentKnowledge({
      userId: user.id,
      workspaceCap: workspaceKnowledgeCap,
      entries: agentKnowledge,
    });
  } catch (err) {
    if (err instanceof KnowledgeTooManyError) {
      redirect(`/${locale}/app/settings?error=knowledge_too_many${tab}`);
      // redirect() throws NEXT_REDIRECT in prod but a mocked redirect in tests
      // does not — return so a rejected save never reports saved=1.
      return;
    }
    redirect(`/${locale}/app/settings?error=generic${tab}`);
    return;
  }

  revalidatePath(`/${locale}/app/settings`);
  redirect(`/${locale}/app/settings?saved=1${tab}`);
}
