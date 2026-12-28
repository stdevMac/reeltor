import { beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import {
  agentProfile,
  conversations,
  db,
  leads,
  listingPhotos,
  listings,
  matchScores,
  messages,
  organizations,
  orgMembers,
  users,
  WorkspaceMutationViewerError,
  lockWorkspaceTransition,
} from '@reeltor/db';
import {
  AgentProfileSlugTakenError,
  getAgentProfileByUserId,
  updatePersonalWhatsappNumber,
  upsertAgentProfile,
} from '../src';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedUser(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({
      email: `${rnd()}@test.local`,
    })
    .returning();
  if (!u) throw new Error('user seed failed');
  return u.id;
}

describe('agent profile service', () => {
  beforeEach(async () => {
    await db.delete(matchScores);
    await db.delete(leads);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.update(users).set({ activeOrgId: null });
    await db.delete(orgMembers);
    await db.delete(organizations);
    await db.delete(users);
  });

  it('rejects a profile write when a concurrent role change commits Viewer first', async () => {
    const ownerId = await seedUser();
    const memberId = await seedUser();
    const [org] = await db
      .insert(organizations)
      .values({
        ownerUserId: ownerId,
        name: 'Profile authority test',
        slug: `profile-authority-${rnd()}`,
      })
      .returning({ id: organizations.id });
    if (!org) throw new Error('org seed failed');
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: memberId,
      role: 'agent',
      status: 'active',
    });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, memberId));

    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let ready!: (pid: number) => void;
    const blockerPid = new Promise<number>((resolve) => {
      ready = resolve;
    });
    const demotion = db.transaction(async (tx) => {
      await lockWorkspaceTransition(tx, memberId);
      const [session] = await tx.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`,
      );
      await tx
        .update(orgMembers)
        .set({ role: 'viewer' })
        .where(eq(orgMembers.userId, memberId));
      ready(session!.pid);
      await released;
    });

    const pid = await blockerPid;
    const writing = upsertAgentProfile(memberId, {
      slug: `demoted-${rnd()}`,
      displayName: 'Demoted member',
    });
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const blocked = await db.execute<{ pid: number }>(sql`
        SELECT pid FROM pg_stat_activity
        WHERE ${pid} = ANY(pg_blocking_pids(pid))
      `);
      if (blocked.length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    release();
    await demotion;

    await expect(writing).rejects.toBeInstanceOf(WorkspaceMutationViewerError);
    await expect(
      db.select().from(agentProfile).where(eq(agentProfile.userId, memberId)),
    ).resolves.toHaveLength(0);

    await db.insert(agentProfile).values({
      userId: memberId,
      slug: `demoted-number-${rnd()}`,
      displayName: 'Demoted member',
    });
    await expect(
      updatePersonalWhatsappNumber(memberId, '+5491100000000'),
    ).rejects.toBeInstanceOf(WorkspaceMutationViewerError);
    const [profile] = await db
      .select({ phone: agentProfile.personalWhatsappE164 })
      .from(agentProfile)
      .where(eq(agentProfile.userId, memberId));
    expect(profile?.phone).toBeNull();
  });

  it('lets a Viewer mint their OWN profile when the caller opts in', async () => {
    const ownerId = await seedUser();
    const memberId = await seedUser();
    const [org] = await db
      .insert(organizations)
      .values({
        ownerUserId: ownerId,
        name: 'Viewer self-intake',
        slug: `viewer-intake-${rnd()}`,
      })
      .returning({ id: organizations.id });
    if (!org) throw new Error('org seed failed');
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: memberId,
      role: 'viewer',
      status: 'active',
    });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, memberId));

    // agent_profile.user_id IS the actor: this row is personal, not org-scoped.
    // A Viewer with no profile is bounced back to the interview by the funnel
    // gate on every route, so the blanket fence locks them out of the product.
    // The opt-in is per-call so every other caller keeps the fence.
    const slug = `viewer-own-${rnd()}`;
    const row = await upsertAgentProfile(
      memberId,
      { slug, displayName: 'Vera Viewer' },
      { allowViewerSelfIntake: true },
    );
    expect(row.userId).toBe(memberId);
    expect(row.slug).toBe(slug);

    // Default stays denied — the opt-in must not leak to unmarked callers.
    await expect(
      upsertAgentProfile(memberId, { slug, displayName: 'Vera Viewer' }),
    ).rejects.toBeInstanceOf(WorkspaceMutationViewerError);
  });

  it('creates a fresh profile with required + default fields', async () => {
    const userId = await seedUser();
    const row = await upsertAgentProfile(userId, {
      slug: 'camila-r',
      displayName: 'Camila R.',
      personalWhatsappE164: '+5491133334444',
    });
    expect(row.userId).toBe(userId);
    expect(row.slug).toBe('camila-r');
    expect(row.displayName).toBe('Camila R.');
    expect(row.personalWhatsappE164).toBe('+5491133334444');
    expect(row.languages).toEqual([]);
    expect(row.bio).toBeNull();
    expect(row.palette).toBeNull();
  });

  it('lowercases and trims the slug', async () => {
    const userId = await seedUser();
    const row = await upsertAgentProfile(userId, {
      slug: '  Camila-R  ',
      displayName: 'Camila R.',
      personalWhatsappE164: '+5491133334444',
    });
    expect(row.slug).toBe('camila-r');
  });

  it('updates instead of duplicating when called again for the same userId', async () => {
    const userId = await seedUser();
    await upsertAgentProfile(userId, {
      slug: 'camila-r',
      displayName: 'Camila R.',
      personalWhatsappE164: '+5491133334444',
      bio: 'first bio',
    });
    const updated = await upsertAgentProfile(userId, {
      slug: 'camila-r',
      displayName: 'Camila Rodríguez',
      personalWhatsappE164: '+5491155556666',
      bio: 'second bio',
      languages: ['es-AR', 'en'],
    });
    expect(updated.displayName).toBe('Camila Rodríguez');
    expect(updated.personalWhatsappE164).toBe('+5491155556666');
    expect(updated.bio).toBe('second bio');
    expect(updated.languages).toEqual(['es-AR', 'en']);
    const rows = await db.select().from(agentProfile);
    expect(rows).toHaveLength(1);
  });

  it('rejects a slug already taken by another agent', async () => {
    const userA = await seedUser();
    const userB = await seedUser();
    await upsertAgentProfile(userA, {
      slug: 'shared-slug',
      displayName: 'A',
      personalWhatsappE164: '+5491100000000',
    });
    await expect(
      upsertAgentProfile(userB, {
        slug: 'shared-slug',
        displayName: 'B',
        personalWhatsappE164: '+5491100000001',
      }),
    ).rejects.toBeInstanceOf(AgentProfileSlugTakenError);
  });

  it('rejects an invalid slug at the DB check level', async () => {
    const userId = await seedUser();
    await expect(
      upsertAgentProfile(userId, {
        slug: '-bad-leading-dash',
        displayName: 'X',
        personalWhatsappE164: '+5491100000000',
      }),
    ).rejects.toThrow();
  });

  it('rejects a phone that is not E.164', async () => {
    const userId = await seedUser();
    await expect(
      upsertAgentProfile(userId, {
        slug: 'ok-slug',
        displayName: 'X',
        personalWhatsappE164: '11-3333-4444',
      }),
    ).rejects.toThrow();
  });

  it('persists palette as jsonb', async () => {
    const userId = await seedUser();
    const row = await upsertAgentProfile(userId, {
      slug: 'paletted',
      displayName: 'Paletted',
      personalWhatsappE164: '+5491133334444',
      palette: { primary: '#D6B062', surface: '#0a0a0a', ink: '#fafafa' },
    });
    expect(row.palette).toEqual({
      primary: '#D6B062',
      surface: '#0a0a0a',
      ink: '#fafafa',
    });
  });

  it('getAgentProfileByUserId returns the row or null', async () => {
    const userId = await seedUser();
    expect(await getAgentProfileByUserId(userId)).toBeNull();
    await upsertAgentProfile(userId, {
      slug: 'lookup-test',
      displayName: 'Lookup',
      personalWhatsappE164: '+5491133334444',
    });
    const row = await getAgentProfileByUserId(userId);
    expect(row?.slug).toBe('lookup-test');
  });

  it('keeps what a later save says nothing about', async () => {
    const userId = await seedUser();
    const first = {
      slug: 'rerun',
      displayName: 'Rerun',
      bio: 'Ten years here',
      licenseNumber: 'L-1',
      instagramHandle: 'rerun',
      businessHours: 'Mon-Fri',
      timezone: 'America/New_York',
      palette: { primary: '#112233' },
    };
    await upsertAgentProfile(userId, first);
    // The interview's fields.
    const row = await upsertAgentProfile(userId, {
      slug: 'rerun', displayName: 'New name', city: 'Miami', languages: ['en'], market: 'US',
    });
    expect(row).toMatchObject({ ...first, displayName: 'New name', city: 'Miami' });
    expect((await upsertAgentProfile(userId, { ...first, bio: '' })).bio).toBeNull();
  });

  it('coerces empty bio to null', async () => {
    const userId = await seedUser();
    const row = await upsertAgentProfile(userId, {
      slug: 'empty-bio',
      displayName: 'X',
      personalWhatsappE164: '+5491133334444',
      bio: '   ',
    });
    expect(row.bio).toBeNull();
  });

  it('persists and sanitizes the Wave 5b completeness fields', async () => {
    const userId = await seedUser();
    const row = await upsertAgentProfile(userId, {
      slug: 'complete-agent',
      displayName: 'Complete',
      personalWhatsappE164: '+5491133334444',
      licenseNumber: '  CUCICBA 1234  ',
      areasServed: ['Palermo', ' palermo ', 'Recoleta', '', '  '],
      instagramHandle: 'https://instagram.com/camila.realty?hl=es',
      tiktokHandle: '@camila',
      businessHours: '  Lun–Vie 9–18  ',
      timezone: 'America/Argentina/Buenos_Aires',
    });
    expect(row.licenseNumber).toBe('CUCICBA 1234');
    // dedupe case-insensitive (keeps first spelling), drop blanks
    expect(row.areasServed).toEqual(['Palermo', 'Recoleta']);
    // URL + query stripped down to the bare handle
    expect(row.instagramHandle).toBe('camila.realty');
    expect(row.tiktokHandle).toBe('camila');
    expect(row.businessHours).toBe('Lun–Vie 9–18');
    expect(row.timezone).toBe('America/Argentina/Buenos_Aires');
  });

  it('rejects an unknown timezone to null and clears blanks', async () => {
    const userId = await seedUser();
    const row = await upsertAgentProfile(userId, {
      slug: 'tz-agent',
      displayName: 'TZ',
      personalWhatsappE164: '+5491133334444',
      timezone: 'Mars/Phobos',
      licenseNumber: '   ',
      instagramHandle: '@@@',
      areasServed: [],
    });
    expect(row.timezone).toBeNull();
    expect(row.licenseNumber).toBeNull();
    expect(row.instagramHandle).toBeNull();
    expect(row.areasServed).toEqual([]);
  });

  it('rejects a bare social domain (no extractable handle) to null', async () => {
    const userId = await seedUser();
    const row = await upsertAgentProfile(userId, {
      slug: 'bare-domain',
      displayName: 'BD',
      personalWhatsappE164: '+5491133334444',
      instagramHandle: 'instagram.com',
      tiktokHandle: 'https://www.tiktok.com/',
    });
    // Mangling a bare domain would mint a dead link ("instagramcom") — reject.
    expect(row.instagramHandle).toBeNull();
    expect(row.tiktokHandle).toBeNull();
  });

  it('updatePersonalWhatsappNumber changes ONLY the number, preserving the rest', async () => {
    const userId = await seedUser();
    await upsertAgentProfile(userId, {
      slug: 'inline-number',
      displayName: 'Inline Number',
      personalWhatsappE164: '+5491133334444',
      bio: 'keep me',
      languages: ['es-AR', 'en'],
      palette: { primary: '#D6B062' },
      areasServed: ['Palermo', 'Recoleta'],
      instagramHandle: 'camila.realty',
    });

    const touched = await updatePersonalWhatsappNumber(
      userId,
      '+5491155556666',
    );
    expect(touched).toBe(1);

    const row = await getAgentProfileByUserId(userId);
    expect(row?.personalWhatsappE164).toBe('+5491155556666');
    // Everything else is untouched — the whole point of the focused update.
    expect(row?.slug).toBe('inline-number');
    expect(row?.displayName).toBe('Inline Number');
    expect(row?.bio).toBe('keep me');
    expect(row?.languages).toEqual(['es-AR', 'en']);
    expect(row?.palette).toEqual({ primary: '#D6B062' });
    expect(row?.areasServed).toEqual(['Palermo', 'Recoleta']);
    expect(row?.instagramHandle).toBe('camila.realty');
  });

  it('updatePersonalWhatsappNumber is a no-op (0 rows) when no profile exists', async () => {
    const userId = await seedUser();
    const touched = await updatePersonalWhatsappNumber(
      userId,
      '+5491155556666',
    );
    expect(touched).toBe(0);
    expect(await getAgentProfileByUserId(userId)).toBeNull();
  });

  it('caps over-long license number and business hours', async () => {
    const userId = await seedUser();
    const row = await upsertAgentProfile(userId, {
      slug: 'long-text',
      displayName: 'LT',
      personalWhatsappE164: '+5491133334444',
      licenseNumber: 'A'.repeat(100),
      businessHours: 'B'.repeat(200),
    });
    expect(row.licenseNumber).toHaveLength(60);
    expect(row.businessHours).toHaveLength(120);
  });

  it('persists agentKnowledge and does not clobber it when omitted', async () => {
    const userId = await seedUser();
    await upsertAgentProfile(userId, {
      slug: 'kb-agent',
      displayName: 'KB Agent',
      agentKnowledge: ['Two deeded parking spaces', 'Pets: cats only'],
    });
    // A later save that OMITS agentKnowledge must leave it intact.
    const row = await upsertAgentProfile(userId, {
      slug: 'kb-agent',
      displayName: 'KB Agent',
    });
    expect(row.agentKnowledge).toEqual([
      'Two deeded parking spaces',
      'Pets: cats only',
    ]);
    // An explicit null clears it.
    const cleared = await upsertAgentProfile(userId, {
      slug: 'kb-agent',
      displayName: 'KB Agent',
      agentKnowledge: null,
    });
    expect(cleared.agentKnowledge).toBeNull();
  });
});

describe('upsertAgentProfile — interview fields (Task 2)', () => {
  it('persists focus, priceBand and onboardingListingUrl', async () => {
    const [u] = await db
      .insert(users)
      .values({ email: `t-${Math.random().toString(36).slice(2)}@test.local` })
      .returning();
    try {
      await upsertAgentProfile(u!.id, {
        slug: `focus-${u!.id.slice(0, 8)}`,
        displayName: 'Focus Tester',
        languages: ['es-AR'],
        city: 'Palermo',
        specialty: 'Apartments',
        focus: 'listing_side',
        priceBand: ' $200k-$500k ',
        market: 'AR',
        onboardingListingUrl: 'https://www.zonaprop.com.ar/propiedades/x.html',
      });
      const [row] = await db
        .select()
        .from(agentProfile)
        .where(eq(agentProfile.userId, u!.id));
      expect(row!.focus).toBe('listing_side');
      // verifies the .trim() normalization in upsertAgentProfile
      expect(row!.priceBand).toBe('$200k-$500k');
      expect(row!.city).toBe('Palermo');
      expect(row!.onboardingListingUrl).toContain('zonaprop');

      await upsertAgentProfile(u!.id, {
        slug: `focus-${u!.id.slice(0, 8)}`,
        displayName: 'Focus Tester',
        languages: ['es-AR'],
      });
      const [kept] = await db
        .select()
        .from(agentProfile)
        .where(eq(agentProfile.userId, u!.id));
      expect(kept!.onboardingListingUrl).toContain('zonaprop');
      expect(kept!.focus).toBe('listing_side');
    } finally {
      // Cleanup runs even if an assertion throws, so a failing run doesn't
      // leave a dirty row behind for the next test.
      await db.delete(users).where(eq(users.id, u!.id));
    }
  });
});
