// @vitest-environment node
/**
 * POST /api/listing-chat — DEMO global kill-switch vs per-agent rate-limit.
 *
 * The /demo showcase reuses POST /api/listing-chat for live chat, so a demo
 * listing (owner.isDemo=true) is protected by a GLOBAL daily kill-switch
 * instead of the per-agent hourly limit, while non-demo listings use the
 * per-agent hourly ceiling.
 *
 * The route's heavy deps are mocked so POST can be driven without a DB/network.
 * The db `.select()` chain is driven by a FIFO queue of results (one entry per
 * select() call, in the order the handler issues them on the happy path).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/env", () => ({
  env: {
    APP_URL: "http://localhost",
    AUTH_SECRET: "test-auth-secret-at-least-32-chars-long",
  },
}));

const h = vi.hoisted(() => {
  // FIFO queue of db.select() results, one entry per select() call.
  const selectQueue: unknown[] = [];
  return {
    selectQueue,
    checkRateLimit: vi.fn(async (_key: string) => ({
      allowed: true,
      count: 1,
      retryAfter: 1,
    })),
    insertReturning: vi.fn(async () => [{ id: "out-msg-1" }]),
    handleInbound: vi.fn(async () => ({
      kind: "answer",
      text: "hi",
      locale: "es",
    })),
    ensureWebChatConversation: vi.fn(async () => ({
      id: "conv-1",
      userId: "owner-1",
      listingId: "listing-1",
      buyerJid: "web:11111111-1111-4111-8111-111111111111",
      buyerName: null,
      buyerLocale: "es",
      mode: "auto",
      // pendingContact:false so the contact extractor never runs (no extra LLM).
      pendingContact: false,
    })),
  };
});
const {
  selectQueue,
  checkRateLimit,
  insertReturning,
  handleInbound,
} = h;

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: h.checkRateLimit,
  clientIpFromHeaders: () => "203.0.113.7",
}));

vi.mock("@/lib/captcha", () => ({
  verifyCaptcha: vi.fn(async () => true),
}));

vi.mock("@reeltor/db", () => {
  function makeSelectable() {
    const result = h.selectQueue.length ? h.selectQueue.shift() : [];
    const chain: Record<string, unknown> = {};
    for (const m of [
      "from",
      "innerJoin",
      "leftJoin",
      "where",
      "limit",
      "orderBy",
    ]) {
      chain[m] = vi.fn(() => chain);
    }
    chain.then = (resolve: (v: unknown) => unknown) => resolve(result);
    return chain;
  }
  const insertChain = {
    values: vi.fn(() => ({
      returning: h.insertReturning,
      then: (resolve: (v: unknown) => unknown) => resolve(undefined),
    })),
  };
  const updateChain = {
    set: vi.fn(() => ({ where: vi.fn(async () => undefined) })),
  };
  const deleteChain = {
    where: vi.fn(() => ({ returning: vi.fn(async () => []) })),
  };
  return {
    AssignedRecordCollisionError: class AssignedRecordCollisionError extends Error {},
    insertOutbox: vi.fn(async () => {}),
    countMemberUsage: vi.fn(async () => ({ allowed: true, cap: null })),
    getSetting: vi.fn(async () => undefined),
    db: {
      select: vi.fn(() => makeSelectable()),
      insert: vi.fn(() => insertChain),
      update: vi.fn(() => updateChain),
      delete: vi.fn(() => deleteChain),
    },
    listings: {
      publicSlug: "public_slug",
      slug: "slug",
      status: "status",
      isPublished: "is_published",
      isSample: "is_sample",
      userId: "user_id",
      id: "id",
    },
    leads: {
      buyerJid: "buyer_jid",
      preferences: "preferences",
      conversationId: "conversation_id",
    },
    agentProfile: { userId: "user_id" },
    users: { id: "id", email: "email", locale: "locale", isDemo: "is_demo" },
    conversations: {
      id: "id",
      userId: "user_id",
      buyerJid: "buyer_jid",
      pendingViewingOffer: "pending_viewing_offer",
    },
    messages: {
      conversationId: "conversation_id",
      direction: "direction",
      bodyText: "body_text",
      aiMeta: "ai_meta",
      createdAt: "created_at",
    },
  };
});

vi.mock("drizzle-orm", () => ({
  and: (...a: unknown[]) => a,
  desc: (col: unknown) => col,
  eq: (...a: unknown[]) => a,
  or: (...a: unknown[]) => a,
  like: (...a: unknown[]) => a,
  sql: Object.assign((..._a: unknown[]) => "sql", {
    raw: () => "sql",
    join: () => "sql",
  }),
}));

vi.mock("@reeltor/conversation", () => ({
  fillNames: (text: string) => text,
  introduceAi: () => "intro",
  handleInbound: h.handleInbound,
  detectLocale: () => "es",
  detectOptOut: () => false,
  detectOptOutLocale: () => undefined,
  detectViewingIntent: () => null,
  detectVisitChange: () => false,
  isBareCancel: () => false,
  pickedTimeIndex: () => null,
  shouldDeferViewingShortCircuit: () => false,
  extractContact: vi.fn(async () => ({ name: null, phoneE164: null })),
  isChatLocale: (l: unknown) => l === "es" || l === "en" || l === "pt",
  OpenRouterClient: class {
    constructor(_opts: unknown) {}
  },
}));

vi.mock("@reeltor/scheduling", () => ({
  computeOpenSlots: vi.fn(async () => []),
  decideViewingPolicy: vi.fn(async () => null),
  getOrCreateSchedulingSettings: vi.fn(async () => ({})),
  requestViewing: vi.fn(async () => ({ ok: true })),
  upcomingVisit: vi.fn(async () => null),
}));

vi.mock("@reeltor/listings", () => ({
  knownMarket: (listing: unknown, agent: unknown) => listing ?? agent ?? null,
  ensureWebChatConversation: h.ensureWebChatConversation,
  listPublicListingPhotosById: vi.fn(async () => []),
  promoteWebChatConversation: vi.fn(async () => ({ promoted: false })),
  isPubliclyServeable: () => true,
  publicListingTitle: () => "Demo listing",
}));

vi.mock("@reeltor/i18n", () => ({
  getMessages: () => ({
    ai: {
      optOutAck: "ok",
      webEscalatedAck: "{agent}",
      webPhotoFallback: "photos",
      firstContact: { identify: "{agent}", optOutHint: "hint" },
    },
  }),
}));

vi.mock("@reeltor/storage-notify/r2", () => ({
  publicDownload: vi.fn(async (key: string) => `/api/media/${key}`),
}));

vi.mock("@reeltor/storage-notify/notify", () => ({
  viewingLink: (base: string) => `${base}/en/app/agenda`,
  notifyEscalation: vi.fn(async () => {}),
  notifyLeadArrived: vi.fn(async () => {}),
}));

vi.mock("@/lib/first-lead", () => ({
  maybeCelebrateFirstLead: vi.fn(async () => {}),
  pickLeadLocale: () => "es-AR",
}));

vi.mock("@/lib/chat-locale", () => ({
  chatToCatalogLocale: () => "es-AR",
  pageToChatLocale: () => undefined,
  viewingPagePath: () => "/es-AR/vi/token",
}));

import { POST, __setLlmFactoryForTests } from "@/app/api/listing-chat/route";

const SESSION = "11111111-1111-4111-8111-111111111111";

function req(): Request {
  return new Request("http://localhost/api/listing-chat", {
    method: "POST",
    body: JSON.stringify({
      sessionId: SESSION,
      listingSlug: "demo-listing",
      message: "is this still available?",
      turnstileToken: "tok",
    }),
    headers: { "content-type": "application/json" },
  });
}

/**
 * Seed the select FIFO queue for the happy (non-viewing, answer) path:
 *   1. owner row (with isDemo)
 *   2. aiReplies count (0 → under the per-session cap)
 *   3. loadHistory rows ([])
 */
function seedHappyPath(opts: { isDemo: boolean }) {
  selectQueue.length = 0;
  selectQueue.push(
    [
      {
        listing: {
          id: "listing-1",
          userId: "owner-1",
          orgId: null,
          slug: "demo-listing",
          acceptsViewings: false,
          status: "active",
        },
        agent: {
          displayName: "Agent A",
          webChatAiEnabled: true,
          timezone: "UTC",
          bio: null,
          languages: ["es-AR"],
          market: "AR",
          rentalRequirements: null,
        },
        agentEmail: "agent@test.local",
        agentLocale: "es-AR",
        isDemo: opts.isDemo,
      },
    ], // 1: owner row
    [{ count: 0 }], // 2: aiReplies under cap
    [], // 3: loadHistory
  );
}

describe("POST /api/listing-chat — demo kill-switch vs per-agent rate limit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    selectQueue.length = 0;
    checkRateLimit.mockImplementation(async () => ({
      allowed: true,
      count: 1,
      retryAfter: 1,
    }));
    insertReturning.mockResolvedValue([{ id: "out-msg-1" }]);
    handleInbound.mockResolvedValue({
      kind: "answer",
      text: "hi",
      locale: "es",
    });
    __setLlmFactoryForTests(
      () =>
        ({
          generate: vi.fn(async () => ({ text: "hi" })),
        }) as never,
    );
  });

  it("demo owner → answers and uses global kill-switch (not per-agent)", async () => {
    seedHappyPath({ isDemo: true });

    const res = await POST(req() as never);
    const body = await res.json();

    expect(body.capture).toBeUndefined();
    expect(body.reply).toBe("hi");

    const keys = checkRateLimit.mock.calls.map((c) => c[0]);
    expect(keys).toContain("listing-chat-demo-global");
    expect(keys.some((k) => String(k).startsWith("listing-chat-agent:"))).toBe(
      false,
    );
  });

  it("non-demo owner → answers and uses per-agent hourly key (never demo global)", async () => {
    seedHappyPath({ isDemo: false });

    const res = await POST(req() as never);
    const body = await res.json();

    expect(body.reply).toBe("hi");

    const keys = checkRateLimit.mock.calls.map((c) => c[0]);
    expect(keys.some((k) => String(k).startsWith("listing-chat-agent:"))).toBe(
      true,
    );
    expect(keys).not.toContain("listing-chat-demo-global");
  });

  it("demo kill-switch tripped → capture card, NO LLM call", async () => {
    seedHappyPath({ isDemo: true });
    checkRateLimit.mockImplementation(async (key: string) =>
      key === "listing-chat-demo-global"
        ? { allowed: false, count: 9999, retryAfter: 1 }
        : { allowed: true, count: 1, retryAfter: 1 },
    );

    const res = await POST(req() as never);
    const body = await res.json();

    expect(body.capture).toBe(true);
    expect(body.captureReason).toBe("limit");
    expect(handleInbound).not.toHaveBeenCalled();
  });

  it("non-demo per-agent rate limit tripped → the agent is told, NO LLM call", async () => {
    seedHappyPath({ isDemo: false });
    checkRateLimit.mockImplementation(async (key: string) =>
      key.startsWith("listing-chat-agent:")
        ? { allowed: false, count: 99, retryAfter: 60 }
        : { allowed: true, count: 1, retryAfter: 1 },
    );

    const res = await POST(req() as never);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.escalated).toBe(true);
    expect(handleInbound).not.toHaveBeenCalled();
  });
});
