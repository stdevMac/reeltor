import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";

// deleteListingAction cancels future viewings, then publishes one buyer-facing
// "cancelled" notification per cancelled viewing. The cancellation is already
// committed in the DB, so a single publish rejection must NOT strand the
// buyers behind it in the loop (mirrors runViewingSweep's per-row try/catch).
// Listing delete also enqueues durable R2 cleanup for listing media keys.

const ensureUserMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ id: "owner1" }),
);
const UnauthenticatedError = vi.hoisted(
  () =>
    class UnauthenticatedError extends Error {
      constructor() {
        super("unauthenticated");
        this.name = "UnauthenticatedError";
      }
    },
);
const publishListingMock = vi.hoisted(() => vi.fn());
const refreshListingMatchesMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/listing-publish", () => ({ publishListing: publishListingMock }));
vi.mock("@/lib/lead-match-refresh", () => ({
  refreshListingMatches: refreshListingMatchesMock,
}));
vi.mock("@/lib/ensure-user", () => ({
  ensureUser: ensureUserMock,
  UnauthenticatedError,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const redirectMock = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("NEXT_REDIRECT");
  }),
);

vi.mock("next/navigation", () => ({
  redirect: redirectMock,
}));
// Capture the Redis constructor options so we can assert the L20-sibling
// fail-fast config (a revert to `{ maxRetriesPerRequest: null }` would let a
// Redis blip hang the whole delete).
const redisCtor = vi.hoisted(() => vi.fn());
vi.mock("ioredis", () => ({
  default: class {
    constructor(...args: unknown[]) {
      redisCtor(...args);
    }
    disconnect() {}
    quit() {
      return Promise.resolve("OK");
    }
    on() {}
  },
}));
const getAppAccessMock = vi.hoisted(() => vi.fn());
const getBalanceMock = vi.hoisted(() => vi.fn(async () => 1));
vi.mock("@/lib/team-access", () => ({
  getAppAccess: getAppAccessMock,
}));

// The viewer guard. Default: a no-op resolve (solo / non-viewer) so the existing
// delete/publish tests are unaffected; the firstTouch viewer test overrides it
// to throw ViewerReadOnlyError.
const assertNotViewerMock = vi.hoisted(() => vi.fn());
const ViewerReadOnlyError = vi.hoisted(
  () =>
    class ViewerReadOnlyError extends Error {
      constructor(message = "viewer role is read-only") {
        super(message);
        this.name = "ViewerReadOnlyError";
      }
    },
);
vi.mock("@/lib/org-context", () => ({
  assertNotViewer: assertNotViewerMock,
  ViewerReadOnlyError,
}));

// Capture publishOutbound so the firstTouch viewer test can assert NO outbound.
const publishOutboundMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/wa-control", () => ({
  waOutboundPublisher: { publishOutbound: publishOutboundMock },
}));

const collectListingMediaKeysMock = vi.hoisted(() =>
  vi.fn(async (_userId: string, _listingId: string) => [] as string[]),
);
const enqueueMediaKeyCleanupMock = vi.hoisted(() =>
  vi.fn(async (_tx: unknown, _userId: string, _keys: string[]) => undefined),
);
vi.mock("@/lib/media-cleanup", () => ({
  collectListingMediaKeys: collectListingMediaKeysMock,
  enqueueMediaKeyCleanup: enqueueMediaKeyCleanupMock,
}));

const cancelViewingsForListing = vi.fn();
const publishViewingNotification = vi.fn();
vi.mock("@reeltor/scheduling", () => ({
  cancelViewingsForListing: (...args: unknown[]) =>
    cancelViewingsForListing(...args),
  publishViewingNotification: (...args: unknown[]) =>
    publishViewingNotification(...args),
}));

// db.select(...) is called multiple times with different shapes (listing,
// agentProfile.timezone, users.locale, per-buyer conversations.buyerLocale).
// Serve a queue of results by call order; db.delete is a no-op.
let selectResults: unknown[][] = [];
let selectCall = 0;
const updateMock = vi.hoisted(() =>
  vi.fn(() => ({
    set: () => ({
      where: () => Promise.resolve(undefined),
    }),
  })),
);
const txDeleteMock = vi.hoisted(() =>
  vi.fn(() => ({
    where: () => Promise.resolve(undefined),
  })),
);
const transactionMock = vi.hoisted(() =>
  vi.fn(async (fn: (tx: any) => Promise<unknown>) => {
    const tx = {
      delete: txDeleteMock,
      execute: vi.fn(async () => []),
      select: () => ({
        from: () => ({
          where: () => {
            const rows = selectResults[selectCall++] ?? [];
            const p = Promise.resolve(rows);
            return Object.assign(p, { limit: () => p });
          },
        }),
      }),
    };
    return fn(tx);
  }),
);
const insertOutboxMock = vi.hoisted(() =>
  vi.fn(async (
    _tx: unknown,
    _event: { topic: string; dedupeKey: string; payload: unknown },
  ) => undefined),
);
vi.mock("@reeltor/db", async () => {
  const actual = await vi.importActual<any>("@reeltor/db");
  return {
    ...actual,
    getAuthorizedSpendBalance: getBalanceMock,
    insertOutbox: insertOutboxMock,
    lockWorkspaceTransition: vi.fn(async () => undefined),
    resolveWorkspaceScope: async (userId: string) => ({
      kind: "personal" as const,
      userId,
    }),
    db: {
      // Supports both `.where().limit()` and bare `await .where()` (video slug
      // scan has no limit). Each chain resolves the next queued select result.
      select: () => ({
        from: () => ({
          where: () => {
            const rows = selectResults[selectCall++] ?? [];
            const p = Promise.resolve(rows);
            return Object.assign(p, {
              limit: () => p,
            });
          },
        }),
      }),
      update: updateMock,
      transaction: transactionMock,
      // Both the action (`await db.delete().where()`) and the shared test
      // teardown (`db.delete().where().returning()`) call this chain.
      delete: () => ({
        where: () =>
          Object.assign(Promise.resolve(undefined), {
            returning: () => Promise.resolve([]),
          }),
      }),
    },
  };
});

import {
  deleteListingAction,
  firstTouchAction,
  revalidateAfterFirstTouch,
  togglePublishAction,
} from "./_actions";
import { revalidatePath } from "next/cache";

// Keep the viewer guard a no-op for every suite by default. Individual tests
// override it to throw when they exercise the viewer-block path.
beforeEach(() => {
  assertNotViewerMock.mockReset();
  assertNotViewerMock.mockResolvedValue({ user: { id: "owner1" }, org: null });
  publishOutboundMock.mockReset();
  getBalanceMock.mockClear();
  getBalanceMock.mockResolvedValue(1);
});

function buyer(id: string) {
  return {
    id,
    buyerJid: `${id}@s.whatsapp.net`,
    conversationId: null,
    startAt: new Date("2026-07-01T15:00:00Z"),
  };
}

describe("revalidateAfterFirstTouch — authenticated Viewer authority", () => {
  it("denies before ownership reads or cache mutation", async () => {
    const denied = new ViewerReadOnlyError();
    assertNotViewerMock.mockRejectedValueOnce(denied);
    selectCall = 0;
    vi.mocked(revalidatePath).mockClear();

    await expect(
      revalidateAfterFirstTouch(
        "en",
        "00000000-0000-4000-8000-000000000001",
      ),
    ).rejects.toBe(denied);

    expect(selectCall).toBe(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("deleteListingAction — per-buyer cancellation notify", () => {
  beforeEach(() => {
    getAppAccessMock.mockReset();
    getAppAccessMock.mockResolvedValue({
      hasAccess: true,
      status: "active",
      plan: "solo",
      entitledPlan: "solo",
    });
    cancelViewingsForListing.mockReset();
    publishViewingNotification.mockReset();
    collectListingMediaKeysMock.mockReset();
    collectListingMediaKeysMock.mockResolvedValue([]);
    enqueueMediaKeyCleanupMock.mockReset();
    enqueueMediaKeyCleanupMock.mockResolvedValue(undefined);
    transactionMock.mockClear();
    txDeleteMock.mockClear();
    insertOutboxMock.mockClear();
    selectCall = 0;
    // call order: listing → profile.slug → video slugs → (if cancelled)
    // timezone → owner locale. Convo lookups skipped (conversationId null).
    selectResults = [
      [{ id: "l1", isSample: false, publicSlug: "pub-l1", slug: "l1" }],
      [{ slug: "agent-slug" }],
      [], // video public slugs
      [{ timezone: "America/Argentina/Buenos_Aires" }],
      [{ locale: "es-AR" }],
    ];
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("commits one durable buyer notification and reminder-cancel intent per viewing", async () => {
    cancelViewingsForListing.mockResolvedValue([
      buyer("v1"),
      buyer("v2"),
      buyer("v3"),
    ]);
    await expect(deleteListingAction("en", "l1")).rejects.toThrow(
      "NEXT_REDIRECT",
    );
    expect(publishViewingNotification).not.toHaveBeenCalled();
    const events = insertOutboxMock.mock.calls.map(
      (call) => call[1] as { topic: string; payload: any },
    );
    expect(events.filter((event) => event.topic === "viewing-notification"))
      .toHaveLength(3);
    expect(events.filter((event) => event.topic === "viewing-reminder-cancel"))
      .toHaveLength(3);
    expect(events.filter((event) => event.topic === "calendar-event-sync"))
      .toHaveLength(3);
  });

  it("does not construct Redis or BullMQ in the request path", async () => {
    cancelViewingsForListing.mockResolvedValue([buyer("v1")]);
    publishViewingNotification.mockResolvedValue(undefined);

    await expect(deleteListingAction("en", "l1")).rejects.toThrow(
      "NEXT_REDIRECT",
    );

    expect(redisCtor).not.toHaveBeenCalled();
    expect(publishViewingNotification).not.toHaveBeenCalled();
  });

  it("collects listing media keys and enqueues R2 cleanup atomically with the delete", async () => {
    cancelViewingsForListing.mockResolvedValue([]);
    const keys = [
      "uploads/owner1/living.jpg",
      "users/owner1/listings/l1/photos/p.touchup.jpg",
      "videos/vid/master.mp4",
    ];
    collectListingMediaKeysMock.mockResolvedValue(keys);

    await expect(deleteListingAction("en", "l1")).rejects.toThrow(
      "NEXT_REDIRECT",
    );

    expect(collectListingMediaKeysMock).toHaveBeenCalledWith(
      "owner1",
      "l1",
      expect.anything(),
    );
    expect(transactionMock).toHaveBeenCalledTimes(1);
    expect(txDeleteMock).toHaveBeenCalled();
    expect(enqueueMediaKeyCleanupMock).toHaveBeenCalledTimes(1);
    expect(enqueueMediaKeyCleanupMock.mock.calls[0]?.[1]).toBe("owner1");
    expect(enqueueMediaKeyCleanupMock.mock.calls[0]?.[2]).toEqual(keys);
    // Enqueue runs inside the transaction callback (same atomic unit as delete).
    const txArg = enqueueMediaKeyCleanupMock.mock.calls[0]?.[0];
    expect(txArg).toEqual(expect.objectContaining({ delete: txDeleteMock }));
  });

  it("does not delete the listing when media cleanup enqueue fails", async () => {
    cancelViewingsForListing.mockResolvedValue([]);
    collectListingMediaKeysMock.mockResolvedValue(["photos/x.jpg"]);
    enqueueMediaKeyCleanupMock.mockRejectedValue(new Error("enqueue failed"));

    await expect(deleteListingAction("en", "l1")).rejects.toThrow(
      "enqueue failed",
    );
    expect(redirectMock).not.toHaveBeenCalled();
  });
});

describe("togglePublishAction — marketing redirect credit safety", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAppAccessMock.mockReset();
    getAppAccessMock.mockResolvedValue({
      hasAccess: true,
      status: "active",
      plan: "solo",
      entitledPlan: "solo",
    });
    updateMock.mockClear();
    selectCall = 0;
    // listing → profile.slug → video slugs
    selectResults = [
      [
        {
          id: "l1",
          isPublished: false,
          isSample: false,
          publicSlug: "pub-l1",
          slug: "l1",
        },
      ],
      [{ slug: "agent-slug" }],
      [],
    ];
    publishListingMock.mockReset().mockResolvedValue(true);
  });

  it("stays on the listing when it has no photo to publish", async () => {
    publishListingMock.mockResolvedValue(false);
    await togglePublishAction("es-AR", "l1");
    expect(redirectMock).not.toHaveBeenCalled();
    expect(refreshListingMatchesMock).not.toHaveBeenCalled();
  });

  it("redirects to a preselected Marketing page without autogen=1", async () => {
    await expect(togglePublishAction("es-AR", "l1")).rejects.toThrow(
      "NEXT_REDIRECT",
    );

    expect(redirectMock).toHaveBeenCalledWith(
      "/es-AR/app/marketing?listing=l1&template=just_listed",
    );
  });
});

describe("firstTouchAction — viewer read-only guard", () => {
  it("returns viewer_read_only and never publishes an outbound for a read-only viewer", async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());

    const result = await firstTouchAction({
      listingId: "l1",
      leadId: "lead1",
      text: "Hi there, this listing matches your search.",
    });

    expect(result).toEqual({ ok: false, error: "viewer_read_only" });
    // The guard runs before any DB work and before publishOutbound.
    expect(publishOutboundMock).not.toHaveBeenCalled();
  });

  it("returns unauthorized for a stale session instead of throwing", async () => {
    // ensureUser() throws when a still-valid JWT resolves to no user row
    // (deleted/purged account). The matching panel reads a typed body; an
    // escaping throw would surface as an unhandled server-action error.
    ensureUserMock.mockRejectedValueOnce(new UnauthenticatedError());

    const result = await firstTouchAction({
      listingId: "l1",
      leadId: "lead1",
      text: "Hi there, this listing matches your search.",
    });

    expect(result).toEqual({ ok: false, error: "unauthorized" });
    expect(assertNotViewerMock).not.toHaveBeenCalled();
    expect(publishOutboundMock).not.toHaveBeenCalled();
  });

  it("does not short-circuit for a non-viewer (guard is a no-op)", async () => {
    const result = await firstTouchAction({
      listingId: "l1",
      leadId: "lead1",
      text: "Hello",
    });
    expect(result).not.toEqual({ ok: false, error: "viewer_read_only" });
  });
});
