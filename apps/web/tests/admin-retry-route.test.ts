import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/env", () => ({ env: { ADMIN_EMAILS: "op@example.com" } }));
vi.mock("@/lib/ensure-user", () => ({ ensureUser: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({
    allowed: true,
    count: 1,
    retryAfter: 60,
  })),
}));
vi.mock("@reeltor/db", () => ({
  db: {
    transaction: vi.fn(),
    select: () => ({
      from: () => ({
        where: () => ({ limit: async () => [{ userId: "agent-1" }] }),
      }),
    }),
  },
  videos: {},
  users: { id: "id" },
  recordAdminAction: vi.fn(async () => {}),
  lockWorkspaceTransition: vi.fn(async () => {}),
  insertOutbox: vi.fn(async () => {}),
}));

import { POST } from "@/app/api/admin/videos/[id]/retry/route";
import { ensureUser } from "@/lib/ensure-user";
import { db, insertOutbox } from "@reeltor/db";

function req(): Request {
  return new Request("http://localhost/api/admin/videos/v1/retry", {
    method: "POST",
  });
}
const ctx = { params: Promise.resolve({ id: "00000000-0000-4000-8000-000000000001" }) };

describe("POST /api/admin/videos/[id]/retry", () => {
  let txSelectCall = 0;
  const selectWhere = vi.fn(async () => [
    { id: "00000000-0000-4000-8000-000000000001", status: "failed", userId: "agent-1", orgId: null },
  ]);

  beforeEach(() => {
    vi.clearAllMocks();
    txSelectCall = 0;
    selectWhere.mockResolvedValue([
      { id: "00000000-0000-4000-8000-000000000001", status: "failed", userId: "agent-1", orgId: null },
    ]);
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            for: () => ({
              limit: async () => {
                if (txSelectCall++ === 0) return [{ id: "agent-1" }];
                return selectWhere();
              },
            }),
          }),
        }),
      }),
      update: () => ({
        set: () => ({
          where: () => ({ returning: async () => [{ id: "00000000-0000-4000-8000-000000000001" }] }),
        }),
      }),
    };
    vi.mocked(db.transaction).mockImplementation(async (fn) => fn(tx as never));
  });

  it("404s for a non-admin", async () => {
    vi.mocked(ensureUser).mockResolvedValue({
      id: "x",
      email: "no@example.com",
    } as never);
    const res = await POST(req(), ctx);
    expect(res.status).toBe(404);
    expect(insertOutbox).not.toHaveBeenCalled();
  });

  it("claims and durably queues a failed video", async () => {
    vi.mocked(ensureUser).mockResolvedValue({
      id: "op1",
      email: "op@example.com",
      emailVerified: new Date("2026-01-01"),
    } as never);
    const res = await POST(req(), ctx);
    expect(res.status).toBe(200);
    expect(insertOutbox).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        topic: "process-video",
        payload: {
          videoId: "00000000-0000-4000-8000-000000000001",
          attemptToken: expect.stringMatching(/^[0-9a-f-]+$/),
        },
      }),
    );
  });

  it("409s when the video is not failed", async () => {
    vi.mocked(ensureUser).mockResolvedValue({
      id: "op1",
      email: "op@example.com",
      emailVerified: new Date("2026-01-01"),
    } as never);
    selectWhere.mockResolvedValue([
      { id: "00000000-0000-4000-8000-000000000001", status: "ready", userId: "agent-1", orgId: null },
    ]);
    const res = await POST(req(), ctx);
    expect(res.status).toBe(409);
    expect(insertOutbox).not.toHaveBeenCalled();
  });
});
