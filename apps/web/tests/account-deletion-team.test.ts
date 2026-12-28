import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import {
  abortWorkspaceMutationLease,
  acquireWorkspaceMutationLease,
  createOrganization,
  dataCleanupJobs,
  db,
  inviteToOrganization,
  listingImports,
  listingEvents,
  listingPhotos,
  listings,
  marketingPostAssets,
  marketingPosts,
  messages,
  conversations,
  organizations,
  orgInvitations,
  orgMembers,
  users,
  videos,
  viewings,
  workspaceMutationFences,
  type User,
} from '@reeltor/db';

// Account deletion must settle a team owner's org ledger before the org
// cascades. credit_ledger.org_id is ON DELETE RESTRICT, so deleting an owner
// (which cascades the org via owner_user_id) would otherwise abort while
// member-authored pool rows still reference the org. See account-deletion.ts.

vi.mock('@/auth', () => ({
  auth: vi.fn(),
  signOut: vi.fn(async () => undefined),
}));

async function seedUser(): Promise<User> {
  const [u] = await db
    .insert(users)
    .values({
      email: `${Math.random().toString(36).slice(2)}@delete-test.local`,
    })
    .returning();
  return u!;
}

describe('deleteAccount — team owner settlement', () => {
  beforeEach(async () => {
    await db.delete(workspaceMutationFences);
    await db.delete(dataCleanupJobs);
    await db.delete(orgInvitations);
    await db.update(users).set({ activeOrgId: null });
    await db.delete(viewings);
    await db.delete(videos);
    await db.delete(listingImports);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(marketingPostAssets);
    await db.delete(marketingPosts);
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(orgMembers);
    // credit_ledger.org_id RESTRICTs the org delete — clear it first.
    await db.delete(organizations);
    await db.delete(users);
  });

  afterEach(async () => {
    await db.delete(workspaceMutationFences);
    await db.delete(dataCleanupJobs);
    await db.delete(orgInvitations);
    await db.update(users).set({ activeOrgId: null });
    await db.delete(viewings);
    await db.delete(videos);
    await db.delete(listingImports);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(marketingPostAssets);
    await db.delete(marketingPosts);
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(orgMembers);
    // credit_ledger.org_id RESTRICTs the org delete — clear it first.
    await db.delete(organizations);
    await db.delete(users);
  });

  it('asks an owner with teammates to remove them first', async () => {
    const owner = await seedUser();
    const member = await seedUser();
    const { org } = await createOrganization({ ownerUserId: owner.id, name: 'Busy Team' });
    const { ownsTeamWithMembers } = await import('../src/lib/account-deletion');
    await expect(ownsTeamWithMembers(owner.id)).resolves.toBe(false);
    await db.insert(orgMembers).values({ orgId: org.id, userId: member.id, role: 'agent' });
    await expect(ownsTeamWithMembers(owner.id)).resolves.toBe(true);
    await expect(ownsTeamWithMembers(member.id)).resolves.toBe(false);

    await db
      .update(orgMembers)
      .set({ status: 'removed' })
      .where(and(eq(orgMembers.orgId, org.id), eq(orgMembers.userId, member.id)));
    await expect(ownsTeamWithMembers(owner.id)).resolves.toBe(false);
  });

  it('keeps the last administrator', async () => {
    const admin = await seedUser();
    const other = await seedUser();
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, admin.id));
    const { deleteAccount } = await import('../src/lib/account-deletion');
    await expect(deleteAccount(admin.id)).resolves.toEqual({ ok: false, reason: 'last_admin' });
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, other.id));
    await expect(deleteAccount(admin.id)).resolves.toEqual({ ok: true });
  });

  it('refuses to delete an owned workspace while any member has an open mutation', async () => {
    const owner = await seedUser();
    const member = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: owner.id,
      name: 'Fenced Owner Delete Team',
    });
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: member.id,
      role: 'agent',
    });
    await db.update(users).set({ activeOrgId: org.id }).where(eq(users.id, member.id));
    const lease = await acquireWorkspaceMutationLease(member.id, {
      kind: 'stripe',
      operationKey: randomUUID(),
      reservedTtlMs: 30_000,
    });

    const { deleteAccount } = await import('../src/lib/account-deletion');
    await expect(deleteAccount(owner.id)).resolves.toEqual({
      ok: false,
      reason: 'workspace_mutation_in_progress',
    });
    expect(await db.select().from(users).where(eq(users.id, owner.id))).toHaveLength(1);
    expect(await db.select().from(organizations).where(eq(organizations.id, org.id))).toHaveLength(1);

    await abortWorkspaceMutationLease(lease);
  });

  it('deletes an owner org with member-assigned Team content and inventories every provider asset', async () => {
    const owner = await seedUser();
    const member = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: owner.id,
      name: 'Owner Media Erasure Team',
    });
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: member.id,
      role: 'agent',
    });

    const [listing] = await db
      .insert(listings)
      .values({
        userId: member.id,
        orgId: org.id,
        slug: `owner-media-${randomUUID()}`,
        addressFull: 'Member-assigned Team listing',
      })
      .returning();
    const teamKeys = {
      photo: `users/${member.id}/team/photo.jpg`,
      touched: `users/${member.id}/team/photo.touchup.jpg`,
      source: `uploads/${member.id}/team/video-source.jpg`,
      master: `users/${member.id}/team/master.mp4`,
      portrait: `users/${member.id}/team/portrait.mp4`,
      square: `users/${member.id}/team/square.mp4`,
      vertical: `users/${member.id}/team/vertical.mp4`,
      imported: `uploads/${member.id}/team/import.jpg`,
      marketingHero: `users/${member.id}/team/marketing-hero.jpg`,
      marketingSquare: `users/${member.id}/team/marketing-square.jpg`,
      marketingVertical: `users/${member.id}/team/marketing-vertical.jpg`,
      marketingAsset: `users/${member.id}/team/marketing-asset.jpg`,
      message: `users/${member.id}/team/message.jpg`,
    };
    await db.insert(listingPhotos).values({
      listingId: listing!.id,
      r2Key: teamKeys.photo,
      touchedUpR2Key: teamKeys.touched,
    });
    const [video] = await db
      .insert(videos)
      .values({
        userId: member.id,
        orgId: org.id,
        listingId: listing!.id,
        inputType: 'upload',
        sourcePhotos: [teamKeys.source],
        outputMasterR2Key: teamKeys.master,
        outputPortraitR2Key: teamKeys.portrait,
        r2Key1x1: teamKeys.square,
        r2Key9x16: teamKeys.vertical,
        outputStreamableUrl: 'https://streamable.com/owner-team-legacy',
      })
      .returning();
    const [listingImport] = await db
      .insert(listingImports)
      .values({
        userId: member.id,
        orgId: org.id,
        sourceUrl: 'https://example.test/team-listing',
        payload: {
          downloadedPhotos: [
            { sourceUrl: 'https://example.test/photo.jpg', r2Key: teamKeys.imported },
          ],
        },
      })
      .returning();
    const marketingPostId = randomUUID();
    await db.insert(marketingPosts).values({
      id: marketingPostId,
      userId: member.id,
      orgId: org.id,
      listingId: listing!.id,
      template: 'listing_card',
      heroPhotoR2Key: teamKeys.marketingHero,
      r2Key1x1: teamKeys.marketingSquare,
      r2Key9x16: teamKeys.marketingVertical,
    });
    await db.insert(marketingPostAssets).values({
      postId: marketingPostId,
      aspect: 'story',
      r2Key: teamKeys.marketingAsset,
      width: 1080,
      height: 1920,
    });
    const [conversation] = await db
      .insert(conversations)
      .values({
        userId: member.id,
        orgId: org.id,
        listingId: listing!.id,
        buyerJid: `${randomUUID()}@s.whatsapp.net`,
      })
      .returning();
    await db.insert(messages).values({
      conversationId: conversation!.id,
      direction: 'in',
      media: { r2Key: teamKeys.message },
    });

    const { deleteAccount } = await import('../src/lib/account-deletion');
    expect(await deleteAccount(owner.id)).toEqual({ ok: true });

    expect(
      await db.select().from(organizations).where(eq(organizations.id, org.id)),
    ).toHaveLength(0);
    expect(
      await db.select().from(listings).where(eq(listings.id, listing!.id)),
    ).toHaveLength(0);
    expect(
      await db.select().from(videos).where(eq(videos.id, video!.id)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(listingImports)
        .where(eq(listingImports.id, listingImport!.id)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(marketingPosts)
        .where(eq(marketingPosts.id, marketingPostId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(conversations)
        .where(eq(conversations.id, conversation!.id)),
    ).toHaveLength(0);
    expect(
      await db.select().from(users).where(eq(users.id, member.id)),
    ).toHaveLength(1);

    const jobs = await db
      .select({ kind: dataCleanupJobs.kind, payload: dataCleanupJobs.payload })
      .from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.userIdSnapshot, owner.id));
    const r2Job = jobs.find((job) => job.kind === 'r2_delete');
    expect(r2Job).toBeDefined();
    expect((r2Job!.payload as { keys: string[] }).keys).toEqual(
      expect.arrayContaining(Object.values(teamKeys)),
    );
    expect(jobs.map((job) => job.payload)).toContainEqual({
      provider: 'streamable',
      shortcode: 'owner-team-legacy',
    });
  });

  it('locks an owned Team scope before media inventory so member writes cannot orphan assets', async () => {
    const owner = await seedUser();
    const member = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: owner.id,
      name: 'Owner Media Fence Team',
    });
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: member.id,
      role: 'agent',
    });

    let reached!: () => void;
    let release!: () => void;
    const collected = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const continueDeletion = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { deleteAccount } = await import('../src/lib/account-deletion');
    const deletion = deleteAccount(owner.id, {
      afterMediaCollectionForTests: async () => {
        reached();
        await continueDeletion;
      },
    });
    await collected;

    const lateKey = `users/${member.id}/team/late-photo.jpg`;
    let insertSettled = false;
    const insertion = db
      .transaction(async (tx) => {
        const [listing] = await tx
          .insert(listings)
          .values({
            userId: member.id,
            orgId: org.id,
            slug: `late-team-${randomUUID()}`,
            addressFull: 'Must not slip past owner erasure inventory',
          })
          .returning();
        await tx.insert(listingPhotos).values({
          listingId: listing!.id,
          r2Key: lateKey,
        });
      })
      .then(
        () => {
          insertSettled = true;
          return { ok: true as const };
        },
        (err: unknown) => {
          insertSettled = true;
          return { ok: false as const, err };
        },
      );
    let wasBlocked = false;
    try {
      await new Promise((resolve) => setTimeout(resolve, 40));
      wasBlocked = !insertSettled;
    } finally {
      // Never leave the account-deletion transaction parked if this regression
      // fails; doing so would poison later DB-backed tests with lock timeouts.
      release();
    }
    expect(wasBlocked).toBe(true);
    expect(await deletion).toEqual({ ok: true });
    expect((await insertion).ok).toBe(false);
    const cleanup = await db
      .select({ payload: dataCleanupJobs.payload })
      .from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.userIdSnapshot, owner.id));
    expect(
      cleanup.some((job) =>
        (job.payload as { keys?: string[] }).keys?.includes(lateKey),
      ),
    ).toBe(false);
  });

  it('resolves overlapping Team viewings while preserving the confirmed booking', async () => {
    const owner = await seedUser();
    const member = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: owner.id,
      name: 'Viewing Handoff Team',
    });
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: member.id,
      role: 'agent',
    });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, member.id));
    const startAt = new Date('2030-01-02T15:00:00Z');
    const endAt = new Date('2030-01-02T16:00:00Z');
    const [ownerHold] = await db
      .insert(viewings)
      .values({
        userId: owner.id,
        orgId: org.id,
        startAt,
        endAt,
        status: 'pending',
        source: 'public_page',
      })
      .returning();
    const [memberConfirmed] = await db
      .insert(viewings)
      .values({
        userId: member.id,
        orgId: org.id,
        startAt,
        endAt,
        status: 'confirmed',
        source: 'whatsapp_ai',
      })
      .returning();

    const { deleteAccount } = await import('../src/lib/account-deletion');
    expect(await deleteAccount(member.id)).toEqual({ ok: true });

    const rows = await db
      .select()
      .from(viewings)
      .where(eq(viewings.orgId, org.id));
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: ownerHold!.id,
          userId: owner.id,
          status: 'cancelled',
        }),
        expect.objectContaining({
          id: memberConfirmed!.id,
          userId: owner.id,
          status: 'confirmed',
        }),
      ]),
    );
  });

  it('serializes a concurrent Team root insert behind the user deletion lock', async () => {
    const owner = await seedUser();
    const member = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: owner.id,
      name: 'Deletion Lock Team',
    });
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: member.id,
      role: 'agent',
    });

    let reached!: () => void;
    let release!: () => void;
    const locked = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const continueDeletion = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { deleteAccount } = await import('../src/lib/account-deletion');
    const deletion = deleteAccount(member.id, {
      afterUserLockForTests: async () => {
        reached();
        await continueDeletion;
      },
    });
    await locked;

    let insertSettled = false;
    const concurrentInsert = db
      .insert(listings)
      .values({
        userId: member.id,
        orgId: org.id,
        slug: 'cannot-slip-through',
        addressFull: 'Blocked St',
      })
      .then(
        () => {
          insertSettled = true;
          return { ok: true as const };
        },
        (err: unknown) => {
          insertSettled = true;
          return { ok: false as const, err };
        },
      );
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(insertSettled).toBe(false);

    release();
    expect(await deletion).toEqual({ ok: true });
    const insertResult = await concurrentInsert;
    expect(insertResult.ok).toBe(false);
    expect(
      await db
        .select()
        .from(listings)
        .where(eq(listings.slug, 'cannot-slip-through')),
    ).toHaveLength(0);
  });

  it('serializes concurrent owner and member deletion without deadlock or Team data loss', async () => {
    const owner = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: owner.id,
      name: 'Concurrent Delete Team',
    });
    const member = await seedUser();
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: member.id,
      role: 'agent',
    });
    const [teamListing] = await db
      .insert(listings)
      .values({
        userId: member.id,
        orgId: org.id,
        slug: `concurrent-delete-${randomUUID()}`,
        addressFull: 'Concurrent delete inventory',
      })
      .returning();
    const { deleteAccount } = await import('../src/lib/account-deletion');
    let releaseMember!: () => void;
    const mayContinue = new Promise<void>((resolve) => {
      releaseMember = resolve;
    });
    let reportMemberInventoryLocked!: () => void;
    const memberInventoryLocked = new Promise<void>((resolve) => {
      reportMemberInventoryLocked = resolve;
    });

    const memberDeletion = deleteAccount(member.id, {
      // This barrier is deliberately after Team media rows are locked. Before
      // the global user-lock order, owner deletion could then lock the owner
      // user and wait on these rows while member reassignment waited on that
      // owner user — the exact PostgreSQL deadlock this regression guards.
      afterMediaCollectionForTests: async () => {
        reportMemberInventoryLocked();
        await mayContinue;
      },
    });
    await memberInventoryLocked;
    const ownerDeletion = deleteAccount(owner.id);
    releaseMember();

    const outcomes = await Promise.race([
      Promise.all([memberDeletion, ownerDeletion]),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('concurrent deletion deadlocked')), 5_000),
      ),
    ]);
    expect(outcomes).toEqual([{ ok: true }, { ok: true }]);
    expect(
      await db
        .select()
        .from(listings)
        .where(eq(listings.id, teamListing!.id)),
    ).toHaveLength(0);
    expect(
      await db.select().from(organizations).where(eq(organizations.id, org.id)),
    ).toHaveLength(0);
    expect(
      await db.select().from(users).where(eq(users.id, member.id)),
    ).toHaveLength(0);
    expect(
      await db.select().from(users).where(eq(users.id, owner.id)),
    ).toHaveLength(0);
  });

  it('locks Personal media parents after collection so a photo cannot be orphaned', async () => {
    const user = await seedUser();
    const [listing] = await db
      .insert(listings)
      .values({
        userId: user.id,
        slug: 'personal-media-lock',
        addressFull: 'Media St',
      })
      .returning();
    let reached!: () => void;
    let release!: () => void;
    const collected = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const continueDeletion = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { deleteAccount } = await import('../src/lib/account-deletion');
    const deletion = deleteAccount(user.id, {
      afterMediaCollectionForTests: async () => {
        reached();
        await continueDeletion;
      },
    });
    await collected;

    let insertSettled = false;
    const insertion = db
      .insert(listingPhotos)
      .values({ listingId: listing!.id, r2Key: 'late/personal-photo.jpg' })
      .then(
        () => {
          insertSettled = true;
          return { ok: true as const };
        },
        (err: unknown) => {
          insertSettled = true;
          return { ok: false as const, err };
        },
      );
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(insertSettled).toBe(false);

    release();
    expect(await deletion).toEqual({ ok: true });
    expect((await insertion).ok).toBe(false);
    expect(
      await db
        .select()
        .from(listingPhotos)
        .where(eq(listingPhotos.r2Key, 'late/personal-photo.jpg')),
    ).toHaveLength(0);
  });

  it('deleting a NON-owner member succeeds without Stripe seat_reconcile jobs', async () => {
    const owner = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: owner.id,
      name: 'Seat Del Team',
    });
    const member = await seedUser();
    await db
      .insert(orgMembers)
      .values({ orgId: org.id, userId: member.id, role: 'agent' });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, member.id));

    const { deleteAccount } = await import('../src/lib/account-deletion');
    const res = await deleteAccount(member.id);
    expect(res).toEqual({ ok: true });

    const jobs = await db
      .select({ kind: dataCleanupJobs.kind, payload: dataCleanupJobs.payload })
      .from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.userIdSnapshot, member.id));
    const seatJobs = jobs.filter((j) => j.kind === 'seat_reconcile');
    expect(seatJobs).toHaveLength(0);
  });

  it('preserves and reassigns Team records while deleting only Personal records', async () => {
    const owner = await seedUser();
    const { org } = await createOrganization({
      ownerUserId: owner.id,
      name: 'Durable Team Inventory',
    });
    const member = await seedUser();
    await db.insert(orgMembers).values({
      orgId: org.id,
      userId: member.id,
      role: 'agent',
    });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, member.id));
    const [teamListing, personalListing] = await db
      .insert(listings)
      .values([
        {
          userId: member.id,
          orgId: org.id,
          slug: `team-${randomUUID()}`,
          addressFull: 'Team-owned inventory',
        },
        {
          userId: member.id,
          orgId: null,
          slug: `personal-${randomUUID()}`,
          addressFull: 'Personal inventory',
        },
      ])
      .returning();
    const [teamEvent, personalEvent] = await db
      .insert(listingEvents)
      .values([
        {
          listingId: teamListing!.id,
          userId: member.id,
          kind: 'view',
          visitorHash: `team-${randomUUID()}`,
        },
        {
          listingId: personalListing!.id,
          userId: member.id,
          kind: 'view',
          visitorHash: `personal-${randomUUID()}`,
        },
      ])
      .returning();
    const [teamVideo, personalVideo] = await db
      .insert(videos)
      .values([
        {
          userId: member.id,
          orgId: org.id,
          inputType: 'upload',
          outputStreamableUrl: 'https://streamable.com/team-survives',
        },
        {
          userId: member.id,
          orgId: null,
          inputType: 'upload',
          outputStreamableUrl: 'https://streamable.com/personal-erased',
        },
      ])
      .returning();

    const { deleteAccount } = await import('../src/lib/account-deletion');
    expect(await deleteAccount(member.id)).toEqual({ ok: true });

    expect(
      await db
        .select()
        .from(listings)
        .where(eq(listings.id, personalListing!.id)),
    ).toHaveLength(0);
    const preserved = await db
      .select()
      .from(listings)
      .where(eq(listings.id, teamListing!.id));
    expect(preserved).toHaveLength(1);
    expect(preserved[0]).toMatchObject({
      orgId: org.id,
      userId: owner.id,
    });
    expect(
      await db
        .select()
        .from(listingEvents)
        .where(eq(listingEvents.id, personalEvent!.id)),
    ).toHaveLength(0);
    const preservedEvents = await db
      .select()
      .from(listingEvents)
      .where(eq(listingEvents.id, teamEvent!.id));
    expect(preservedEvents).toHaveLength(1);
    expect(preservedEvents[0]?.userId).toBe(owner.id);
    expect(
      await db.select().from(videos).where(eq(videos.id, personalVideo!.id)),
    ).toHaveLength(0);
    const preservedVideos = await db
      .select()
      .from(videos)
      .where(eq(videos.id, teamVideo!.id));
    expect(preservedVideos).toEqual([
      expect.objectContaining({ orgId: org.id, userId: owner.id }),
    ]);
    const providerJobs = await db
      .select({ payload: dataCleanupJobs.payload })
      .from(dataCleanupJobs)
      .where(
        and(
          eq(dataCleanupJobs.userIdSnapshot, member.id),
          eq(dataCleanupJobs.kind, 'provider_delete'),
        ),
      );
    expect(providerJobs.map((job) => job.payload)).toContainEqual({
      provider: 'streamable',
      shortcode: 'personal-erased',
    });
    expect(providerJobs.map((job) => job.payload)).not.toContainEqual({
      provider: 'streamable',
      shortcode: 'team-survives',
    });
  });

});
