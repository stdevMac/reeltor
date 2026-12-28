'use server';

import { z } from 'zod';
import { resolveActorOrFail } from '@/lib/action-auth';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { seedSilent as seedSampleListingSilent } from '@/lib/sample-listing-seeder';
import { detectSource } from '@/lib/listing-import';
import {
  upsertAgentProfile,
  AgentProfileSlugTakenError,
  getAgentProfileByUserId,
} from '@reeltor/listings';
import { sourceToMarket } from '@reeltor/scrapers';
import type { AgentFocus } from '@reeltor/db';
import { MARKET_CODES, type MarketCode } from '@reeltor/listings/markets';
import { guessMarket } from '@/lib/market-inference';
import { interviewListingUrlSchema } from './_listing-url';
import { phonesMatch } from '@/app/[locale]/app/settings/schema';
import { getPairedWorkPhone } from '@/lib/paired-work-phone';
import { claimAndEnqueueOnboardingImport } from '@/lib/onboarding-import';
import { getInstanceConfig } from '@/lib/instance-config';

const ALLOWED_LOCALES = new Set(['en', 'es-AR', 'pt-BR']);
const PHONE_RE = /^\+[1-9][0-9]{6,14}$/;

export interface InterviewInput {
  displayName: string;
  focus: AgentFocus;
  specialty?: string;
  city: string;
  /** The country shown to the agent, who could change it. */
  market?: MarketCode;
  languages: string[];
  personalWhatsappE164?: string | null;
  listingUrl?: string;
  locale: string;
  /** Optional assistant name collected in the interview; null keeps it unnamed. */
  aiName?: string;
}

export type InterviewErrorCode =
  | 'invalid_display_name'
  | 'invalid_city'
  | 'invalid_phone'
  | 'invalid_listing_url'
  | 'slug_taken'
  // Authority failures. `unauthorized` is a stale session whose user row is
  // gone. Both used to escape this action as a raw throw instead of a typed
  // result. `viewer_read_only` is no longer RAISED here — the intake is the
  // actor's own profile, and only the org-scoped sample seed is skipped for a
  // viewer — but the code and its string stay so a future org-scoped write in
  // this action has a typed channel instead of falling back to `generic`.
  | 'unauthorized'
  | 'viewer_read_only'
  | 'same_number'
  | 'generic';

export interface InterviewResult {
  ok: boolean;
  errorCode?: InterviewErrorCode;
  importId?: string | null;
}

const schema = z.object({
  displayName: z.string().trim().min(2, { message: 'invalid_display_name' }).max(120, { message: 'invalid_display_name' }),
  focus: z.enum(['buyer_side', 'listing_side', 'both']),
  specialty: z.string().trim().max(120).optional(),
  city: z.string().trim().min(1, { message: 'invalid_city' }).max(120),
  languages: z.array(z.string()).default([]),
  personalWhatsappE164: z.preprocess(
    (value) => (typeof value === 'string' ? value.trim() : ''),
    z.union([z.literal(''), z.string().regex(PHONE_RE, { message: 'invalid_phone' })]),
  ),
  market: z.enum(MARKET_CODES).optional(),
  listingUrl: interviewListingUrlSchema,
  locale: z.string(),
  aiName: z
    .string()
    .trim()
    .max(40)
    .optional()
    .transform((v) => ((v ?? '').length >= 2 ? v! : null)),
});

/** Lowercase, hyphenate, satisfy agent_profile_slug_format (3-64 chars, alnum ends). */
function slugify(name: string): string {
  let s = name
    .toLowerCase()
    .normalize('NFKD')
    // Drop the combining accents NFKD splits off, or "José" becomes "jose-".
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (s.length < 3) s = `${s || 'agent'}-pro`;
  return s.slice(0, 64).replace(/-+$/g, '');
}

/**
 * A rerun of the interview only asks for the city, so it must not wipe the
 * service areas the agent curated in Settings: swap the old city for the new.
 */
function nextAreasServed(
  existing: { city: string | null; areasServed: string[] | null } | null,
  city: string,
): string[] {
  const current = existing?.areasServed ?? [];
  if (current.length > 0 && existing?.city === city) return current;
  return [
    city,
    ...current.filter((area) => area !== existing?.city && area !== city),
  ];
}

function localeLanguage(locale: string): string {
  if (locale.startsWith('es')) return 'es-AR';
  if (locale.startsWith('pt')) return 'pt-BR';
  return 'en';
}

export async function runInterview(input: InterviewInput): Promise<InterviewResult> {
  const actor = await resolveActorOrFail();
  if (!actor.ok) return { ok: false, errorCode: actor.error };
  const user = actor.user;
  // The profile, the funnel event and the slug are the ACTOR'S OWN rows — a
  // read-only team member still needs them to exist or decideAppGate traps them
  // in this interview forever (they inherit access from the org owner but have
  // no agent_profile, so isProfileComplete never flips). Only the sample listing
  // is org-scoped (sample-listing-seeder stamps orgId from the workspace scope),
  // so the viewer denial belongs on that write alone, not on the whole action.
  let viewer = false;
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) viewer = true;
    else throw err;
  }
  let parsed: z.infer<typeof schema>;
  try {
    parsed = schema.parse(input);
  } catch (err) {
    const message = (err as z.ZodError).issues[0]?.message ?? '';
    const errorCode: InterviewErrorCode =
      message === 'invalid_display_name' ? 'invalid_display_name'
      : message === 'invalid_city' ? 'invalid_city'
      : message === 'invalid_phone' ? 'invalid_phone'
      : message === 'invalid_listing_url' ? 'invalid_listing_url'
      : 'generic';
    return { ok: false, errorCode };
  }

  const instance = await getInstanceConfig().catch(() => null);
  const whatsappEnabled = instance
    ? instance.capabilities.messaging.whatsapp !== 'disabled'
    : false;
  const personalWhatsappE164 = parsed.personalWhatsappE164 || null;
  if (whatsappEnabled && !personalWhatsappE164) {
    return { ok: false, errorCode: 'invalid_phone' };
  }

  if (personalWhatsappE164) {
    const workPhone = await getPairedWorkPhone(user.id);
    if (phonesMatch(personalWhatsappE164, workPhone)) {
      return { ok: false, errorCode: 'same_number' };
    }
  }

  // Languages: keep only supported codes; default to the market language.
  const languages = parsed.languages.filter((l) => ALLOWED_LOCALES.has(l));
  if (languages.length === 0) languages.push(localeLanguage(parsed.locale));

  // The one the agent saw and could change. Only a caller that sends none gets
  // a guess: the pasted listing's site, else the city, else the page language.
  let market: MarketCode = parsed.market ?? guessMarket(parsed.city, parsed.locale);
  const url = parsed.listingUrl || undefined;
  if (url && !parsed.market) {
    const detected = await detectSource(url);
    if (detected) {
      const fromSource = sourceToMarket(detected.source, url);
      if (fromSource) market = fromSource;
    }
  }

  // Slug: pinned forever once set. The public /u/<slug> URL is canonical;
  // previousSlugs redirects only soften a move and must not be relied on.
  // Only a brand-new profile derives its slug from the display name.
  const existing = await getAgentProfileByUserId(user.id);
  const baseSlug = existing?.slug ?? slugify(parsed.displayName);
  const profileArgs = {
    displayName: parsed.displayName,
    languages,
    personalWhatsappE164,
    city: parsed.city,
    specialty: parsed.specialty || null,
    focus: parsed.focus,
    market,
    areasServed: nextAreasServed(existing, parsed.city),
    onboardingListingUrl: url ?? null,
    aiName: parsed.aiName,
  };

  // upsertAgentProfile carries its own Viewer fence, and it is the same
  // misplaced guard: agent_profile.user_id IS the actor, so this row is
  // personal. Opt out of it explicitly here — narrowing assertNotViewer above
  // without this leaves the write throwing and the Viewer still trapped, only
  // now with an untyped `generic` instead of the code that named the cause.
  const selfIntake = { allowViewerSelfIntake: true } as const;
  try {
    try {
      await upsertAgentProfile(user.id, { slug: baseSlug, ...profileArgs }, selfIntake);
    } catch (err) {
      // Collision suffix only applies to brand-new profiles: an existing
      // profile reuses its own slug, which cannot collide with itself.
      if (!existing && err instanceof AgentProfileSlugTakenError) {
        const suffixed = `${baseSlug.slice(0, 57)}-${user.id.slice(0, 6)}`;
        await upsertAgentProfile(user.id, { slug: suffixed, ...profileArgs }, selfIntake);
      } else {
        throw err;
      }
    }
  } catch (err) {
    if (err instanceof AgentProfileSlugTakenError) return { ok: false, errorCode: 'slug_taken' };
    return { ok: false, errorCode: 'generic' };
  }

  // Best-effort: never block on these. The sample listing is the one org-scoped
  // write in this action, so it is the one a viewer must not perform.
  if (!viewer) await seedSampleListingSilent(user.id, parsed.locale);
  let importId: string | null = null;
  if (url && !viewer) {
    try {
      const importResult = await claimAndEnqueueOnboardingImport(user.id);
      if (importResult?.importId) {
        importId = importResult.importId;
      }
    } catch (err) {
      console.error('[interview] onboarding import claim failed', err);
    }
  }
  return importId ? { ok: true, importId } : { ok: true };
}

/** Server action invoked from the client component. */
export async function completeInterview(input: InterviewInput): Promise<InterviewResult> {
  return runInterview(input);
}
