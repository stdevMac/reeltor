import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/admin", () => ({
  adminGuard: vi
    .fn()
    .mockResolvedValue({ actor: { id: "admin1", email: "a@x.test" } }),
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi
    .fn()
    .mockResolvedValue({ allowed: true, count: 1, retryAfter: 0 }),
}));

const {
  videoRow,
  mockInsertOutbox,
  mockRecordAdmin,
  mockLockWorkspaceTransition,
  mockResolveWorkspaceScope,
} = vi.hoisted(() => ({
  videoRow: {
    current: [
      { id: "00000000-0000-4000-8000-000000000001", status: "failed", userId: "user-1", orgId: "org-1" },
    ] as Array<{
      id: string;
      status: string;
      userId: string;
      orgId: string | null;
    }>,
  },
  mockInsertOutbox: vi.fn().mockResolvedValue(undefined),
  mockRecordAdmin: vi.fn().mockResolvedValue(undefined),
  mockLockWorkspaceTransition: vi.fn().mockResolvedValue(undefined),
  mockResolveWorkspaceScope: vi.fn().mockResolvedValue({
    kind: "organization",
    orgId: "org-1",
    actorUserId: "user-1",
    role: "agent",
  }),
}));

const tx = {
  select: () => ({
    from: () => ({
      where: () => ({
        for: () => ({ limit: async () => videoRow.current }),
      }),
    }),
  }),
  update: () => ({
    set: () => ({
      where: () => ({ returning: async () => [{ id: "00000000-0000-4000-8000-000000000001" }] }),
    }),
  }),
};

vi.mock("@reeltor/db", async () => {
  const actual =
    await vi.importActual<typeof import("@reeltor/db")>("@reeltor/db");
  return {
    ...actual,
    db: {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => videoRow.current }),
        }),
      }),
      transaction: (fn: (executor: typeof tx) => unknown) => fn(tx),
    },
    insertOutbox: mockInsertOutbox,
    recordAdminAction: mockRecordAdmin,
    lockWorkspaceTransition: mockLockWorkspaceTransition,
    resolveWorkspaceScope: mockResolveWorkspaceScope,
  };
});

import { POST } from "./route";

const callRetry = (id: string) =>
  POST(new Request("http://x", { method: "POST" }), {
    params: Promise.resolve({ id }),
  } as never);

describe("POST /api/admin/videos/:id/retry", () => {
  beforeEach(() => {
    mockInsertOutbox.mockClear().mockResolvedValue(undefined);
    mockRecordAdmin.mockClear().mockResolvedValue(undefined);
    mockLockWorkspaceTransition.mockClear().mockResolvedValue(undefined);
    mockResolveWorkspaceScope.mockClear().mockResolvedValue({
      kind: "organization",
      orgId: "org-1",
      actorUserId: "user-1",
      role: "agent",
    });
    videoRow.current = [
      { id: "00000000-0000-4000-8000-000000000001", status: "failed", userId: "user-1", orgId: "org-1" },
    ];
  });

  it("locks workspace transition and durably enqueues a failed video", async () => {
    const res = await callRetry("00000000-0000-4000-8000-000000000001");
    expect(res.status).toBe(200);
    expect(mockLockWorkspaceTransition).toHaveBeenCalledWith(tx, "user-1");
    expect(mockResolveWorkspaceScope).not.toHaveBeenCalled();
    expect(mockInsertOutbox).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        topic: "process-video",
        dedupeKey: expect.stringMatching(/^process-video_00000000-0000-4000-8000-000000000001_[0-9a-f-]+$/),
        payload: {
          videoId: "00000000-0000-4000-8000-000000000001",
          attemptToken: expect.stringMatching(/^[0-9a-f-]+$/),
        },
      }),
    );
  });
});
