import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './client';
import { changeMemberRole } from './org';
import {
  dataCleanupJobs,
  orgMembers,
  organizations,
  users,
  workspaceUploadIntents,
} from './schema';
import {
  consumeWorkspaceUploadIntent,
  issueWorkspaceUploadIntent,
  markWorkspaceUploadIntentProviderInFlight,
  releaseWorkspaceUploadIntentReservation,
  reserveWorkspaceUploadIntent,
  WORKSPACE_UPLOAD_CLEANUP_SAFETY_MS,
  WorkspaceUploadViewerError,
} from './workspace-upload-intents';

function unique(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

async function seedTeamMember(role: 'agent' | 'viewer') {
  const [owner] = await db.insert(users).values({
    email: `${unique('upload-owner')}@test.local`,
  }).returning();
  const [member] = await db.insert(users).values({
    email: `${unique('upload-member')}@test.local`,
  }).returning();
  if (!owner || !member) throw new Error('user seed failed');
  const [org] = await db.insert(organizations).values({
    name: 'Upload Team',
    slug: unique('upload-team'),
    ownerUserId: owner.id,
  }).returning();
  if (!org) throw new Error('organization seed failed');
  await db.insert(orgMembers).values([
    { orgId: org.id, userId: owner.id, role: 'manager', status: 'active' },
    { orgId: org.id, userId: member.id, role, status: 'active' },
  ]);
  await db.update(users).set({ activeOrgId: org.id }).where(eq(users.id, member.id));
  return { owner, member, org };
}

describe('workspace upload intents', () => {
  beforeEach(async () => {
    await db.delete(workspaceUploadIntents);
    await db.delete(dataCleanupJobs);
    await db.update(users).set({ activeOrgId: null });
    await db.delete(orgMembers);
    await db.delete(organizations);
    await db.delete(users);
  });

  afterEach(async () => {
    await db.delete(workspaceUploadIntents);
    await db.delete(dataCleanupJobs);
  });

  it('denies Viewer issuance at the authoritative service boundary', async () => {
    const { owner, member } = await seedTeamMember('viewer');

    await expect(issueWorkspaceUploadIntent(member.id, {
      purpose: 'generic',
      objectKey: `uploads/${member.id}/${crypto.randomUUID()}.jpg`,
      expectedContentType: 'image/jpeg',
      expectedBytes: 1024,
      expiresInMs: 10 * 60_000,
    })).rejects.toBeInstanceOf(WorkspaceUploadViewerError);

    expect(await db.select().from(workspaceUploadIntents)).toEqual([]);
    expect(await db.select().from(dataCleanupJobs)).toEqual([]);
  });

  it('captures authoritative scope and schedules deterministic orphan cleanup', async () => {
    const { owner, member, org } = await seedTeamMember('agent');
    const objectKey = `uploads/${member.id}/${crypto.randomUUID()}.jpg`;

    const issued = await issueWorkspaceUploadIntent(member.id, {
      purpose: 'generic',
      objectKey,
      expectedContentType: 'image/jpeg',
      expectedBytes: 2048,
      expiresInMs: 10 * 60_000,
    });

    expect(issued).toMatchObject({
      userIdSnapshot: member.id,
      capturedScopeKind: 'organization',
      capturedOrgId: org.id,
      capturedRole: 'agent',
      authorityEpoch: 0n,
      objectKey,
      purpose: 'generic',
      expectedContentType: 'image/jpeg',
      expectedBytes: 2048,
      status: 'issued',
    });
    expect(issued.intentToken).toMatch(/^[0-9a-f-]{36}$/);
    expect(issued.cleanupJobId).toBe(issued.id);
    expect(issued.expiresAt.getTime() - issued.issuedAt.getTime()).toBe(10 * 60_000);

    const [cleanup] = await db.select().from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.id, issued.id));
    expect(cleanup).toMatchObject({
      id: issued.id,
      userIdSnapshot: member.id,
      kind: 'r2_delete',
      status: 'pending',
      attempts: 0,
      payload: { keys: [objectKey], reason: 'unconsumed_upload_intent' },
    });
    expect(cleanup?.availableAt.getTime()).toBe(
      issued.expiresAt.getTime() + WORKSPACE_UPLOAD_CLEANUP_SAFETY_MS,
    );
  });

  it('consumes a valid intent atomically with its domain write and cancels cleanup', async () => {
    const { owner, member } = await seedTeamMember('agent');
    const objectKey = `uploads/${member.id}/${crypto.randomUUID()}.jpg`;
    const issued = await issueWorkspaceUploadIntent(member.id, {
      purpose: 'generic',
      objectKey,
      expectedContentType: 'image/jpeg',
      expectedBytes: 4096,
      expiresInMs: 10 * 60_000,
    });

    const result = await db.transaction(async (tx) => {
      const consumed = await consumeWorkspaceUploadIntent(tx, {
        userId: member.id,
        intentToken: issued.intentToken,
        purpose: 'generic',
        objectKey,
        observedContentType: 'image/jpeg',
        observedBytes: 4096,
      });
      if (!consumed.ok) return consumed;
      await tx.update(users).set({ brandName: 'Intent committed' })
        .where(eq(users.id, member.id));
      return consumed;
    });

    expect(result).toMatchObject({ ok: true });
    const [stored] = await db.select().from(workspaceUploadIntents)
      .where(eq(workspaceUploadIntents.id, issued.id));
    expect(stored).toMatchObject({
      status: 'consumed',
      cleanupJobId: null,
      quarantinedAt: null,
    });
    expect(stored?.consumedAt).toBeInstanceOf(Date);
    expect(await db.select().from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.id, issued.id))).toEqual([]);
    expect((await db.select().from(users).where(eq(users.id, member.id)))[0]?.brandName)
      .toBe('Intent committed');
  });

  it('rolls consumption back when the surrounding domain transaction fails', async () => {
    const { owner, member } = await seedTeamMember('agent');
    const objectKey = `uploads/${member.id}/${crypto.randomUUID()}.jpg`;
    const issued = await issueWorkspaceUploadIntent(member.id, {
      purpose: 'generic',
      objectKey,
      expectedContentType: 'image/jpeg',
      expectedBytes: 512,
      expiresInMs: 10 * 60_000,
    });

    await expect(db.transaction(async (tx) => {
      const consumed = await consumeWorkspaceUploadIntent(tx, {
        userId: member.id,
        intentToken: issued.intentToken,
        purpose: 'generic',
        objectKey,
        observedContentType: 'image/jpeg',
        observedBytes: 512,
      });
      expect(consumed.ok).toBe(true);
      throw new Error('domain write failed');
    })).rejects.toThrow('domain write failed');

    expect((await db.select().from(workspaceUploadIntents)
      .where(eq(workspaceUploadIntents.id, issued.id)))[0]?.status).toBe('issued');
    expect(await db.select().from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.id, issued.id))).toHaveLength(1);
  });

  it('quarantines issued capabilities inside the role-demotion transition', async () => {
    const { owner, member, org } = await seedTeamMember('agent');
    const objectKey = `uploads/${member.id}/${crypto.randomUUID()}.jpg`;
    const issued = await issueWorkspaceUploadIntent(member.id, {
      purpose: 'generic',
      objectKey,
      expectedContentType: 'image/jpeg',
      expectedBytes: 256,
      expiresInMs: 10 * 60_000,
    });
    await changeMemberRole({ orgId: org.id, userId: member.id, role: 'viewer', actorUserId: owner.id });

    const [afterDemotion] = await db.select().from(workspaceUploadIntents)
      .where(eq(workspaceUploadIntents.id, issued.id));
    expect(afterDemotion?.status).toBe('quarantined');
    expect(afterDemotion?.quarantinedAt).toBeInstanceOf(Date);
    expect(await db.select().from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.id, issued.id))).toHaveLength(1);

    const result = await db.transaction((tx) => consumeWorkspaceUploadIntent(tx, {
      userId: member.id,
      intentToken: issued.intentToken,
      purpose: 'generic',
      objectKey,
      observedContentType: 'image/jpeg',
      observedBytes: 256,
    }));

    expect(result).toEqual({ ok: false, reason: 'already_used' });
    const [stored] = await db.select().from(workspaceUploadIntents)
      .where(eq(workspaceUploadIntents.id, issued.id));
    expect(stored?.status).toBe('quarantined');
  });

  it('does not burn a valid intent sent to the wrong purpose endpoint', async () => {
    const { owner, member } = await seedTeamMember('agent');
    const objectKey = `uploads/${member.id}/${crypto.randomUUID()}.jpg`;
    const issued = await issueWorkspaceUploadIntent(member.id, {
      purpose: 'generic',
      objectKey,
      expectedContentType: 'image/jpeg',
      expectedBytes: 128,
      expiresInMs: 10 * 60_000,
    });

    const result = await db.transaction((tx) => consumeWorkspaceUploadIntent(tx, {
      userId: member.id,
      intentToken: issued.intentToken,
      purpose: 'voice',
      objectKey,
      observedContentType: 'image/jpeg',
      observedBytes: 128,
    }));

    expect(result).toEqual({ ok: false, reason: 'purpose_mismatch' });
    expect((await db.select().from(workspaceUploadIntents)
      .where(eq(workspaceUploadIntents.id, issued.id)))[0]?.status).toBe('issued');
  });

  it('reserves before object/provider work and suppresses concurrent replay', async () => {
    const { owner, member } = await seedTeamMember('agent');
    const objectKey = `voice-samples/${member.id}/${crypto.randomUUID()}.m4a`;
    const issued = await issueWorkspaceUploadIntent(member.id, {
      purpose: 'voice',
      objectKey,
      expectedContentType: 'audio/mp4',
      expectedBytes: 512,
      expiresInMs: 10 * 60_000,
    });

    const reserved = await reserveWorkspaceUploadIntent({
      userId: member.id,
      intentToken: issued.intentToken,
      purpose: 'voice',
      objectKey,
      declaredContentType: 'audio/mp4',
      reservationTtlMs: 90_000,
    });
    expect(reserved).toMatchObject({ ok: true, expectedBytes: 512 });
    expect(await reserveWorkspaceUploadIntent({
      userId: member.id,
      intentToken: issued.intentToken,
      purpose: 'voice',
      objectKey,
      declaredContentType: 'audio/mp4',
      reservationTtlMs: 90_000,
    })).toEqual({ ok: false, reason: 'already_used' });

    const [stored] = await db.select().from(workspaceUploadIntents)
      .where(eq(workspaceUploadIntents.id, issued.id));
    expect(stored).toMatchObject({
      status: 'reserved',
      reservationToken: reserved.ok ? reserved.reservationToken : undefined,
      providerStartedAt: null,
    });
    expect(await db.select().from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.id, issued.id))).toHaveLength(1);
  });

  it('releases a known pre-provider failure for retry without dropping cleanup', async () => {
    const { owner, member } = await seedTeamMember('agent');
    const objectKey = `voice-samples/${member.id}/${crypto.randomUUID()}.m4a`;
    const issued = await issueWorkspaceUploadIntent(member.id, {
      purpose: 'voice', objectKey, expectedContentType: 'audio/mp4',
      expectedBytes: 256, expiresInMs: 10 * 60_000,
    });
    const reserved = await reserveWorkspaceUploadIntent({
      userId: member.id, intentToken: issued.intentToken, purpose: 'voice',
      objectKey, declaredContentType: 'audio/mp4', reservationTtlMs: 90_000,
    });
    if (!reserved.ok) throw new Error('expected reservation');

    await releaseWorkspaceUploadIntentReservation({
      userId: member.id,
      intentToken: issued.intentToken,
      reservationToken: reserved.reservationToken,
    });

    expect((await db.select().from(workspaceUploadIntents)
      .where(eq(workspaceUploadIntents.id, issued.id)))[0]).toMatchObject({
      status: 'issued', reservationToken: null, providerStartedAt: null,
    });
    expect(await db.select().from(dataCleanupJobs)
      .where(eq(dataCleanupJobs.id, issued.id))).toHaveLength(1);
  });

  it('keeps provider-in-flight uploads non-replayable until exact reconciliation', async () => {
    const { owner, member } = await seedTeamMember('agent');
    const objectKey = `voice-samples/${member.id}/${crypto.randomUUID()}.m4a`;
    const issued = await issueWorkspaceUploadIntent(member.id, {
      purpose: 'voice', objectKey, expectedContentType: 'audio/mp4',
      expectedBytes: 128, expiresInMs: 10 * 60_000,
    });
    const reserved = await reserveWorkspaceUploadIntent({
      userId: member.id, intentToken: issued.intentToken, purpose: 'voice',
      objectKey, declaredContentType: 'audio/mp4', reservationTtlMs: 90_000,
    });
    if (!reserved.ok) throw new Error('expected reservation');
    expect(await markWorkspaceUploadIntentProviderInFlight({
      userId: member.id,
      intentToken: issued.intentToken,
      reservationToken: reserved.reservationToken,
      observedContentType: 'audio/mp4',
      observedBytes: 128,
    })).toEqual({ ok: true });

    expect(await reserveWorkspaceUploadIntent({
      userId: member.id, intentToken: issued.intentToken, purpose: 'voice',
      objectKey, declaredContentType: 'audio/mp4', reservationTtlMs: 90_000,
    })).toEqual({ ok: false, reason: 'already_used' });
    expect((await db.select().from(workspaceUploadIntents)
      .where(eq(workspaceUploadIntents.id, issued.id)))[0]).toMatchObject({
      status: 'provider_in_flight',
      reservationExpiresAt: null,
      providerStartedAt: expect.any(Date),
    });
  });
});
