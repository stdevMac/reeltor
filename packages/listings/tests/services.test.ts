import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import {
  agentProfile,
  conversations,
  createOrganization,
  db,
  leads,
  listingImports,
  listingPhotos,
  listings,
  matchScores,
  messages,
  organizations,
  orgInvitations,
  orgMembers,
  resolveWorkspaceScope,
  users,
  videoEvents,
  videos,
  viewings,
  whatsappSessions,
} from '@reeltor/db';
import {
  createListing,
  getCoverPhotos,
  getListingForViewers,
  getListingPhotoSummaries,
  getListingByPublicSlug,
  getListingPrivate,
  getListingPublicBySlug,
  getPublicVideoBySlug,
  listListingsForAgent,
  listListingsForUsers,
  listPublicListingPhotos,
  listPublicListingPhotosById,
  listPublicListings,
  renewPublicSlug,
  setFieldVisibility,
  slugGivesAwayAddress,
  videoSlugGivesAwayAddress,
  updateListing,
} from '../src/services';
import { upsertAgentProfile } from '../src/agent';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

const LISTING_BARRIER_NAMESPACE = 72_205;
const listingBarrierObjects: Array<{ trigger: string; fn: string }> = [];

async function dropListingBarriers(): Promise<void> {
  for (const barrier of listingBarrierObjects.splice(0)) {
    await db.execute(
      sql.raw(`DROP TRIGGER IF EXISTS ${barrier.trigger} ON listings`),
    );
    await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${barrier.fn}()`));
  }
}

async function waitUntilBlockedBy(blockerPid: number): Promise<number> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const blocked = await db.execute<{ pid: number }>(sql`
      SELECT pid
      FROM pg_stat_activity
      WHERE ${blockerPid} = ANY(pg_blocking_pids(pid))
    `);
    if (blocked[0]) return blocked[0].pid;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for a session blocked by ${blockerPid}`);
}

async function installListingInsertBarrier(userId: string) {
  const suffix = rnd()
    .replaceAll(/[^a-z0-9]/g, '')
    .slice(0, 12);
  const fn = `listing_transition_barrier_fn_${suffix}`;
  const trigger = `listing_transition_barrier_${suffix}`;
  listingBarrierObjects.push({ trigger, fn });
  if (!/^[0-9a-f-]{36}$/.test(userId)) throw new Error('unsafe test user id');

  await db.execute(
    sql.raw(`
      CREATE FUNCTION ${fn}() RETURNS trigger AS $$
      BEGIN
        IF NEW.user_id = '${userId}'::uuid THEN
          PERFORM pg_advisory_xact_lock(
            ${LISTING_BARRIER_NAMESPACE},
            hashtext(NEW.user_id::text)
          );
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `),
  );
  await db.execute(
    sql.raw(`
      CREATE TRIGGER ${trigger}
      BEFORE INSERT ON listings
      FOR EACH ROW EXECUTE FUNCTION ${fn}()
    `),
  );

  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let ready!: (pid: number) => void;
  const blockerPid = new Promise<number>((resolve) => {
    ready = resolve;
  });
  const blocker = db.transaction(async (tx) => {
    const [session] = await tx.execute<{ pid: number }>(
      sql`SELECT pg_backend_pid() AS pid`,
    );
    if (!session) throw new Error('failed to identify barrier session');
    await tx.execute(sql`
      SELECT pg_advisory_xact_lock(
        ${LISTING_BARRIER_NAMESPACE},
        hashtext(${userId})
      )
    `);
    ready(session.pid);
    await released;
  });
  const pid = await blockerPid;
  return {
    waitUntilInsertBlocked: () => waitUntilBlockedBy(pid),
    release,
    done: () => blocker,
  };
}

async function seedAgent(agentSlug?: string): Promise<{
  userId: string;
  slug: string;
}> {
  const [u] = await db
    .insert(users)
    .values({
      email: `${rnd()}@test.local`,
    })
    .returning();
  if (!u) throw new Error('seed failed');
  const slug = agentSlug ?? `agent-${rnd()}`;
  await db.insert(agentProfile).values({
    userId: u.id,
    slug,
    displayName: 'Demo',
    personalWhatsappE164: '+5491155555555',
    languages: ['es-AR'],
  });
  return { userId: u.id, slug };
}

async function publishListing(listingId: string): Promise<void> {
  await db
    .update(listings)
    .set({ isPublished: true, publishedAt: new Date() })
    .where(eq(listings.id, listingId));
}

describe('listings services', () => {
  beforeEach(async () => {
    await dropListingBarriers();
    await db.delete(viewings);
    await db.delete(listingImports);
    await db.delete(matchScores);
    await db.delete(leads);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(listingPhotos);
    await db.delete(videoEvents);
    await db.delete(videos);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.update(users).set({ activeOrgId: null });
    await db.delete(orgInvitations);
    await db.delete(orgMembers);
    await db.delete(organizations);
    await db.delete(users);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    await dropListingBarriers();
  });

  describe('createListing', () => {
    it('keeps a hidden address out of the web address', async () => {
      const { userId } = await seedAgent();
      const make = (extra: Partial<Parameters<typeof createListing>[1]>) =>
        createListing(userId, {
          title: 'Venta Avenida Santa Fe 1234',
          addressFull: 'Av. Santa Fe 1234, Piso 5 B',
          propertyType: 'apartment',
          market: 'AR',
          ...extra,
        });
      const hidden = await make({ neighborhood: 'Palermo' });
      expect(hidden.publicSlug).toBe('departamento-en-palermo');
      expect(hidden.slug).toBe('departamento-en-palermo');
      // The agent's own title is kept, for the agent.
      expect(hidden.title).toBe('Venta Avenida Santa Fe 1234');
      const same = await make({ title: 'Av. Santa Fe 1234, Piso 5 B' });
      expect(same.publicSlug).toBe('departamento');

      // Shown on the page anyway, or not the address at all: the title stands.
      const open = await make({ fieldVisibility: { addressFull: 'public' } });
      expect(open.publicSlug).toBe('venta-avenida-santa-fe-1234');
      const part = await make({ addressPublicPart: 'Av. Santa Fe 1234' });
      expect(part.publicSlug).toBe('venta-avenida-santa-fe-1234-2');
      const plain = await make({ title: 'Luminoso 3 ambientes' });
      expect(plain.publicSlug).toBe('luminoso-3-ambientes');

      // Editing never moves a link that may already be shared.
      const edited = await updateListing(userId, plain.id, {
        title: 'Av. Santa Fe 1234',
      });
      expect(edited.publicSlug).toBe('luminoso-3-ambientes');
    });

    it.each([
      ['US', 'Charming home at 123 N Main St', '123 N Main St, Austin, TX 78701', 'house-in-centro'],
      ['US', '350 5th Ave, great light', '5th Ave 350, New York', 'house-in-centro'],
      ['US', '10 Baker St flat', 'Flat 2, 10 Baker St', 'house-in-centro'],
      ['BR', 'Rua Augusta 1500 - 2 quartos', 'Rua Augusta, nº 1500, apto 52', 'casa-em-centro'],
      ['BR', 'Sala comercial SCN 210', 'SCN 210 Bloco B', 'casa-em-centro'],
      ['MX', 'Casa en Reforma 222', 'Av. Reforma No. 222', 'casa-en-centro'],
      ['ES', 'Piso Mayor 12', 'Calle Mayor nº12', 'casa-en-centro'],
      ['AR', 'Depto Calle 50 1234', 'Calle 50 1234, La Plata', 'casa-en-centro'],
      // Not the address: only the city, the zip or a room count in common.
      ['US', '2 bed house in Austin 78701', '123 N Main St, Austin, TX 78701', '2-bed-house-in-austin-78701'],
      ['US', 'Loft on 5th Ave', '5th Ave 350, New York', 'loft-on-5th-ave'],
      ['AR', 'Casa en Mayor 3 ambientes', 'Calle Mayor 1200', 'casa-en-mayor-3-ambientes'],
    ] as const)('%s: "%s" for a hidden "%s"', async (market, title, addressFull, slug) => {
      const { userId } = await seedAgent();
      const made = await createListing(userId, {
        title,
        addressFull,
        market,
        neighborhood: 'Centro',
        propertyType: 'house',
      });
      expect(made.publicSlug).toBe(slug);
    });

    it('keeps the street out of the web address when the public address is hidden too', async () => {
      const { userId } = await seedAgent();
      const make = (title: string) =>
        createListing(userId, {
          title,
          addressFull: 'Arce 950, Palermo',
          addressPublicPart: 'Arce al 900',
          neighborhood: 'Palermo',
          propertyType: 'apartment',
          market: 'AR',
          fieldVisibility: { addressPublicPart: 'private' },
        });
      expect((await make('Luminoso en Arce')).publicSlug).toBe('departamento-en-palermo');
      expect((await make('Luminoso en Palermo')).publicSlug).toBe('luminoso-en-palermo');
    });

    it('shows the part of the number that is public and no more', async () => {
      const { userId } = await seedAgent();
      const made = await createListing(userId, {
        title: 'Calle 50 1234',
        addressFull: 'Calle 50 1234',
        addressPublicPart: 'Calle 50',
        market: 'AR',
      });
      expect(made.publicSlug).toBe('calle-50');
    });

    it('accepts a title with no Latin characters', async () => {
      const { userId } = await seedAgent();
      const a = await createListing(userId, { title: 'شقة في دبي', addressFull: 'x' });
      const b = await createListing(userId, { title: 'فيلا', addressFull: 'y' });
      expect(a.slug).toBe('listing');
      expect(b.slug).toBe('listing-2');
      await expect(
        createListing(userId, { title: '!!!', addressFull: 'z' }),
      ).rejects.toThrow(/slug/);
    });

    it('cannot commit a stale Personal root after Team creation wins the transition race', async () => {
      const { userId } = await seedAgent();
      const barrier = await installListingInsertBarrier(userId);

      const listingPromise = createListing(userId, {
        title: 'Transition-fenced listing',
        addressFull: '123 Team Street',
      });
      const listingPid = await barrier.waitUntilInsertBlocked();

      let organizationSettled = false;
      const organizationPromise = createOrganization({
        ownerUserId: userId,
        name: `Transition Team ${rnd()}`,
      }).then((created) => {
        organizationSettled = true;
        return created;
      });

      // Before the fix Team creation completes while the stale listing INSERT
      // is paused. After the fix it waits behind the listing's transition lock.
      // Accept either serialized winner, then release the test-only INSERT
      // barrier and assert the committed root follows the final Team scope.
      const deadline = Date.now() + 5_000;
      while (!organizationSettled && Date.now() < deadline) {
        const blocked = await db.execute<{ pid: number }>(sql`
          SELECT pid
          FROM pg_stat_activity
          WHERE ${listingPid} = ANY(pg_blocking_pids(pid))
        `);
        if (blocked.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      barrier.release();
      await barrier.done();
      const [listing, created] = await Promise.all([
        listingPromise,
        organizationPromise,
      ]);

      const [persisted] = await db
        .select({ orgId: listings.orgId })
        .from(listings)
        .where(eq(listings.id, listing.id));
      expect(persisted?.orgId).toBe(created.org.id);
    });

    it('persists a minimal listing as active by default and derives a slug from the title', async () => {
      const { userId } = await seedAgent();
      const row = await createListing(userId, {
        title: 'Recoleta 3 amb piso alto',
        addressFull: 'Av. Santa Fe 1234, Recoleta',
        priceCents: 280_000_00,
      });
      expect(row.slug).toBe('recoleta-3-amb-piso-alto');
      // Default is Active so WhatsApp AI can answer immediately; pass
      // status:'draft' explicitly for WIP inventory.
      expect(row.status).toBe('active');
      expect(row.currency).toBe('USD');
      expect(row.priceCents).toBe(28_000_000);
    });

    it('honors an explicit draft status', async () => {
      const { userId } = await seedAgent();
      const row = await createListing(userId, {
        title: 'Work in progress loft',
        addressFull: 'Calle Falsa 123',
        status: 'draft',
      });
      expect(row.status).toBe('draft');
    });

    it('auto-disambiguates a duplicate slug per user', async () => {
      const { userId } = await seedAgent();
      const a = await createListing(userId, {
        title: 'Recoleta 3 amb',
        addressFull: 'Av. Santa Fe 1234, Recoleta',
      });
      const b = await createListing(userId, {
        title: 'Recoleta 3 amb',
        addressFull: 'Av. Las Heras 999, Recoleta',
      });
      expect(a.slug).toBe('recoleta-3-amb');
      expect(b.slug).toBe('recoleta-3-amb-2');
    });

    it('allows the same slug for different users', async () => {
      const a = await seedAgent();
      const b = await seedAgent();
      const listingA = await createListing(a.userId, {
        title: 'Shared',
        addressFull: '1',
      });
      const listingB = await createListing(b.userId, {
        title: 'Shared',
        addressFull: '2',
      });
      expect(listingA.slug).toBe('shared');
      expect(listingB.slug).toBe('shared');
    });

    it('respects an explicit slug verbatim', async () => {
      const { userId } = await seedAgent();
      const row = await createListing(userId, {
        title: 'Whatever',
        slug: 'my-custom-slug',
        addressFull: 'addr',
      });
      expect(row.slug).toBe('my-custom-slug');
    });

    it('normalizes diacritics + special chars in slugs', async () => {
      const { userId } = await seedAgent();
      const row = await createListing(userId, {
        title: 'Pinheiros — 2 quartos / pé direito alto',
        addressFull: 'Pinheiros',
      });
      expect(row.slug).toMatch(/^pinheiros-2-quartos/);
    });

    it('retries publicSlug on a concurrent 23505 unique violation', async () => {
      // User A and user B race from the same live public-slug snapshot. One
      // transaction wins the base slug; the other must recover from the real
      // Postgres 23505 in a fresh transaction and derive the -2 suffix.
      const a = await seedAgent();
      const b = await seedAgent();
      const [first, second] = await Promise.all([
        createListing(a.userId, {
          title: 'Recoleta 3 amb',
          addressFull: 'Av. Santa Fe 1234, Recoleta',
        }),
        createListing(b.userId, {
          title: 'Recoleta 3 amb',
          addressFull: 'Av. Las Heras 999, Recoleta',
        }),
      ]);

      expect(new Set([first.publicSlug, second.publicSlug])).toEqual(
        new Set(['recoleta-3-amb', 'recoleta-3-amb-2']),
      );
    });
  });

  describe('updateListing', () => {
    it('patches fields and bumps updated_at', async () => {
      const { userId } = await seedAgent();
      const created = await createListing(userId, {
        title: 'X',
        addressFull: 'first',
      });
      const before = created.updatedAt.getTime();
      await new Promise((r) => setTimeout(r, 10));
      const patched = await updateListing(userId, created.id, {
        addressFull: 'second',
        status: 'active',
      });
      expect(patched.addressFull).toBe('second');
      expect(patched.status).toBe('active');
      expect(patched.updatedAt.getTime()).toBeGreaterThan(before);
    });

    it("refuses to update another user's listing", async () => {
      const a = await seedAgent();
      const b = await seedAgent();
      const owned = await createListing(a.userId, {
        title: 'A',
        addressFull: 'a',
      });
      await expect(
        updateListing(b.userId, owned.id, { addressFull: 'mutated' }),
      ).rejects.toThrow();
      const stillOriginal = await getListingPrivate(a.userId, owned.id);
      expect(stillOriginal?.addressFull).toBe('a');
    });
  });

  describe('setFieldVisibility', () => {
    it("toggles a field's visibility", async () => {
      const { userId } = await seedAgent();
      const row = await createListing(userId, {
        title: 'X',
        addressFull: 'private-please',
      });
      const after = await setFieldVisibility(
        userId,
        row.id,
        'addressFull',
        'public',
      );
      expect(after.fieldVisibility?.addressFull).toBe('public');
    });

    it('does not overwrite other visibility entries', async () => {
      const { userId } = await seedAgent();
      const row = await createListing(userId, {
        title: 'X',
        addressFull: 'addr',
        fieldVisibility: { priceCents: 'private', notes: 'private' },
      });
      const after = await setFieldVisibility(userId, row.id, 'beds', 'private');
      expect(after.fieldVisibility?.priceCents).toBe('private');
      expect(after.fieldVisibility?.beds).toBe('private');
    });
  });

  describe('renewPublicSlug', () => {
    const hidden = {
      title: 'Arce 950',
      addressFull: 'Arce 950, CABA',
      neighborhood: 'Palermo',
      propertyType: 'apartment' as const,
      market: 'AR' as const,
      isPublished: true,
    };

    it('replaces a slug that tells the hidden address, and the old one stops working', async () => {
      const { userId, slug: agent } = await seedAgent();
      const { id } = await createListing(userId, hidden);
      await db
        .update(listings)
        .set({ slug: 'arce-950', publicSlug: 'arce-950' })
        .where(eq(listings.id, id));
      const { before, after } = await renewPublicSlug(userId, id);
      expect(slugGivesAwayAddress(before.publicSlug!, before)).toBe(true);
      expect(after.publicSlug).toMatch(/^departamento-en-palermo/);
      expect(after.slug).toMatch(/^departamento-en-palermo/);
      expect(slugGivesAwayAddress(after.publicSlug!, after)).toBe(false);
      expect(await getListingByPublicSlug('arce-950')).toBeNull();
      expect(await getListingPublicBySlug(agent, 'arce-950')).toBeNull();
      expect((await getListingByPublicSlug(after.publicSlug!))?.id).toBe(id);
    });

    it('disambiguates, and keeps a workspace slug that tells nothing', async () => {
      const { userId } = await seedAgent();
      const taken = await createListing(userId, hidden);
      const { id } = await createListing(userId, hidden);
      await db
        .update(listings)
        .set({ slug: 'depto-luminoso', publicSlug: 'arce-950' })
        .where(eq(listings.id, id));
      const { after } = await renewPublicSlug(userId, id);
      expect(after.publicSlug).not.toBe(taken.publicSlug);
      expect(after.slug).toBe('depto-luminoso');
    });

    it("refuses another agent's listing", async () => {
      const a = await seedAgent('agent-a');
      const b = await seedAgent('agent-b');
      const { id } = await createListing(a.userId, hidden);
      await expect(renewPublicSlug(b.userId, id)).rejects.toThrow();
    });

    it('only flags what is hidden', () => {
      const listing = { ...hidden, addressPublicPart: null };
      const flagged = (slug: string, over: object = {}) =>
        slugGivesAwayAddress(slug, { ...listing, ...over });
      expect(flagged('arce-950')).toBe(true);
      expect(flagged('hermoso-depto-arce-950-2')).toBe(true);
      expect(flagged('depto-luminoso')).toBe(false);
      // Thousands separators become dashes.
      const paulista = { addressFull: 'Avenida Paulista, 1.578, São Paulo' };
      expect(flagged('avenida-paulista-1-578', paulista)).toBe(true);
      expect(flagged('avenida-paulista-1578', paulista)).toBe(true);
      expect(flagged('depto-av-cabildo-2-134', { addressFull: 'Av. Cabildo 2134, CABA' })).toBe(true);
      expect(flagged('depto-3-120-m2')).toBe(false);
      // Links from before accents were folded, and letters slugify still drops.
      const hiddenPart = { fieldVisibility: { addressPublicPart: 'private' as const } };
      for (const [slug, addressPublicPart] of [
        ['av-c-rdoba-1234', 'Av. Córdoba 1234'],
        ['rua-s-o-jo-o-55', 'Rua São João 55'],
        ['calle-jun-n-1500', 'Calle Junín 1500'],
        ['av-jos-mart-300', 'Av. José Martí 300'],
        ['ul-odz-5', 'ul. Łódź 5'],
      ] as const) {
        const over = { addressFull: addressPublicPart, addressPublicPart, ...hiddenPart };
        expect(flagged(slug, over), slug).toBe(true);
        expect(
          videoSlugGivesAwayAddress(`${slug}-0123456789abcdef`, { ...listing, ...over }),
          slug,
        ).toBe(true);
      }
      expect(
        videoSlugGivesAwayAddress('departamento-en-n-ez-0123456789abcdef', {
          ...listing,
          neighborhood: 'Núñez',
          addressFull: 'Núñez 123',
          ...hiddenPart,
        }),
      ).toBe(false);
      expect(
        videoSlugGivesAwayAddress('video-0123456789abcdef', {
          ...listing,
          addressFull: 'Video 50',
        }),
      ).toBe(false);
      expect(
        videoSlugGivesAwayAddress('arce-950-0123456789abcdef', { ...listing }),
      ).toBe(true);
      expect(
        videoSlugGivesAwayAddress('palermo-0123456789abcdef', { ...listing }),
      ).toBe(false);
      expect(flagged('arce-950', { fieldVisibility: { addressFull: 'public' } })).toBe(false);
      expect(flagged('arce-950', { addressPublicPart: 'Arce 950' })).toBe(false);
      expect(
        flagged('arce-al-900', {
          addressPublicPart: 'Arce al 900',
          fieldVisibility: { addressPublicPart: 'private' },
        }),
      ).toBe(true);
      // The neighborhood shares the street's name: a new link would read the same.
      expect(
        flagged('departamento-en-palermo-2', {
          addressFull: 'Palermo 123',
          fieldVisibility: { addressPublicPart: 'private' },
        }),
      ).toBe(false);
    });
  });

  describe('getListingPublicBySlug', () => {
    it('returns only public fields by default', async () => {
      const { userId, slug } = await seedAgent('my-agent');
      const row = await createListing(userId, {
        title: 'Recoleta 3 amb',
        status: 'active',
        addressFull: 'Av. Santa Fe 1234',
        addressPublicPart: 'Recoleta, CABA',
        priceCents: 28_000_000,
        beds: 3,
        baths: 2,
        m2: 78,
        notes: 'seller wants quick close',
      });
      await publishListing(row.id);
      const pub = await getListingPublicBySlug(slug, row.slug);
      expect(pub?.addressFull).toBeNull(); // default private
      expect(pub?.addressPublicPart).toBe('Recoleta, CABA');
      expect(pub?.priceCents).toBe(28_000_000);
      expect(pub?.beds).toBe(3);
      // notes is never on PublicListing — must not leak
      expect((pub as unknown as Record<string, unknown>).notes).toBeUndefined();
    });

    it('honors per-listing visibility overrides', async () => {
      const { userId, slug } = await seedAgent();
      const row = await createListing(userId, {
        title: 'Custom Vis',
        status: 'active',
        addressFull: 'Av. Santa Fe 1234',
        priceCents: 28_000_000,
        fieldVisibility: {
          addressFull: 'public',
          priceCents: 'private',
        },
      });
      await publishListing(row.id);
      const pub = await getListingPublicBySlug(slug, row.slug);
      expect(pub?.addressFull).toBe('Av. Santa Fe 1234');
      expect(pub?.priceCents).toBeNull();
    });

    it('suppresses operationType when marked private', async () => {
      const { userId, slug } = await seedAgent();
      const open = await createListing(userId, {
        title: 'Op public',
        status: 'active',
        addressFull: 'Av. Santa Fe 1234',
        operationType: 'sale',
      });
      await publishListing(open.id);
      const openPub = await getListingPublicBySlug(slug, open.slug);
      expect(openPub?.operationType).toBe('sale'); // public by default

      const locked = await createListing(userId, {
        title: 'Op private',
        status: 'active',
        addressFull: 'Av. Santa Fe 9999',
        operationType: 'sale',
        fieldVisibility: {
          operationType: 'private',
        },
      });
      await publishListing(locked.id);
      const lockedPub = await getListingPublicBySlug(slug, locked.slug);
      expect(lockedPub?.operationType).toBeNull();
    });

    it('exposes the map pin only when a location field is public', async () => {
      const { userId, slug } = await seedAgent();
      // Default visibility: addressPublicPart + neighborhood are public, so
      // an entered pin should be published.
      const open = await createListing(userId, {
        title: 'Open pin',
        status: 'active',
        addressFull: 'Av. Santa Fe 1234',
        addressPublicPart: 'Recoleta, CABA',
        lat: -34.5885,
        lng: -58.3974,
      });
      await publishListing(open.id);
      const openPub = await getListingPublicBySlug(slug, open.slug);
      expect(openPub?.lat).toBeCloseTo(-34.5885);
      expect(openPub?.lng).toBeCloseTo(-58.3974);

      // All location fields private → the exact pin must be suppressed even
      // though coordinates are stored on the listing.
      const locked = await createListing(userId, {
        title: 'Locked pin',
        status: 'active',
        addressFull: 'Av. Santa Fe 9999',
        addressPublicPart: 'Recoleta, CABA',
        neighborhood: 'Recoleta',
        lat: -34.6,
        lng: -58.4,
        fieldVisibility: {
          addressFull: 'private',
          addressPublicPart: 'private',
          neighborhood: 'private',
        },
      });
      await publishListing(locked.id);
      const lockedPub = await getListingPublicBySlug(slug, locked.slug);
      expect(lockedPub?.lat).toBeNull();
      expect(lockedPub?.lng).toBeNull();
    });

    it('returns null for non-publishable statuses', async () => {
      const { userId, slug } = await seedAgent();
      const draft = await createListing(userId, {
        title: 'Draft',
        addressFull: '1',
      }); // default draft
      const held = await createListing(userId, {
        title: 'Held',
        status: 'held',
        addressFull: '2',
      });
      expect(await getListingPublicBySlug(slug, draft.slug)).toBeNull();
      expect(await getListingPublicBySlug(slug, held.slug)).toBeNull();
    });

    it('returns null for an unknown agent slug', async () => {
      const { userId, slug } = await seedAgent();
      const row = await createListing(userId, {
        title: 'X',
        status: 'active',
        addressFull: 'addr',
      });
      await publishListing(row.id);
      expect(await getListingPublicBySlug('nope', row.slug)).toBeNull();
      expect(await getListingPublicBySlug(slug, 'nope')).toBeNull();
    });
  });

  describe('list*', () => {
    it('listListingsForAgent returns own listings, newest first', async () => {
      const { userId } = await seedAgent();
      await createListing(userId, { title: 'one', addressFull: '1' });
      await new Promise((r) => setTimeout(r, 5));
      await createListing(userId, { title: 'two', addressFull: '2' });
      const rows = await listListingsForAgent(userId);
      expect(rows.map((r) => r.slug)).toEqual(['two', 'one']);
    });

    it('listPublicListings filters to publishable statuses', async () => {
      const { userId, slug } = await seedAgent();
      const publicActive = await createListing(userId, {
        title: 'pub-1',
        status: 'active',
        addressFull: '1',
      });
      await publishListing(publicActive.id);
      const draft = await createListing(userId, {
        title: 'draft-1',
        status: 'draft',
        addressFull: '2',
      });
      await publishListing(draft.id);
      const sold = await createListing(userId, {
        title: 'sold-1',
        status: 'sold',
        addressFull: '3',
      });
      await publishListing(sold.id);
      const pub = await listPublicListings(slug);
      expect(pub.map((p) => p.slug).sort()).toEqual(['pub-1', 'sold-1'].sort());
    });
  });

  // Company (team) read view: managers/viewers browse the whole team's listings
  // read-only. The scope is a user-id set (the org's active member ids); these
  // service functions never see org rows, so seeding three agents and passing a
  // two-member subset faithfully exercises the cross-member read + the exclusion
  // of a non-member's listing.
  describe('listListingsForUsers', () => {
    it('hides an active member Personal listing from Team Manager and Viewer', async () => {
      const manager = await seedAgent();
      const member = await seedAgent();
      const viewer = await seedAgent();
      const { org } = await createOrganization({
        ownerUserId: manager.userId,
        name: 'Immutable Scope Team',
      });
      await db.insert(orgMembers).values([
        { orgId: org.id, userId: member.userId, role: 'agent' },
        { orgId: org.id, userId: viewer.userId, role: 'viewer' },
      ]);
      await db
        .update(users)
        .set({ activeOrgId: org.id })
        .where(eq(users.id, viewer.userId));

      const [teamListing, personalListing] = await db
        .insert(listings)
        .values([
          {
            userId: member.userId,
            orgId: org.id,
            slug: `team-${rnd()}`,
            addressFull: 'Team inventory',
          },
          {
            userId: member.userId,
            orgId: null,
            slug: `personal-${rnd()}`,
            addressFull: 'Private inventory',
          },
        ])
        .returning();

      const managerScope = await resolveWorkspaceScope(manager.userId);
      const viewerScope = await resolveWorkspaceScope(viewer.userId);
      const managerRows = await listListingsForUsers(managerScope);
      const viewerRows = await listListingsForUsers(viewerScope);

      expect(managerRows.map((row) => row.id)).toContain(teamListing!.id);
      expect(managerRows.map((row) => row.id)).not.toContain(
        personalListing!.id,
      );
      expect(viewerRows.map((row) => row.id)).toContain(teamListing!.id);
      expect(viewerRows.map((row) => row.id)).not.toContain(
        personalListing!.id,
      );
    });

    it('shows a Team Agent only records assigned to that actor', async () => {
      const manager = await seedAgent();
      const agent = await seedAgent();
      const colleague = await seedAgent();
      const { org } = await createOrganization({
        ownerUserId: manager.userId,
        name: 'Assigned Inventory Team',
      });
      await db.insert(orgMembers).values([
        { orgId: org.id, userId: agent.userId, role: 'agent' },
        { orgId: org.id, userId: colleague.userId, role: 'agent' },
      ]);
      await db
        .update(users)
        .set({ activeOrgId: org.id })
        .where(eq(users.id, agent.userId));
      const [assigned, colleagueOwned] = await db
        .insert(listings)
        .values([
          {
            userId: agent.userId,
            orgId: org.id,
            slug: `assigned-${rnd()}`,
            addressFull: 'Assigned',
          },
          {
            userId: colleague.userId,
            orgId: org.id,
            slug: `colleague-${rnd()}`,
            addressFull: 'Colleague',
          },
        ])
        .returning();

      const scope = await resolveWorkspaceScope(agent.userId);
      const rows = await listListingsForUsers(scope);
      expect(rows.map((row) => row.id)).toEqual([assigned!.id]);
      expect(rows.map((row) => row.id)).not.toContain(colleagueOwned!.id);
    });

    it('returns only the immutable Personal workspace, newest first', async () => {
      const a = await seedAgent();
      const b = await seedAgent();
      const outsider = await seedAgent();
      await createListing(a.userId, { title: 'a-one', addressFull: '1' });
      await new Promise((r) => setTimeout(r, 5));
      await createListing(b.userId, { title: 'b-one', addressFull: '2' });
      await new Promise((r) => setTimeout(r, 5));
      await createListing(a.userId, { title: 'a-two', addressFull: '3' });
      // A non-member's listing must never surface in the team scope.
      await createListing(outsider.userId, {
        title: 'outsider',
        addressFull: '4',
      });

      const rows = await listListingsForUsers({
        kind: 'personal',
        userId: a.userId,
      });
      expect(rows.map((r) => r.slug)).toEqual(['a-two', 'a-one']);
      expect(rows.some((r) => r.userId === b.userId)).toBe(false);
      expect(rows.some((r) => r.userId === outsider.userId)).toBe(false);
    });

    it('returns [] when the Personal workspace has no rows', async () => {
      const a = await seedAgent();
      expect(
        await listListingsForUsers({ kind: 'personal', userId: a.userId }),
      ).toEqual([]);
    });

    it('excludes seeded sample and demo fixtures from the company roster', async () => {
      const a = await seedAgent();
      const real = await createListing(a.userId, {
        title: 'real-listing',
        addressFull: '1',
      });
      // Onboarding stamps exactly one is_sample row per user so a solo
      // dashboard is never empty; demo accounts carry is_demo. Neither is real
      // team inventory, so they must not appear in (or inflate) the company
      // roster. Real drafts/other statuses still show, so we only filter the
      // two fixture flags.
      await db.insert(listings).values({
        userId: a.userId,
        slug: `sample-${rnd()}`,
        status: 'active',
        isSample: true,
        addressFull: 'seeded-sample',
      });
      await db.insert(listings).values({
        userId: a.userId,
        slug: `demo-${rnd()}`,
        status: 'active',
        isDemo: true,
        addressFull: 'demo-content',
      });

      const rows = await listListingsForUsers({
        kind: 'personal',
        userId: a.userId,
      });
      expect(rows.map((r) => r.slug)).toEqual([real.slug]);
    });
  });

  describe('getListingForViewers', () => {
    it('returns a listing in the requested Personal scope', async () => {
      const manager = await seedAgent();
      const member = await seedAgent();
      const owned = await createListing(manager.userId, {
        title: 'member-listing',
        addressFull: 'Av. Corrientes 1234',
      });

      const found = await getListingForViewers(
        { kind: 'personal', userId: manager.userId },
        owned.id,
      );
      expect(found?.id).toBe(owned.id);
      expect(found?.addressFull).toBe('Av. Corrientes 1234');
    });

    it('returns null for a listing owned by someone outside the set', async () => {
      const manager = await seedAgent();
      const outsider = await seedAgent();
      const foreign = await createListing(outsider.userId, {
        title: 'foreign',
        addressFull: 'not yours',
      });

      expect(
        await getListingForViewers(
          { kind: 'personal', userId: manager.userId },
          foreign.id,
        ),
      ).toBeNull();
    });

    it('returns null when the id is absent from the workspace', async () => {
      const a = await seedAgent();
      const owned = await createListing(a.userId, {
        title: 'x',
        addressFull: '1',
      });
      expect(
        await getListingForViewers(
          { kind: 'personal', userId: crypto.randomUUID() },
          owned.id,
        ),
      ).toBeNull();
    });

    it('returns null for a seeded sample listing even when owned by a member', async () => {
      const manager = await seedAgent();
      const member = await seedAgent();
      const [sample] = await db
        .insert(listings)
        .values({
          userId: member.userId,
          slug: `sample-${rnd()}`,
          status: 'active',
          isSample: true,
          addressFull: 'seeded-sample',
        })
        .returning();

      // The sample is owned by a member of the set, but it is a seeded fixture,
      // not real inventory, so a guessed sample id can never open as a company
      // listing detail.
      expect(
        await getListingForViewers(
          { kind: 'personal', userId: member.userId },
          sample!.id,
        ),
      ).toBeNull();
    });
  });

  describe('getListingByPublicSlug', () => {
    it('exposes the agent trust-signal fields on the full payload', async () => {
      const { userId, slug } = await seedAgent();
      await upsertAgentProfile(userId, {
        slug,
        displayName: 'Demo',
        personalWhatsappE164: '+5491155555555',
        licenseNumber: 'MAT 4567',
        areasServed: ['Caballito', 'Flores'],
        instagramHandle: 'demo.realty',
        tiktokHandle: 'demorealty',
        businessHours: 'Lun–Sáb 10–19',
        timezone: 'America/Argentina/Buenos_Aires',
      });
      const listing = await createListing(userId, {
        title: 'Pub',
        status: 'active',
        addressFull: 'Av. Rivadavia 5000',
      });
      await publishListing(listing.id);
      const row = await getListingByPublicSlug(listing.publicSlug!);
      expect(row).not.toBeNull();
      expect(row?.agentLicenseNumber).toBe('MAT 4567');
      expect(row?.agentAreasServed).toEqual(['Caballito', 'Flores']);
      expect(row?.agentInstagram).toBe('demo.realty');
      expect(row?.agentTiktok).toBe('demorealty');
      expect(row?.agentBusinessHours).toBe('Lun–Sáb 10–19');
      expect(row?.agentTimezone).toBe('America/Argentina/Buenos_Aires');
    });
  });

  describe('listPublicListingPhotos', () => {
    it('exact-id lookup cannot merge reused Personal and Team slugs', async () => {
      const owner = await seedAgent('scope-photo-owner');
      const { userId } = await seedAgent('scope-photo-agent');
      const personal = await createListing(userId, {
        title: 'Shared Slug Personal',
        slug: 'shared-workspace-slug',
        status: 'active',
        addressFull: 'Personal address',
      });
      await publishListing(personal.id);
      const { org } = await createOrganization({
        ownerUserId: owner.userId,
        name: 'Photo Scope Team',
      });
      await db.insert(orgMembers).values({
        orgId: org.id,
        userId,
        role: 'agent',
        status: 'active',
      });
      await db
        .update(users)
        .set({ activeOrgId: org.id })
        .where(eq(users.id, userId));
      const team = await createListing(userId, {
        title: 'Shared Slug Team',
        slug: 'shared-workspace-slug',
        status: 'active',
        addressFull: 'Team address',
      });
      expect(team.orgId).toBe(org.id);
      await publishListing(team.id);
      await db.insert(listingPhotos).values([
        {
          listingId: personal.id,
          r2Key: 'private/personal-photo.jpg',
          orderIndex: 0,
          isPublic: true,
        },
        {
          listingId: team.id,
          r2Key: 'team/team-photo.jpg',
          orderIndex: 0,
          isPublic: true,
        },
      ]);

      const [photos, ambiguousLegacyPhotos, ambiguousLegacyListing] =
        await Promise.all([
          listPublicListingPhotosById(team.id),
          listPublicListingPhotos('scope-photo-agent', 'shared-workspace-slug'),
          getListingPublicBySlug('scope-photo-agent', 'shared-workspace-slug'),
        ]);

      expect(photos.map((photo) => photo.r2Key)).toEqual([
        'team/team-photo.jpg',
      ]);
      expect(ambiguousLegacyPhotos).toEqual([]);
      expect(ambiguousLegacyListing).toBeNull();
    });

    it('exposes isAiEnhanced=true for photos with touchedUpR2Key set, false otherwise', async () => {
      const { userId, slug } = await seedAgent();
      const listing = await createListing(userId, {
        title: 'AI Photo Test',
        status: 'active',
        addressFull: 'Av. Corrientes 1000',
      });
      await publishListing(listing.id);

      const [touchedUp, plain] = await db
        .insert(listingPhotos)
        .values([
          {
            listingId: listing.id,
            r2Key: 'original-key',
            touchedUpR2Key: 'touched-up-key',
            orderIndex: 0,
            isPublic: true,
          },
          {
            listingId: listing.id,
            r2Key: 'plain-key',
            orderIndex: 1,
            isPublic: true,
          },
        ])
        .returning();
      if (!touchedUp || !plain) throw new Error('seed failed');

      const photos = await listPublicListingPhotos(slug, listing.slug);
      expect(photos.find((p) => p.id === touchedUp.id)!.isAiEnhanced).toBe(
        true,
      );
      expect(photos.find((p) => p.id === plain.id)!.isAiEnhanced).toBe(false);
    });

    it('uses the touchedUpR2Key as the rendered r2Key when set', async () => {
      const { userId, slug } = await seedAgent();
      const listing = await createListing(userId, {
        title: 'AI Photo R2Key Test',
        status: 'active',
        addressFull: 'Av. Corrientes 2000',
      });
      await publishListing(listing.id);

      const [photo] = await db
        .insert(listingPhotos)
        .values({
          listingId: listing.id,
          r2Key: 'original-key',
          touchedUpR2Key: 'touched-up-key',
          orderIndex: 0,
          isPublic: true,
        })
        .returning();
      if (!photo) throw new Error('seed failed');

      const photos = await listPublicListingPhotos(slug, listing.slug);
      expect(photos[0]?.r2Key).toBe('touched-up-key');
    });

    it('returns only isPublic=true photos in order', async () => {
      const { userId, slug } = await seedAgent();
      const listing = await createListing(userId, {
        title: 'Public Photos Only',
        status: 'active',
        addressFull: 'Av. Corrientes 3000',
      });
      await publishListing(listing.id);

      await db.insert(listingPhotos).values([
        {
          listingId: listing.id,
          r2Key: 'pub-1',
          orderIndex: 0,
          isPublic: true,
        },
        {
          listingId: listing.id,
          r2Key: 'priv-1',
          orderIndex: 1,
          isPublic: false,
        },
        {
          listingId: listing.id,
          r2Key: 'pub-2',
          orderIndex: 2,
          isPublic: true,
        },
      ]);

      const photos = await listPublicListingPhotos(slug, listing.slug);
      expect(photos).toHaveLength(2);
      expect(photos.map((p) => p.r2Key)).toEqual(['pub-1', 'pub-2']);
    });
  });

  describe('getCoverPhotos', () => {
    it('returns the lowest-orderIndex photo per listing', async () => {
      const { userId } = await seedAgent();
      const a = await createListing(userId, { title: 'A', addressFull: '1' });
      const b = await createListing(userId, { title: 'B', addressFull: '2' });
      // Insert out of order to prove ordering, not insertion sequence, wins.
      await db.insert(listingPhotos).values([
        { listingId: a.id, r2Key: 'a-second', orderIndex: 1 },
        { listingId: a.id, r2Key: 'a-cover', orderIndex: 0 },
        { listingId: b.id, r2Key: 'b-cover', orderIndex: 0 },
      ]);

      const cover = await getCoverPhotos([a.id, b.id]);
      expect(cover[a.id]).toBe('a-cover');
      expect(cover[b.id]).toBe('b-cover');
    });

    it('omits listings with no photos and returns {} for empty input', async () => {
      const { userId } = await seedAgent();
      const withPhoto = await createListing(userId, {
        title: 'P',
        addressFull: '1',
      });
      const noPhoto = await createListing(userId, {
        title: 'NP',
        addressFull: '2',
      });
      await db.insert(listingPhotos).values({
        listingId: withPhoto.id,
        r2Key: 'cover',
        orderIndex: 0,
      });

      const cover = await getCoverPhotos([withPhoto.id, noPhoto.id]);
      expect(cover[withPhoto.id]).toBe('cover');
      expect(noPhoto.id in cover).toBe(false);

      expect(await getCoverPhotos([])).toEqual({});
    });
  });

  describe('getListingPhotoSummaries', () => {
    it('returns cover r2Key and public photo count per listing', async () => {
      const { userId } = await seedAgent();
      const a = await createListing(userId, { title: 'A', addressFull: '1' });
      const b = await createListing(userId, { title: 'B', addressFull: '2' });
      await db.insert(listingPhotos).values([
        { listingId: a.id, r2Key: 'a-second', orderIndex: 1, isPublic: true },
        { listingId: a.id, r2Key: 'a-cover', orderIndex: 0, isPublic: true },
        { listingId: a.id, r2Key: 'a-private', orderIndex: 2, isPublic: false },
        { listingId: b.id, r2Key: 'b-cover', orderIndex: 0, isPublic: true },
      ]);

      const summaries = await getListingPhotoSummaries([a.id, b.id], {
        publicOnly: true,
      });
      expect(summaries[a.id]).toEqual({ r2Key: 'a-cover', photoCount: 2 });
      expect(summaries[b.id]).toEqual({ r2Key: 'b-cover', photoCount: 1 });
    });
  });

  describe('getPublicVideoBySlug', () => {
    async function seedReadyVideo(opts: {
      userId: string;
      listingId: string | null;
      publicSlug: string;
      metaAddress: string;
    }): Promise<void> {
      await db.insert(videos).values({
        userId: opts.userId,
        listingId: opts.listingId,
        status: 'ready',
        inputType: 'upload',
        sourcePhotos: ['x'],
        publicSlug: opts.publicSlug,
        listingMeta: {
          address: opts.metaAddress,
          price: 'USD 100,000',
          beds: 2,
          baths: 1,
          sqm: 50,
        },
        outputMasterR2Key: 'out/master.mp4',
      });
    }

    it('derives a public title from the live listing and never returns the private full address', async () => {
      const { userId } = await seedAgent();
      const [l] = await db
        .insert(listings)
        .values({
          userId,
          slug: `s-${rnd()}`,
          publicSlug: `pub-${rnd()}`,
          status: 'active',
          isPublished: true,
          addressFull: '742 Evergreen Terrace',
          addressPublicPart: null,
          neighborhood: 'Palermo',
          propertyType: 'apartment',
          priceCents: 10_000_000,
          currency: 'USD',
        })
        .returning();
      await seedReadyVideo({
        userId,
        listingId: l!.id,
        publicSlug: 'vid-leak',
        metaAddress: '742 Evergreen Terrace',
      });

      const res = await getPublicVideoBySlug('vid-leak');
      expect(res).not.toBeNull();
      expect(res!.listing.address).toBe('Apartment in Palermo');
      expect(res!.listing.address).not.toContain('Evergreen');
    });

    it('returns null for a draft listing video', async () => {
      const { userId } = await seedAgent();
      const [l] = await db
        .insert(listings)
        .values({
          userId,
          slug: `s-${rnd()}`,
          publicSlug: `pub-${rnd()}`,
          status: 'draft',
          isPublished: true,
          addressFull: 'x',
          neighborhood: 'Palermo',
          propertyType: 'apartment',
        })
        .returning();
      await seedReadyVideo({
        userId,
        listingId: l!.id,
        publicSlug: 'vid-draft',
        metaAddress: 'Palermo',
      });
      expect(await getPublicVideoBySlug('vid-draft')).toBeNull();
    });

    it('returns null for a sample listing video', async () => {
      const { userId } = await seedAgent();
      const [l] = await db
        .insert(listings)
        .values({
          userId,
          slug: `s-${rnd()}`,
          publicSlug: `pub-${rnd()}`,
          status: 'active',
          isPublished: true,
          isSample: true,
          addressFull: 'x',
          neighborhood: 'Palermo',
          propertyType: 'apartment',
        })
        .returning();
      await seedReadyVideo({
        userId,
        listingId: l!.id,
        publicSlug: 'vid-sample',
        metaAddress: 'Palermo',
      });
      expect(await getPublicVideoBySlug('vid-sample')).toBeNull();
    });

    it('returns null for a demo listing video', async () => {
      const { userId } = await seedAgent();
      const [l] = await db
        .insert(listings)
        .values({
          userId,
          slug: `s-${rnd()}`,
          publicSlug: `pub-${rnd()}`,
          status: 'active',
          isPublished: true,
          isDemo: true,
          addressFull: 'x',
          neighborhood: 'Palermo',
          propertyType: 'apartment',
        })
        .returning();
      await seedReadyVideo({
        userId,
        listingId: l!.id,
        publicSlug: 'vid-demo',
        metaAddress: 'Palermo',
      });
      expect(await getPublicVideoBySlug('vid-demo')).toBeNull();
    });

    it('does NOT serve an orphan video after the linked listing is deleted', async () => {
      const { userId } = await seedAgent();
      await seedReadyVideo({
        userId,
        listingId: null,
        publicSlug: 'vid-orphan',
        metaAddress: '742 Evergreen Terrace',
      });

      expect(await getPublicVideoBySlug('vid-orphan')).toBeNull();
    });

    it('enforces per-field visibility: hidden beds/baths/sqm are nulled while price stays live', async () => {
      const { userId } = await seedAgent();
      const [l] = await db
        .insert(listings)
        .values({
          userId,
          slug: `s-${rnd()}`,
          publicSlug: `pub-${rnd()}`,
          status: 'active',
          isPublished: true,
          propertyType: 'apartment',
          addressFull: '742 Evergreen Terrace',
          neighborhood: 'Palermo',
          beds: 4,
          baths: 3,
          m2: 120,
          priceCents: 10_000_000,
          currency: 'USD',
          market: 'AR',
          fieldVisibility: {
            beds: 'private',
            baths: 'private',
            m2: 'private',
          },
        })
        .returning();
      // The frozen listingMeta carries beds/baths/sqm too — the leak path. The
      // projection must override these regardless of the meta snapshot.
      await seedReadyVideo({
        userId,
        listingId: l!.id,
        publicSlug: 'vid-vis',
        metaAddress: 'Palermo',
      });

      const res = await getPublicVideoBySlug('vid-vis');
      expect(res).not.toBeNull();
      // Hidden fields must not leak (null/undefined either way).
      expect(res!.listing.beds ?? null).toBeNull();
      expect(res!.listing.baths ?? null).toBeNull();
      expect(res!.listing.sqm ?? null).toBeNull();
      // Price / currency are PUBLIC here (not toggled private) so they show;
      // market is a rendering hint and always projects.
      expect(res!.listing.priceCents).toBe(10_000_000);
      expect(res!.listing.currency).toBe('USD');
      expect(res!.listing.market).toBe('AR');
    });

    it('M1: a private price is gated on /v — priceCents/currency nulled and the legacy price string cleared', async () => {
      const { userId } = await seedAgent();
      const [l] = await db
        .insert(listings)
        .values({
          userId,
          slug: `s-${rnd()}`,
          publicSlug: `pub-${rnd()}`,
          status: 'active',
          isPublished: true,
          propertyType: 'apartment',
          addressFull: '742 Evergreen Terrace',
          neighborhood: 'Palermo',
          priceCents: 10_000_000,
          currency: 'USD',
          market: 'AR',
          // "Price on request" — the agent marks price (and currency) private.
          // /p honors this via projectPublic; /v must too (M1 finding).
          fieldVisibility: { priceCents: 'private', currency: 'private' },
        })
        .returning();
      // seedReadyVideo freezes listingMeta.price = 'USD 100,000' — the legacy
      // free-form string leak path that must ALSO be cleared when price is
      // private (not just the structured priceCents).
      await seedReadyVideo({
        userId,
        listingId: l!.id,
        publicSlug: 'vid-price-priv',
        metaAddress: 'Palermo',
      });

      const res = await getPublicVideoBySlug('vid-price-priv');
      expect(res).not.toBeNull();
      expect(res!.listing.priceCents ?? null).toBeNull();
      expect(res!.listing.currency ?? null).toBeNull();
      expect(res!.listing.price).toBe('');
      // Market is a rendering hint, not visibility-gated — it still projects.
      expect(res!.listing.market).toBe('AR');
    });

    it('M1: builds the public title from the projection so a private addressPublicPart/neighborhood never leaks in the /v <h1> or OG card', async () => {
      const { userId } = await seedAgent();
      const slug = `title-priv-${rnd()}`;
      const [l] = await db
        .insert(listings)
        .values({
          userId,
          slug,
          publicSlug: `pub-${rnd()}`,
          status: 'active',
          isPublished: true,
          addressFull: '742 Evergreen Terrace',
          // Agent-curated public part + neighborhood both marked PRIVATE — the
          // raw-row title path would surface these on the public /v surface.
          addressPublicPart: 'Av. Secreta 1234',
          neighborhood: 'Recoleta',
          propertyType: 'apartment',
          priceCents: 10_000_000,
          currency: 'USD',
          fieldVisibility: {
            addressPublicPart: 'private',
            neighborhood: 'private',
            propertyType: 'private',
          },
        })
        .returning();
      await seedReadyVideo({
        userId,
        listingId: l!.id,
        publicSlug: 'vid-title-priv',
        metaAddress: 'Av. Secreta 1234',
      });

      const res = await getPublicVideoBySlug('vid-title-priv');
      expect(res).not.toBeNull();
      // Title must fall back to the generic label — never the private
      // public-part or neighborhood the agent hid, nor the slug.
      expect(res!.listing.address).not.toContain('Secreta');
      expect(res!.listing.address).not.toContain('Recoleta');
      expect(res!.listing.address).toBe('Property');
      const es = await getPublicVideoBySlug('vid-title-priv', 'es-AR');
      expect(es!.listing.address).toBe('Propiedad');
    });

    it('returns operationType on the listing shape so /v can gate price-per-area for rentals', async () => {
      const { userId } = await seedAgent();
      const [l] = await db
        .insert(listings)
        .values({
          userId,
          slug: `s-${rnd()}`,
          publicSlug: `pub-${rnd()}`,
          status: 'active',
          isPublished: true,
          propertyType: 'apartment',
          addressFull: '742 Evergreen Terrace',
          neighborhood: 'Palermo',
          priceCents: 1_500_00,
          currency: 'USD',
          m2: 50,
          market: 'AR',
          operationType: 'rent',
        })
        .returning();
      await seedReadyVideo({
        userId,
        listingId: l!.id,
        publicSlug: 'vid-op-rent',
        metaAddress: 'Palermo',
      });

      const res = await getPublicVideoBySlug('vid-op-rent');
      expect(res).not.toBeNull();
      // The /v loader must surface operationType so the page can suppress the
      // nonsensical monthly-rent ÷ area "valuation" for rentals (the /p guard).
      expect(res!.listing.operationType).toBe('rent');
    });

    it('exposes the business WhatsApp number and never the personal number or account email', async () => {
      const { userId } = await seedAgent(); // seeds agentProfile.personalWhatsappE164 = '+5491155555555'
      await db.insert(whatsappSessions).values({
        userId,
        workJid: '5491145558821@s.whatsapp.net',
      });
      const [l] = await db
        .insert(listings)
        .values({
          userId,
          slug: `s-${rnd()}`,
          publicSlug: `pub-${rnd()}`,
          status: 'active',
          isPublished: true,
          propertyType: 'apartment',
          addressFull: '742 Evergreen Terrace',
          neighborhood: 'Palermo',
          priceCents: 10_000_000,
          currency: 'USD',
        })
        .returning();
      await seedReadyVideo({
        userId,
        listingId: l!.id,
        publicSlug: 'vid-contact',
        metaAddress: 'Palermo',
      });

      const res = await getPublicVideoBySlug('vid-contact');
      expect(res).not.toBeNull();
      expect(res!.agent.phone).toBe('+5491145558821'); // business number
      expect(res!.agent.phone).not.toBe('+5491155555555'); // not personal
      expect(res!.agent).not.toHaveProperty('email');
    });
  });
});
