import { beforeEach, describe, expect, it, vi } from "vitest";

const checkUploadedObjectSizeMock = vi.hoisted(() => vi.fn());
const getOrgContextMock = vi.hoisted(() => vi.fn());
const checkAndIncrementUsageMock = vi.hoisted(() => vi.fn());
const notifyMemberCapReachedMock = vi.hoisted(() => vi.fn());
const insertOutboxMock = vi.hoisted(() => vi.fn());
const lockWorkspaceTransitionMock = vi.hoisted(() => vi.fn());
const resolveWorkspaceScopeMock = vi.hoisted(() => vi.fn());
const insertValuesMock = vi.hoisted(() => vi.fn());
const assertNotViewerMock = vi.hoisted(() => vi.fn());
// Declared via vi.hoisted so the class exists before the hoisted vi.mock factory
// runs AND is referenceable from the test body (no temporal-dead-zone crash).
const ViewerReadOnlyError = vi.hoisted(
  () =>
    class ViewerReadOnlyError extends Error {
      constructor(message = "viewer role is read-only") {
        super(message);
        this.name = "ViewerReadOnlyError";
      }
    },
);
const transactionMock = vi.hoisted(() =>
  vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      insert: () => ({
        values: (values: unknown) => ({
          ...insertValuesMock(values),
          returning: async () => [
            { id: "v1", attemptToken: "attempt-current" },
          ],
        }),
      }),
    }),
  ),
);

vi.mock("@sentry/nextjs", () => ({
  captureException: vi.fn(),
}));
vi.mock("@/lib/ensure-user", () => ({
  ensureUser: vi.fn().mockResolvedValue({ id: "u1" }),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true, retryAfter: 0 }),
}));
vi.mock("@/lib/upload-object-size", () => ({
  checkUploadedObjectSize: checkUploadedObjectSizeMock,
}));
// The viewer guard lives in @/lib/org-context. Stub it as a no-op by default
// (solo / non-viewer); the viewer test overrides it to throw ViewerReadOnlyError.
vi.mock("@/lib/org-context", () => ({
  assertNotViewer: assertNotViewerMock,
  ViewerReadOnlyError,
}));
vi.mock("@reeltor/db", () => ({
  db: {
    transaction: transactionMock,
  },
  videos: { id: "id", attemptToken: "attemptToken", status: "status" },
  resolveWorkspaceScope: resolveWorkspaceScopeMock,
  workspaceOrgId: (scope: { kind: string; orgId?: string }) =>
    scope.kind === "organization" ? scope.orgId : null,
  lockWorkspaceTransition: lockWorkspaceTransitionMock,
  getOrgContext: getOrgContextMock,
  checkAndIncrementUsage: checkAndIncrementUsageMock,
  utcMonthPeriodKey: () => "2026-11",
  notifyMemberCapReached: notifyMemberCapReachedMock,
  insertOutbox: insertOutboxMock,
}));

import { POST } from "./route";

function postReq(body: unknown): Request {
  return new Request("http://localhost/api/videos", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  assertNotViewerMock.mockReset();
  // Default: not a viewer (solo / manager / agent) — guard is a no-op.
  assertNotViewerMock.mockResolvedValue({
    user: { id: "u1" },
    scope: { kind: "personal", userId: "u1" },
  });
  insertOutboxMock.mockReset();
  transactionMock.mockClear();
  checkUploadedObjectSizeMock.mockReset();
  getOrgContextMock.mockReset().mockResolvedValue(null);
  checkAndIncrementUsageMock.mockReset().mockResolvedValue({ allowed: true });
  notifyMemberCapReachedMock.mockReset().mockResolvedValue(undefined);
  lockWorkspaceTransitionMock.mockReset().mockResolvedValue(undefined);
  resolveWorkspaceScopeMock
    .mockReset()
    .mockResolvedValue({ kind: "personal", userId: "u1" });
  insertValuesMock.mockReset();
});

describe("POST /api/videos viewer read-only guard", () => {
  it("returns 403 viewer_read_only before checking upload size or opening a transaction", async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());

    const res = await POST(
      postReq({
        inputType: "upload",
        sourcePhotos: ["uploads/u1/photo.jpg"],
      }),
    );

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "viewer_read_only" });
    expect(checkUploadedObjectSizeMock).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
    expect(insertOutboxMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/videos upload sourcePhotos", () => {
  it("rejects an over-cap source photo before opening a transaction or inserting outbox", async () => {
    checkUploadedObjectSizeMock.mockResolvedValueOnce({
      ok: false,
      error: "file_too_large",
      status: 413,
      maxBytes: 100,
      gotBytes: 101,
    });

    const res = await POST(
      postReq({
        inputType: "upload",
        sourcePhotos: ["uploads/u1/huge-photo.jpg"],
      }),
    );

    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({
      error: "file_too_large",
      maxBytes: 100,
      gotBytes: 101,
    });
    expect(transactionMock).not.toHaveBeenCalled();
    expect(insertOutboxMock).not.toHaveBeenCalled();
  });

  it("commits a durable process-video outbox intent for a personal upload", async () => {
    checkUploadedObjectSizeMock.mockResolvedValue({ ok: true, sizeBytes: 1 });

    const res = await POST(
      postReq({
        inputType: "upload",
        sourcePhotos: ["uploads/u1/photo.jpg"],
      }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: "v1" });
    expect(insertOutboxMock).toHaveBeenCalledWith(expect.any(Object), {
      topic: "process-video",
      dedupeKey: "process-video_v1_attempt-current",
      payload: { videoId: "v1", attemptToken: "attempt-current" },
    });
    expect(checkAndIncrementUsageMock).not.toHaveBeenCalled();
  });

  it("enforces member monthlyVideoCap and returns 429 cap_reached without inserting", async () => {
    checkUploadedObjectSizeMock.mockResolvedValue({ ok: true, sizeBytes: 1 });
    resolveWorkspaceScopeMock.mockResolvedValueOnce({
      kind: "organization",
      orgId: "org-1",
      actorUserId: "u1",
      role: "agent",
    });
    getOrgContextMock.mockResolvedValueOnce({
      org: { id: "org-1", ownerUserId: "owner-1" },
      membership: { monthlyVideoCap: 5 },
    });
    checkAndIncrementUsageMock.mockResolvedValueOnce({ allowed: false });

    const res = await POST(
      postReq({
        inputType: "upload",
        sourcePhotos: ["uploads/u1/photo.jpg"],
      }),
    );

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({
      error: "cap_reached",
      kind: "video",
      cap: 5,
    });
    expect(notifyMemberCapReachedMock).toHaveBeenCalledWith("u1", "video");
    expect(insertValuesMock).not.toHaveBeenCalled();
    expect(insertOutboxMock).not.toHaveBeenCalled();
  });

  it("locks before re-resolving the authoritative workspace used by the video and usage check", async () => {
    checkUploadedObjectSizeMock.mockResolvedValue({ ok: true, sizeBytes: 1 });
    resolveWorkspaceScopeMock.mockResolvedValueOnce({
      kind: "organization",
      orgId: "org-current",
      actorUserId: "u1",
      role: "agent",
    });
    getOrgContextMock.mockResolvedValueOnce({
      org: { id: "org-current", ownerUserId: "owner-1" },
      membership: { monthlyVideoCap: 10 },
    });

    const res = await POST(
      postReq({
        inputType: "upload",
        sourcePhotos: ["uploads/u1/photo.jpg"],
      }),
    );

    expect(res.status).toBe(200);
    expect(lockWorkspaceTransitionMock).toHaveBeenCalledWith(
      expect.any(Object),
      "u1",
    );
    const transactionExecutor = lockWorkspaceTransitionMock.mock.calls[0]?.[0];
    expect(resolveWorkspaceScopeMock).toHaveBeenCalledWith(
      "u1",
      transactionExecutor,
    );
    expect(checkAndIncrementUsageMock).toHaveBeenCalledWith(
      {
        ownerUserId: "owner-1",
        orgId: "org-current",
        memberUserId: "u1",
        kind: "video",
        periodKey: "2026-11",
        cap: 10,
      },
      transactionExecutor,
    );
    expect(insertValuesMock).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: "org-current" }),
    );
    expect(
      lockWorkspaceTransitionMock.mock.invocationCallOrder[0],
    ).toBeLessThan(resolveWorkspaceScopeMock.mock.invocationCallOrder[0]!);
  });
});

describe("GET /api/videos", () => {
  it("is not exported", async () => {
    const mod = await import("./route");
    expect(mod).not.toHaveProperty("GET");
  });
});
