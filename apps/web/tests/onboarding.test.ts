import { beforeEach, describe, expect, it, vi } from 'vitest';

// Lock env BEFORE importing modules that read it.
process.env.DATABASE_URL ??=
  'postgres://reeltor:reeltor@localhost:5433/reeltor';
process.env.AUTH_SECRET ??= 'test-secret-at-least-32-characters-long';
process.env.STRIPE_SECRET_KEY ??= 'sk_test_placeholder';
process.env.STRIPE_WEBHOOK_SECRET ??= 'whsec_placeholder';
process.env.STRIPE_PRICE_SOLO_MONTHLY ??= 'price_solo_monthly_test';
process.env.STRIPE_PRICE_SOLO_ANNUAL ??= 'price_solo_annual_test';
process.env.STRIPE_PRICE_PRO_MONTHLY ??= 'price_pro_monthly_test';
process.env.STRIPE_PRICE_PRO_ANNUAL ??= 'price_pro_annual_test';
process.env.STRIPE_PRICE_TOPUP_VIDEO_SMALL ??= 'price_topup_video_small_test';
process.env.STRIPE_PRICE_TOPUP_VIDEO_MEDIUM ??= 'price_topup_video_medium_test';
process.env.STRIPE_PRICE_TOPUP_VIDEO_LARGE ??= 'price_topup_video_large_test';
process.env.STRIPE_PRICE_TOPUP_IMAGE_SMALL ??= 'price_topup_image_small_test';
process.env.STRIPE_PRICE_TOPUP_IMAGE_MEDIUM ??= 'price_topup_image_medium_test';
process.env.STRIPE_PRICE_TOPUP_IMAGE_LARGE ??= 'price_topup_image_large_test';
process.env.STRIPE_PRICE_TOPUP_CONV_SMALL ??= 'price_topup_conv_small_test';
process.env.STRIPE_PRICE_TOPUP_CONV_MEDIUM ??= 'price_topup_conv_medium_test';
process.env.STRIPE_PRICE_TOPUP_CONV_LARGE ??= 'price_topup_conv_large_test';
process.env.REDIS_URL ??= 'redis://localhost:6379';

import { eq } from 'drizzle-orm';
import {
  agentProfile,
  db,
  leads,
  matchScores,
  listings,
  conversations,
  messages,
  users,
} from '@reeltor/db';

// Stub ensureUser before importing the action — the action calls it and the
// real implementation calls Auth.js's `auth()` which requires a Next.js
// request context we don't have in vitest.
const ensureUserStub = vi.fn();
vi.mock('@/lib/ensure-user', () => ({
  ensureUser: () => ensureUserStub(),
  DEV_BYPASS_ACTIVE: false,
}));

import { runOnboarding } from '../src/app/[locale]/app/onboarding/_actions';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function freshUserId(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({
      email: `${rnd()}@onboard-test.local`,
    })
    .returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}

async function profileCount(userId: string): Promise<number> {
  const rows = await db
    .select()
    .from(agentProfile)
    .where(eq(agentProfile.userId, userId));
  return rows.length;
}

describe('onboarding action', () => {
  beforeEach(async () => {
    // Order matters: scrub everything that FKs to users before nuking users
    // themselves. Other test suites scrub only the rows they care about — we
    // do the same here to avoid stepping on the shared DB.
    await db.delete(matchScores);
    await db.delete(leads);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(listings);
    await db.delete(agentProfile);
    // Only delete users we created in this suite (identified by our
    // clerk_id prefix). Stripe-webhook tests wipe more aggressively.
    ensureUserStub.mockReset();
  });

  it('creates exactly one agent_profile row tied to the right users.id', async () => {
    const userId = await freshUserId();
    ensureUserStub.mockResolvedValue({ id: userId, email: 'x' });

    const result = await runOnboarding({
      slug: `slug-${rnd()}`.slice(0, 30),
      displayName: 'Camila R.',
      // personalWhatsappE164 is now optional — omit it to verify onboarding
      // completes without it (number is collected on the WhatsApp pairing page).
      languagesCsv: 'es-AR, en',
    });

    expect(result.ok).toBe(true);
    expect(result.userId).toBe(userId);
    expect(result.agentProfileId).toBeTypeOf('string');

    // Exactly one agent_profile row exists for this user.
    expect(await profileCount(userId)).toBe(1);

    const [row] = await db
      .select()
      .from(agentProfile)
      .where(eq(agentProfile.userId, userId));
    expect(row?.displayName).toBe('Camila R.');
    // personalWhatsappE164 is nullable now — omitted during onboarding.
    expect(row?.personalWhatsappE164).toBeNull();
    expect(row?.languages).toEqual(['es-AR', 'en']);
  });

  it('upsert idempotency — second call with same slug for same user updates, does not create a second row', async () => {
    const userId = await freshUserId();
    ensureUserStub.mockResolvedValue({ id: userId, email: 'x' });
    const slug = `idem-${rnd()}`.slice(0, 30);

    await runOnboarding({
      slug,
      displayName: 'First',
      languagesCsv: 'en',
    });
    await runOnboarding({
      slug,
      displayName: 'Second',
      languagesCsv: 'en',
    });

    expect(await profileCount(userId)).toBe(1);
    const [row] = await db
      .select()
      .from(agentProfile)
      .where(eq(agentProfile.userId, userId));
    expect(row?.displayName).toBe('Second');
  });

  it('rejects invalid slug with errorCode=invalid_slug and writes no row', async () => {
    const userId = await freshUserId();
    ensureUserStub.mockResolvedValue({ id: userId, email: 'x' });

    const result = await runOnboarding({
      slug: 'Bad SLUG!',
      displayName: 'Camila',
      languagesCsv: 'en',
    });

    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('invalid_slug');
    expect(await profileCount(userId)).toBe(0);
  });

  it('succeeds without a phone number — personalWhatsappE164 is now optional in onboarding', async () => {
    // WhatsApp number is now collected on the /app/whatsapp pairing page.
    // Onboarding must complete successfully when the field is absent.
    const userId = await freshUserId();
    ensureUserStub.mockResolvedValue({ id: userId, email: 'x' });

    const result = await runOnboarding({
      slug: `phone-${rnd()}`.slice(0, 30),
      displayName: 'Camila',
      languagesCsv: 'en',
    });

    expect(result.ok).toBe(true);
    expect(await profileCount(userId)).toBe(1);

    const [row] = await db
      .select()
      .from(agentProfile)
      .where(eq(agentProfile.userId, userId));
    expect(row?.personalWhatsappE164).toBeNull();
  });

  it('validates phone format when a number IS provided (backward compat)', async () => {
    // If somehow a non-E164 number arrives (e.g. force-rerun with old data),
    // the action still rejects it rather than persisting junk.
    const userId = await freshUserId();
    ensureUserStub.mockResolvedValue({ id: userId, email: 'x' });

    const result = await runOnboarding({
      slug: `phone-fmt-${rnd()}`.slice(0, 30),
      displayName: 'Camila',
      personalWhatsappE164: '5491133334444', // missing leading +
      languagesCsv: 'en',
    });

    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('invalid_phone');
    expect(await profileCount(userId)).toBe(0);
  });

  it('rejects a 1-character displayName with errorCode=invalid_display_name and writes no row', async () => {
    // Matches the settings action's .min(2): a single-char name must never
    // persist, since settings would later reject it and lock the user out of
    // saving unrelated profile changes.
    const userId = await freshUserId();
    ensureUserStub.mockResolvedValue({ id: userId, email: 'x' });

    const result = await runOnboarding({
      slug: `short-${rnd()}`.slice(0, 30),
      displayName: 'J',
      languagesCsv: 'en',
    });

    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('invalid_display_name');
    expect(await profileCount(userId)).toBe(0);
  });

  it('returns slug_taken when another user already owns the slug', async () => {
    const owner = await freshUserId();
    const other = await freshUserId();
    const slug = `taken-${rnd()}`.slice(0, 30);

    ensureUserStub.mockResolvedValue({ id: owner, email: 'x' });
    const first = await runOnboarding({
      slug,
      displayName: 'Owner',
      languagesCsv: 'en',
    });
    expect(first.ok).toBe(true);

    ensureUserStub.mockResolvedValue({ id: other, email: 'y' });
    const second = await runOnboarding({
      slug,
      displayName: 'Other',
      languagesCsv: 'en',
    });
    expect(second.ok).toBe(false);
    expect(second.errorCode).toBe('slug_taken');
    expect(await profileCount(other)).toBe(0);
  });
});
