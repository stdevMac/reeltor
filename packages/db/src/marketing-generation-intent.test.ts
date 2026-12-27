import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "./client";
import {
  acquireMarketingGenerationLock,
  markMarketingGenerationProviderStarted,
  settleMarketingGenerationKnownFailure,
} from "./marketing-posts";
import {
  marketingGenerationLocks,
  organizations,
  orgMembers,
  users,
  workspaceMutationFences,
} from "./schema";
import {
  getWorkspaceMutationStatus,
  WorkspaceMutationInProgressError,
  WorkspaceMutationLeaseLostError,
  WorkspaceMutationViewerError,
} from "./workspace-mutation-fence";
import { resolveWorkspaceScope } from "./workspace-scope";
import { changeMemberRole, createOrganization } from "./org";

const createdUserIds: string[] = [];
const createdOrgIds: string[] = [];

async function seedPersonalUser(): Promise<string> {
  const [user] = await db
    .insert(users)
    .values({ email: `marketing-intent-${randomUUID()}@test.local` })
    .returning({ id: users.id });
  if (!user) throw new Error("user seed failed");
  createdUserIds.push(user.id);
  return user.id;
}

async function seedViewer(): Promise<string> {
  const ownerId = await seedPersonalUser();
  const viewerId = await seedPersonalUser();
  const [org] = await db
    .insert(organizations)
    .values({
      ownerUserId: ownerId,
      name: "Marketing intent test",
      slug: `marketing-intent-${randomUUID()}`,
    })
    .returning({ id: organizations.id });
  if (!org) throw new Error("org seed failed");
  createdOrgIds.push(org.id);
  await db.insert(orgMembers).values({
    orgId: org.id,
    userId: viewerId,
    role: "viewer",
    status: "active",
  });
  await db
    .update(users)
    .set({ activeOrgId: org.id })
    .where(eq(users.id, viewerId));
  return viewerId;
}

async function seedAgent(): Promise<{ userId: string; orgId: string; ownerId: string }> {
  const ownerId = await seedPersonalUser();
  const userId = await seedPersonalUser();
  const [org] = await db
    .insert(organizations)
    .values({
      ownerUserId: ownerId,
      name: "Marketing provider boundary test",
      slug: `marketing-provider-${randomUUID()}`,
    })
    .returning({ id: organizations.id });
  if (!org) throw new Error("org seed failed");
  createdOrgIds.push(org.id);
  await db.insert(orgMembers).values({
    orgId: org.id,
    userId,
    role: "agent",
    status: "active",
  });
  await db
    .update(users)
    .set({ activeOrgId: org.id })
    .where(eq(users.id, userId));
  return { userId, orgId: org.id, ownerId };
}

afterEach(async () => {
  const userIds = createdUserIds.splice(0);
  const orgIds = createdOrgIds.splice(0);
  if (userIds.length === 0) return;
  await db
    .delete(marketingGenerationLocks)
    .where(inArray(marketingGenerationLocks.userId, userIds));
  await db
    .update(workspaceMutationFences)
    .set({
      leaseToken: null,
      operationKey: null,
      kind: null,
      phase: null,
      capturedScopeKind: null,
      capturedOrgId: null,
      capturedRole: null,
      leaseExpiresAt: null,
      heartbeatAt: null,
      startedAt: null,
    })
    .where(inArray(workspaceMutationFences.userId, userIds));
  await db
    .update(users)
    .set({ activeOrgId: null })
    .where(inArray(users.id, userIds));
  if (orgIds.length > 0) {
    await db.delete(orgMembers).where(inArray(orgMembers.orgId, orgIds));
    await db.delete(organizations).where(inArray(organizations.id, orgIds));
  }
  await db.delete(users).where(inArray(users.id, userIds));
});

describe("durable marketing generation intents", () => {
  it("rejects a current Viewer while holding the workspace transition lock", async () => {
    const userId = await seedViewer();
    const scope = await resolveWorkspaceScope(userId);

    await expect(
      acquireMarketingGenerationLock({
        userId,
        scope,
        requestId: "viewer-request",
        now: new Date(),
      }),
    ).rejects.toBeInstanceOf(WorkspaceMutationViewerError);
    await expect(
      db
        .select()
        .from(marketingGenerationLocks)
        .where(eq(marketingGenerationLocks.userId, userId)),
    ).resolves.toHaveLength(0);
  });

  it("reaps a stale crash only before the provider boundary", async () => {
    const userId = await seedPersonalUser();
    const scope = await resolveWorkspaceScope(userId);
    const old = await acquireMarketingGenerationLock({
      userId,
      scope,
      requestId: "pre-provider-crash",
      now: new Date("2026-01-01T00:00:00Z"),
    });
    await db
      .update(workspaceMutationFences)
      .set({ leaseExpiresAt: new Date("2026-01-01T00:10:00Z") })
      .where(eq(workspaceMutationFences.userId, userId));
    const recovered = await acquireMarketingGenerationLock({
      userId,
      scope,
      requestId: "retry-after-crash",
      now: new Date("2026-01-01T00:20:00Z"),
    });

    expect(old).not.toBeNull();
    expect(recovered).not.toBeNull();
    expect(recovered?.generationToken).not.toBe(old?.generationToken);
  });

  it("never steals an ambiguous intent after provider start", async () => {
    const userId = await seedPersonalUser();
    const scope = await resolveWorkspaceScope(userId);
    const intent = await acquireMarketingGenerationLock({
      userId,
      scope,
      requestId: "possibly-escaped",
      now: new Date("2026-01-01T00:00:00Z"),
    });
    expect(intent).not.toBeNull();
    await expect(
      markMarketingGenerationProviderStarted({
        intent: intent!,
        startedAt: new Date("2026-01-01T00:00:01Z"),
      }),
    ).resolves.toEqual(scope);

    await expect(
      acquireMarketingGenerationLock({
        userId,
        scope,
        requestId: "must-not-duplicate",
        now: new Date("2026-01-02T00:00:00Z"),
        staleLockBefore: new Date("2026-01-03T00:00:00Z"),
      }),
    ).rejects.toBeInstanceOf(WorkspaceMutationInProgressError);
  });

  it("rejects the migration-only legacy campaign marker through the current provider helper", async () => {
    const userId = await seedPersonalUser();
    const scope = await resolveWorkspaceScope(userId);
    const intent = await acquireMarketingGenerationLock({
      userId,
      scope,
      requestId: "current-api-cannot-create-legacy-campaign",
      now: new Date(),
    });
    expect(intent).not.toBeNull();

    await expect(
      markMarketingGenerationProviderStarted({
        intent: intent!,
        startedAt: new Date(),
        operation: "legacy_campaign" as never,
      }),
    ).rejects.toThrow();
    await expect(
      db
        .select({
          providerStartedAt: marketingGenerationLocks.providerStartedAt,
          providerOperation: marketingGenerationLocks.providerOperation,
        })
        .from(marketingGenerationLocks)
        .where(eq(marketingGenerationLocks.id, intent!.generationToken)),
    ).resolves.toEqual([
      { providerStartedAt: null, providerOperation: null },
    ]);
    await settleMarketingGenerationKnownFailure(intent!);
  });

  it("rolls back the provider fence when the exact domain stamp cannot commit", async () => {
    const userId = await seedPersonalUser();
    const scope = await resolveWorkspaceScope(userId);
    const intent = await acquireMarketingGenerationLock({
      userId,
      scope,
      requestId: "provider-boundary-crash-window",
      now: new Date(),
    });
    expect(intent).not.toBeNull();

    await db
      .delete(marketingGenerationLocks)
      .where(eq(marketingGenerationLocks.id, intent!.generationToken));

    await expect(
      markMarketingGenerationProviderStarted({
        intent: intent!,
        startedAt: new Date(),
      }),
    ).rejects.toBeInstanceOf(WorkspaceMutationLeaseLostError);
    await expect(getWorkspaceMutationStatus(userId)).resolves.toMatchObject({
      state: "active",
      phase: "reserved",
    });
  });

  it("rejects Agent demotion from acquire through provider settlement", async () => {
    const { userId, orgId, ownerId } = await seedAgent();
    const scope = await resolveWorkspaceScope(userId);
    const intent = await acquireMarketingGenerationLock({
      userId,
      scope,
      requestId: "demoted-before-provider",
      now: new Date(),
    });
    expect(intent).not.toBeNull();
    await expect(
      changeMemberRole({ orgId, userId, role: "viewer", actorUserId: ownerId }),
    ).rejects.toBeInstanceOf(WorkspaceMutationInProgressError);

    await expect(
      markMarketingGenerationProviderStarted({
        intent: intent!,
        startedAt: new Date(),
      }),
    ).resolves.toEqual(scope);
    await expect(
      changeMemberRole({ orgId, userId, role: "viewer", actorUserId: ownerId }),
    ).rejects.toBeInstanceOf(WorkspaceMutationInProgressError);
    const [persisted] = await db
      .select({ providerStartedAt: marketingGenerationLocks.providerStartedAt })
      .from(marketingGenerationLocks)
      .where(eq(marketingGenerationLocks.id, intent!.generationToken));
    expect(persisted?.providerStartedAt).toBeInstanceOf(Date);

    await settleMarketingGenerationKnownFailure(intent!);
    await expect(
      changeMemberRole({ orgId, userId, role: "viewer", actorUserId: ownerId }),
    ).resolves.toBeUndefined();
  });

  it("rejects Personal-to-Team migration until the generation settles", async () => {
    const userId = await seedPersonalUser();
    const personalScope = await resolveWorkspaceScope(userId);
    const intent = await acquireMarketingGenerationLock({
      userId,
      scope: personalScope,
      requestId: "personal-to-team-provider",
      now: new Date(),
    });
    expect(intent).not.toBeNull();
    await expect(
      createOrganization({
        ownerUserId: userId,
        name: `Blocked marketing migration ${randomUUID()}`,
      }),
    ).rejects.toBeInstanceOf(WorkspaceMutationInProgressError);

    await settleMarketingGenerationKnownFailure(intent!);
    const created = await createOrganization({
      ownerUserId: userId,
      name: `Marketing migration ${randomUUID()}`,
    });
    createdOrgIds.push(created.org.id);
    expect(created.org.ownerUserId).toBe(userId);
  });

  it("settles only the exact generation token after pre-provider takeover", async () => {
    const userId = await seedPersonalUser();
    const scope = await resolveWorkspaceScope(userId);
    const stale = await acquireMarketingGenerationLock({
      userId,
      scope,
      requestId: "same-request",
      now: new Date("2026-01-01T00:00:00Z"),
    });
    await db
      .update(workspaceMutationFences)
      .set({ leaseExpiresAt: new Date("2026-01-01T00:10:00Z") })
      .where(eq(workspaceMutationFences.userId, userId));
    const current = await acquireMarketingGenerationLock({
      userId,
      scope,
      requestId: "same-request",
      now: new Date("2026-01-01T00:20:00Z"),
    });
    expect(stale).not.toBeNull();
    expect(current).not.toBeNull();

    await expect(
      settleMarketingGenerationKnownFailure(stale!),
    ).rejects.toBeInstanceOf(WorkspaceMutationLeaseLostError);
    await expect(
      db
        .select()
        .from(marketingGenerationLocks)
        .where(eq(marketingGenerationLocks.userId, userId)),
    ).resolves.toEqual([
      expect.objectContaining({ id: current!.generationToken }),
    ]);

    await settleMarketingGenerationKnownFailure(current!);
    await expect(
      db
        .select()
        .from(marketingGenerationLocks)
        .where(eq(marketingGenerationLocks.userId, userId)),
    ).resolves.toHaveLength(0);
  });
});

describe("marketing retention key", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("falls back to AUTH_SECRET, the only secret a default install sets", async () => {
    vi.stubEnv("AUTH_SECRET", "test-auth-secret-at-least-32-characters");
    for (const unset of [undefined, "placeholder"]) {
      vi.stubEnv("MARKETING_RETENTION_HMAC_KEY", unset);
      const userId = await seedPersonalUser();
      const scope = await resolveWorkspaceScope(userId);
      await expect(
        acquireMarketingGenerationLock({
          userId,
          scope,
          requestId: randomUUID(),
          now: new Date(),
        }),
      ).resolves.not.toBeNull();
    }
  });
});
