import { z } from 'zod';
import { ALLOWED_TIMEZONES } from '@reeltor/listings';

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const PHONE_RE = /^\+[1-9][0-9]{6,14}$/;

export const timezoneSchema = z.enum(ALLOWED_TIMEZONES);

/**
 * H7 / sameNumberMode: digit-only form of an E.164, display number, or WA JID.
 * Mirrors wa-runner's e164ToJid digit extraction so web guards agree with the
 * escalation router on "are these the same phone?".
 */
export function phoneDigits(value: string): string {
  return value.replace(/\D/g, '');
}

/**
 * True when both sides resolve to the same phone digits. Empty/null either side
 * is never a match (unset personal number is a different problem — preflight).
 */
export function phonesMatch(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a?.trim() || !b?.trim()) return false;
  const da = phoneDigits(a);
  const db = phoneDigits(b);
  return da.length > 0 && da === db;
}

export const settingsSchema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(SLUG_RE, { message: 'invalid_slug' }),
  // H2: enforce ≥2 chars on the server so a stray single-character save
  // (or a Vitest fixture with displayName "A") can't sneak through and
  // render as the public H1.
  displayName: z
    .string()
    .trim()
    .min(2, { message: 'invalid_display_name' })
    .max(120, { message: 'invalid_display_name' }),
  bio: z
    .string()
    .max(500)
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : null)),
  specialty: z
    .string()
    .max(120)
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : null)),
  city: z
    .string()
    .max(120)
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : null)),
  avatarR2Key: z
    .string()
    .max(300)
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : null)),
  // personalWhatsappE164 is OPTIONAL here, mirroring onboarding/_actions.ts.
  // Profile completeness (lib/profile-gate.ts) does not require it, so agents
  // who somehow lack one can still save unrelated settings. Go-live still
  // treats personal WhatsApp as required for hand-offs (interview, checkout
  // wedge, and WhatsApp UI preflight). An empty string is accepted
  // (→ undefined in the action so upsertAgentProfile leaves the column
  // untouched); a NON-empty value is still validated against PHONE_RE.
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
        .filter(Boolean),
    )
    // At least one response language is mandatory: an empty set makes the
    // profile fail isProfileComplete() and would lock the user out of the app
    // (see lib/profile-gate.ts), and it silently breaks the AI's reply-language
    // promise. The form preselects the viewer's locale, so this only fires when
    // the user deliberately unchecks everything.
    .refine((arr) => arr.length >= 1, { message: 'invalid_languages' }),
  palettePrimary: z.string().trim().optional(),
  paletteAccent: z.string().trim().optional(),
  paletteBackground: z.string().trim().optional(),
  paletteText: z.string().trim().optional(),
  closingCardTemplate: z.string().trim().optional(),
  // Wave 5b — trust-signal fields. These are sanitized again in
  // upsertAgentProfile (handle stripping, area dedupe, timezone allow-list),
  // so here we only coerce shape + empty-to-null.
  licenseNumber: z
    .string()
    .max(60)
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : null)),
  instagramHandle: z
    .string()
    .max(120)
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : null)),
  tiktokHandle: z
    .string()
    .max(120)
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : null)),
  businessHours: z
    .string()
    .max(120)
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : null)),
  timezone: z
    .string()
    .max(60)
    .optional()
    .transform((v, ctx) => {
      const value = v?.trim();
      if (!value) return null;
      const parsed = timezoneSchema.safeParse(value);
      if (!parsed.success) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'invalid_timezone' });
        return z.NEVER;
      }
      return parsed.data;
    }),
  areasServed: z.array(z.string()).optional().default([]),
  market: z
    .enum(['AR', 'BR', 'UAE', 'US', 'MX', 'ES', 'UK'] as const)
    .nullable()
    .optional()
    .transform((v) => v ?? null),
  // Lane A autonomy: 'auto' sends AI replies straight to the buyer (today's
  // default), 'suggest' drafts them to the agent's personal WhatsApp for an OK.
  // The runtime is already built (wa-runner engine `draft` branch); this is the
  // form field that exposes it. Unknown values degrade to 'auto' so a stale
  // form post can never silently turn autonomy OFF.
  autonomyLevel: z
    .enum(['auto', 'suggest'])
    .catch('auto')
    .default('auto'),
  // Named AI (0115). 2-40 chars matches the agent_profile_ai_name_len CHECK;
  // an empty/whitespace value nulls the column (unnamed assistant).
  aiName: z
    .string()
    .max(40)
    .optional()
    .transform((v) => {
      const t = v?.trim() ?? '';
      return t.length >= 2 ? t : null;
    }),
  aiTone: z
    .string()
    .optional()
    .transform((v) => {
      const t = v?.trim() ?? '';
      return t === 'warm' || t === 'direct' || t === 'formal' ? t : null;
    }),
});

/**
 * Settings-schema factory that rejects a personal WhatsApp equal to the
 * connected business number. Callers that know the business display number
 * (settings action, after loading whatsappSessions) should parse with this
 * instead of the bare `settingsSchema` so H7 cannot slip in via Settings.
 *
 * Error message code: `same_number` — map it in the action error switch.
 */
export function withPersonalDistinctFromBusiness(
  businessPhone: string | null | undefined,
) {
  return settingsSchema.superRefine((data, ctx) => {
    const personal = data.personalWhatsappE164;
    if (!personal || !businessPhone) return;
    if (phonesMatch(personal, businessPhone)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'same_number',
        path: ['personalWhatsappE164'],
      });
    }
  });
}
