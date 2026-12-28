/**
 * Unit tests for `getActivationState` — the helper that drives the
 * dashboard activation checklist (Wave 5a).
 *
 * Covers the four scenarios from the spec:
 *   1. Freshly-onboarded user → only `profile` is true.
 *   2. Sample listing only → `listing` stays false (sample doesn't count).
 *   3. Profile + non-sample *active* listing + paired WA → `complete` is true.
 *      Draft-only inventory does not count (AI only sees status='active').
 *   4. WA session present but disconnected → `whatsapp` is false again.
 *
 * Pairing semantics mirror `isWhatsappPaired`: a row is considered paired
 * only when `workJid` is set, `lastConnectedAt` is non-null, and
 * `lastDisconnectReason` is empty.
 */
import { describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  agentProfile,
  db,
  listings,
  users,
  videos,
  whatsappSessions,
  type User,
} from '@reeltor/db';
import { getActivationState } from '@/lib/activation';

vi.stubEnv('WA_TRANSPORT', 'evolution');
vi.stubEnv('EVOLUTION_API_URL', 'http://evolution.test');
vi.stubEnv('EVOLUTION_API_KEY', 'k');

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedUser(): Promise<User> {
  const [u] = await db
    .insert(users)
    .values({
      email: `activation-${rnd()}@test.local`,
    })
    .returning();
  if (!u) throw new Error('seed user failed');
  return u;
}

async function seedProfile(
  userId: string,
  opts: { personalWhatsappE164?: string | null } = {},
): Promise<void> {
  await db.insert(agentProfile).values({
    userId,
    slug: `agent-${rnd()}`,
    displayName: 'Test Agent',
    personalWhatsappE164: Object.hasOwn(opts, 'personalWhatsappE164')
      ? opts.personalWhatsappE164
      : '+15555550100',
  });
}

describe('getActivationState', () => {
  it('returns profile-only for a freshly-onboarded user', async () => {
    const user = await seedUser();
    await seedProfile(user.id);

    const state = await getActivationState(user.id);
    expect(state).toEqual({
      profile: true,
      personalWhatsapp: true,
      listing: false,
      firstVideo: false,
      workWhatsapp: false,
      sameNumber: false,
      latestListingId: null,
      complete: false,
    });
  });

  it('tracks the personal WhatsApp number separately from the work connection', async () => {
    const user = await seedUser();
    await seedProfile(user.id, { personalWhatsappE164: null });

    const state = await getActivationState(user.id);
    expect(state.profile).toBe(true);
    expect(state.personalWhatsapp).toBe(false);
    expect(state.workWhatsapp).toBe(false);
    expect(state.complete).toBe(false);
  });

  it('treats the auto-seeded sample listing as NOT counting', async () => {
    const user = await seedUser();
    await seedProfile(user.id);
    await db.insert(listings).values({
      userId: user.id,
      slug: `sample-${rnd()}`,
      addressFull: 'Sample address',
      isSample: true,
    });

    const state = await getActivationState(user.id);
    expect(state.listing).toBe(false);
  });

  it('treats a draft-only non-sample listing as NOT counting (AI needs active)', async () => {
    const user = await seedUser();
    await seedProfile(user.id);
    await db.insert(listings).values({
      userId: user.id,
      slug: `draft-${rnd()}`,
      addressFull: '99 Draft Ave',
      isSample: false,
      status: 'draft',
    });
    await db.insert(whatsappSessions).values({
      userId: user.id,
      workJid: `${rnd()}@s.whatsapp.net`,
      lastConnectedAt: new Date(),
      lastDisconnectReason: null,
    });

    const state = await getActivationState(user.id);
    expect(state.listing).toBe(false);
    expect(state.complete).toBe(false);
  });

  it('returns complete when profile + personal WhatsApp + active listing + work WA exist, without a video', async () => {
    const user = await seedUser();
    await seedProfile(user.id);
    const [listing] = await db.insert(listings).values({
      userId: user.id,
      slug: `real-${rnd()}`,
      addressFull: '123 Real St',
      isSample: false,
      status: 'active',
      isPublished: true,
    }).returning();
    await db.insert(whatsappSessions).values({
      userId: user.id,
      workJid: `${rnd()}@s.whatsapp.net`,
      lastConnectedAt: new Date(),
      lastDisconnectReason: null,
    });

    const state = await getActivationState(user.id);
    expect(state).toEqual({
      profile: true,
      personalWhatsapp: true,
      listing: true,
      firstVideo: false,
      workWhatsapp: true,
      sameNumber: false,
      latestListingId: listing!.id,
      complete: true,
    });
  });

  it('is not complete when the active listing is missing', async () => {
    const user = await seedUser();
    await seedProfile(user.id);
    await db.insert(whatsappSessions).values({
      userId: user.id,
      workJid: `${rnd()}@s.whatsapp.net`,
      lastConnectedAt: new Date(),
      lastDisconnectReason: null,
    });

    const state = await getActivationState(user.id);
    expect(state.listing).toBe(false);
    expect(state.complete).toBe(false);
  });

  it('is not complete when work WhatsApp is unpaired', async () => {
    const user = await seedUser();
    await seedProfile(user.id);
    await db.insert(listings).values({
      userId: user.id,
      slug: `real-${rnd()}`,
      addressFull: '123 Real St',
      isSample: false,
      status: 'active',
      isPublished: true,
    });

    const state = await getActivationState(user.id);
    expect(state.workWhatsapp).toBe(false);
    expect(state.complete).toBe(false);
  });

  it('returns complete when profile + personal WhatsApp + non-sample active listing + ready video + paired work WA exist', async () => {
    const user = await seedUser();
    await seedProfile(user.id);
    const [listing] = await db.insert(listings).values({
      userId: user.id,
      slug: `real-${rnd()}`,
      addressFull: '123 Real St',
      isSample: false,
      status: 'active',
      isPublished: true,
    }).returning();
    await db.insert(videos).values({
      userId: user.id,
      listingId: listing!.id,
      status: 'ready',
      inputType: 'upload',
    });
    await db.insert(whatsappSessions).values({
      userId: user.id,
      workJid: `${rnd()}@s.whatsapp.net`,
      lastConnectedAt: new Date(),
      lastDisconnectReason: null,
    });

    const state = await getActivationState(user.id);
    expect(state).toEqual({
      profile: true,
      personalWhatsapp: true,
      listing: true,
      firstVideo: true,
      workWhatsapp: true,
      sameNumber: false,
      latestListingId: listing!.id,
      complete: true,
    });
  });

  it('reverts whatsapp to false when the session has a disconnect reason', async () => {
    const user = await seedUser();
    await seedProfile(user.id);
    await db.insert(listings).values({
      userId: user.id,
      slug: `real-${rnd()}`,
      addressFull: '456 Real St',
      isSample: false,
      status: 'active',
      isPublished: true,
    });
    await db.insert(whatsappSessions).values({
      userId: user.id,
      workJid: `${rnd()}@s.whatsapp.net`,
      lastConnectedAt: new Date(),
      lastDisconnectReason: 'logged_out',
    });

    const state = await getActivationState(user.id);
    expect(state.workWhatsapp).toBe(false);
    expect(state.complete).toBe(false);
  });

  it('treats a session with no workJid as not paired', async () => {
    const user = await seedUser();
    await seedProfile(user.id);
    await db.insert(whatsappSessions).values({
      userId: user.id,
      // workJid is null — pairing handshake never completed.
      lastConnectedAt: null,
    });

    const state = await getActivationState(user.id);
    expect(state.workWhatsapp).toBe(false);
  });

  it('treats a session with workJid but no lastConnectedAt as not paired', async () => {
    // The pairing flow can insert a row with a workJid before the socket
    // ever completes a handshake. isWhatsappPaired requires a non-null
    // lastConnectedAt, so this partially-paired state must not activate.
    const user = await seedUser();
    await seedProfile(user.id);
    await db.insert(listings).values({
      userId: user.id,
      slug: `real-${rnd()}`,
      addressFull: '789 Real St',
      isSample: false,
      status: 'active',
      isPublished: true,
    });
    await db.insert(whatsappSessions).values({
      userId: user.id,
      workJid: `${rnd()}@s.whatsapp.net`,
      lastConnectedAt: null,
      lastDisconnectReason: null,
    });

    const state = await getActivationState(user.id);
    expect(state.workWhatsapp).toBe(false);
    expect(state.complete).toBe(false);
  });

  it('returns profile:false (and does not throw) when no agent_profile row exists', async () => {
    // Degraded path: a user that somehow reaches the dashboard without an
    // onboarding profile. The helper must report profile:false rather than
    // erroring on the absent row.
    const user = await seedUser();

    const state = await getActivationState(user.id);
    expect(state).toEqual({
      profile: false,
      personalWhatsapp: false,
      listing: false,
      firstVideo: false,
      workWhatsapp: false,
      sameNumber: false,
      latestListingId: null,
      complete: false,
    });
  });

  it('is not complete when personal and work numbers are the same', async () => {
    const user = await seedUser();
    await seedProfile(user.id, { personalWhatsappE164: '+15555550100' });
    await db.insert(listings).values({
      userId: user.id,
      slug: `real-${rnd()}`,
      addressFull: '123 Real St',
      isSample: false,
      status: 'active',
      isPublished: true,
    });
    await db.insert(whatsappSessions).values({
      userId: user.id,
      workJid: '15555550100@s.whatsapp.net',
      lastConnectedAt: new Date(),
      lastDisconnectReason: null,
    });

    const state = await getActivationState(user.id);
    expect(state.personalWhatsapp).toBe(true);
    expect(state.workWhatsapp).toBe(true);
    expect(state.sameNumber).toBe(true);
    expect(state.complete).toBe(false);
  });
});

describe('firstVideo milestone (A6)', () => {
  it('is false with no ready video and true once a non-sample listing has one', async () => {
    const u = await seedUser();
    await seedProfile(u.id);
    const [listing] = await db
      .insert(listings)
      .values({
        userId: u.id,
        slug: `l-${rnd()}`,
        addressFull: 'Honduras 4800',
        status: 'active',
        isPublished: true,
      })
      .returning();

    let state = await getActivationState(u.id);
    expect(state.firstVideo).toBe(false);
    expect(state.latestListingId).toBe(listing!.id);
    expect(state.complete).toBe(false);

    await db.insert(videos).values({
      userId: u.id,
      listingId: listing!.id,
      status: 'ready',
      inputType: 'upload',
    });
    state = await getActivationState(u.id);
    expect(state.firstVideo).toBe(true);
  });

  it('ignores ready videos on sample listings', async () => {
    const u = await seedUser();
    await seedProfile(u.id);
    const [sample] = await db
      .insert(listings)
      .values({
        userId: u.id,
        slug: `s-${rnd()}`,
        addressFull: 'Sample 1',
        status: 'active',
        isPublished: true,
        isSample: true,
      })
      .returning();
    await db.insert(videos).values({
      userId: u.id,
      listingId: sample!.id,
      status: 'ready',
      inputType: 'upload',
    });
    const state = await getActivationState(u.id);
    expect(state.firstVideo).toBe(false);
    expect(state.latestListingId).toBeNull();
  });

  it('waits for a listing buyers can see', async () => {
    const [u] = await db.insert(users).values({ email: `${rnd()}@test.local` }).returning();
    await db.insert(listings).values({
      userId: u!.id,
      slug: `draft-${rnd()}`,
      addressFull: 'Sin fotos 1',
      status: 'active',
    });
    expect((await getActivationState(u!.id)).listing).toBe(false);
  });
});
