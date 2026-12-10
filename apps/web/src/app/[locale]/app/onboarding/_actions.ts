'use server';

import { z } from 'zod';
import { resolveActorOrFail } from '@/lib/action-auth';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { seedSilent as seedSampleListingSilent } from '@/lib/sample-listing-seeder';
import {
  AgentProfileSlugTakenError,
  upsertAgentProfile,
} from '@reeltor/listings';

// These regexes mirror the DB CHECK constraints on agent_profile (see
// packages/db/src/schema.ts). They are the SAME constraints surfaced as form
// validation per Track 1 spec: "surface them as form validation, don't loosen
// the DB". If the DB regex ever changes, change it here in lockstep — never
// only here.
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const PHONE_RE = /^\+[1-9][0-9]{6,14}$/;
const ALLOWED_LOCALES = new Set(['es-AR', 'en', 'pt-BR']);

export type OnboardingActionErrorCode =
  | 'invalid_slug'
  | 'invalid_phone'
  | 'invalid_display_name'
  | 'slug_taken'
  // Authority failures. `unauthorized` is a stale session whose user row is
  // gone; `viewer_read_only` is a read-only team member. Both used to escape
  // this action as a raw throw instead of a typed result.
  | 'unauthorized'
  | 'viewer_read_only'
  | 'generic';

const schema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(SLUG_RE, { message: 'invalid_slug' }),
  displayName: z
    .string()
    .trim()
    // Min 2 to match the settings action — a 1-char name persisted here would
    // later be rejected by settings (which renders it as the public H1),
    // locking the user out of saving unrelated profile changes.
    .min(2, { message: 'invalid_display_name' })
    .max(120, { message: 'invalid_display_name' }),
  // personalWhatsappE164 is now OPTIONAL in onboarding — users provide it on
  // the /app/whatsapp pairing page instead. If a value arrives (e.g. from a
  // force-rerun with an existing profile), we still validate it so we don't
  // persist junk — but onboarding completes fine when it's absent.
  personalWhatsappE164: z
    .string()
    .trim()
    .regex(PHONE_RE, { message: 'invalid_phone' })
    .optional()
    .or(z.literal('')),
  languagesCsv: z
    .string()
    .optional()
    .transform((v) =>
      (v ?? '')
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        // Only allow our supported locale codes; silently drop anything else.
        .filter((s) => ALLOWED_LOCALES.has(s)),
    ),
});

export interface OnboardingActionInput {
  slug: string;
  displayName: string;
  /** Optional — collected on the WhatsApp pairing page, not in onboarding. */
  personalWhatsappE164?: string;
  languagesCsv: string;
  /**
   * Onboarding URL locale. Selects localized copy and narration for the
   * canonical Palermo Soho sample. Optional; defaults to English.
   */
  locale?: string;
}

export interface OnboardingActionResult {
  ok: boolean;
  errorCode?: OnboardingActionErrorCode;
  agentProfileId?: string;
  userId?: string;
}

/**
 * Pure handler — does the work without touching Next.js redirect plumbing.
 * Exported for unit/integration tests so they don't need to catch the
 * NEXT_REDIRECT throw.
 */
export async function runOnboarding(
  input: OnboardingActionInput,
): Promise<OnboardingActionResult> {
  const actor = await resolveActorOrFail();
  if (!actor.ok) return { ok: false, errorCode: actor.error };
  const user = actor.user;
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return { ok: false, errorCode: 'viewer_read_only', userId: user.id };
    }
    throw err;
  }
  let parsed: z.infer<typeof schema>;
  try {
    parsed = schema.parse({
      slug: input.slug,
      displayName: input.displayName,
      personalWhatsappE164: input.personalWhatsappE164,
      languagesCsv: input.languagesCsv,
    });
  } catch (err) {
    const message = (err as z.ZodError).issues[0]?.message ?? '';
    const errorCode: OnboardingActionErrorCode =
      message === 'invalid_slug'
        ? 'invalid_slug'
        : message === 'invalid_phone'
          ? 'invalid_phone'
          : message === 'invalid_display_name'
            ? 'invalid_display_name'
            : 'generic';
    return { ok: false, errorCode, userId: user.id };
  }

  try {
    const profile = await upsertAgentProfile(user.id, {
      slug: parsed.slug,
      displayName: parsed.displayName,
      // Pass undefined (not empty string) so upsertAgentProfile knows to skip
      // writing the phone column and leave any existing value untouched.
      personalWhatsappE164: parsed.personalWhatsappE164 || undefined,
      languages: parsed.languagesCsv,
    });
    // Track 06 — day-0 activation: seed one sample listing so the
    // dashboard is never empty. Best-effort + idempotent; a transient
    // failure here must NOT block the user from reaching /app/listings,
    // and re-running onboarding must not create a second sample.
    await seedSampleListingSilent(user.id, input.locale);
    return { ok: true, agentProfileId: profile.id, userId: user.id };
  } catch (err) {
    if (err instanceof AgentProfileSlugTakenError) {
      return { ok: false, errorCode: 'slug_taken', userId: user.id };
    }
    return { ok: false, errorCode: 'generic', userId: user.id };
  }
}
