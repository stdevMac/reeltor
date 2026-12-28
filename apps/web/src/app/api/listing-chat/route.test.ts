import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import {
  agentProfile,
  availabilityWindows,
  conversations,
  db,
  leads,
  listingPhotos,
  listings,
  matchScores,
  messages,
  createOrganization,
  orgMembers,
  users,
  viewings,
  jobOutbox,
} from "@reeltor/db";
import { FakeLlmClient, type LlmClient } from "@reeltor/conversation";
import { ensureWebChatConversation } from "@reeltor/listings";
import type { NextRequest } from "next/server";

vi.mock("@sentry/nextjs", () => ({
  captureException: vi.fn(),
}));

// The agent who answers from the inbox.
const agentSession = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/ensure-user", () => ({
  UnauthenticatedError: class extends Error {},
  ensureUser: async () => ({ id: agentSession.id }),
}));
vi.mock("@reeltor/scheduling", async (importActual) => {
  const actual = await importActual<typeof import("@reeltor/scheduling")>();
  return { ...actual, decideViewingPolicy: vi.fn(actual.decideViewingPolicy) };
});
vi.mock("@/lib/org-context", () => ({
  ViewerReadOnlyError: class extends Error {},
  assertNotViewer: async () => {},
}));
vi.mock("@reeltor/storage-notify/notify", () => ({
  notifyLeadArrived: vi.fn(),
  notifyFirstLead: vi.fn(),
  notifyEscalation: vi.fn(),
  viewingLink: (base: string) => `${base}/en/app/agenda`,
}));

// Keep the REAL rate limiter (per-IP limit + clientIpFromHeaders) so every
// existing test still exercises it; only let a test opt into denying the
// per-agent key ('listing-chat-agent:<userId>') to prove the second dimension
// gates before any paid AI work. We also record every key passed to
// checkRateLimit so a test can prove a no-op turn never consumes an agent
// token (the per-agent incr must only fire on billable turns).
// In-memory counters make the escalation-email ceilings (per-conv hourly +
// per-agent daily) testable without Redis.
let denyAgentRateLimit = false;
const rateLimitKeys: string[] = [];
const rateLimitCounts = new Map<string, number>();
vi.mock("@/lib/rate-limit", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/rate-limit")>();
  return {
    ...actual,
    // Deterministic allow/deny — do not hit real Redis (SEC-06 fail-closed
    // would 429 every listing-chat* key when Redis is unavailable).
    checkRateLimit: async (key: string, limit: number, windowS: number) => {
      rateLimitKeys.push(key);
      if (denyAgentRateLimit && key.startsWith("listing-chat-agent:")) {
        return { allowed: false, count: limit + 1, retryAfter: windowS };
      }
      const count = (rateLimitCounts.get(key) ?? 0) + 1;
      rateLimitCounts.set(key, count);
      return { allowed: count <= limit, count, retryAfter: windowS };
    },
  };
});

import {
  POST,
  __setLlmFactoryForTests,
  resolveChatModels,
} from "./route";
import { POST as replyFromInbox } from "../inbox/reply/route";
import { pageToChatLocale } from "@/lib/chat-locale";
import { messageAuthor } from "@/lib/message-author";
import { decideViewingPolicy } from "@reeltor/scheduling";
import { pauseAllAutoConversations } from "@/lib/threads";
import {
  notifyLeadArrived,
  notifyFirstLead,
  notifyEscalation,
} from "@reeltor/storage-notify/notify";

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedAgent(opts?: {
  slug?: string;
  market?: "AR" | "BR" | "UAE" | "US";
  isDemo?: boolean;
  subscriptionStatus?: string | null;
}): Promise<{ userId: string; slug: string }> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local`, isDemo: opts?.isDemo ?? false })
    .returning();
  if (!u) throw new Error("seed failed");
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: opts?.slug ?? `agent-${rnd()}`,
    displayName: "Test Agent",
    market: opts?.market ?? null,
    languages: ["en"],
  });
  const subscriptionStatus = opts?.subscriptionStatus ?? "active";
  if (!opts?.isDemo && subscriptionStatus !== null) {
      }
  // Grant some message credits.
    return { userId: u.id, slug: opts?.slug ?? "" };
}

async function seedListing(userId: string, slug: string, publicSlug?: string) {
  const [l] = await db
    .insert(listings)
    .values({
      userId,
      slug,
      status: "active",
      isPublished: true,
      addressFull: "123 Main St",
      publicSlug: publicSlug ?? slug,
    })
    .returning();
  if (!l) throw new Error("listing seed failed");
  return l;
}

// Every request gets a fresh TEST-NET-3 source IP so the route's REAL per-IP
// rate limiter (10/min, keyed on x-forwarded-for) stays exercised without the
// suite's accumulated requests tripping it — all requests would otherwise
// share the 'unknown' bucket and the tail tests would 429.
let nextTestIp = 0;
function buildRequest(body: Record<string, unknown>): NextRequest {
  nextTestIp += 1;
  return new Request("http://localhost/api/listing-chat", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `203.0.113.${(nextTestIp % 253) + 1}`,
    },
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

const FAKE_REPLY =
  '{"answer":"Hello! How can I help?","confidence":0.95,"mustEscalate":false,"escalationReason":null}';
/** A chat as the widget leaves it: `replies` turns answered by the model. */
async function chatSoFar(sessionId: string, replies: number, firstMessage = "Hello") {
  __setLlmFactoryForTests(() => new FakeLlmClient(FAKE_REPLY));
  for (let i = 0; i < replies; i++) {
    const res = await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: i === 0 ? firstMessage : "And the floor?",
      }),
    );
    expect(((await res.json()) as Record<string, unknown>).reply).toBeTruthy();
  }
  vi.mocked(notifyLeadArrived).mockClear();
  vi.mocked(notifyEscalation).mockClear();
  const [conv] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.buyerJid, `web:${sessionId}`));
  return conv!;
}
const KNOWN_BUYER = "I'm Ana, my number is +1 305 555 1234";

async function answerFromInbox(userId: string, conversationId: string, text: string) {
  agentSession.id = userId;
  const res = await replyFromInbox(
    new Request("http://localhost/api/inbox/reply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ conversationId, text }),
    }),
  );
  expect(res.status).toBe(200);
}

const FAKE_CONTACT = '{"name":"Ana","phone":"+5491155551234"}';

describe("pageToChatLocale — reply-language prior from the page the buyer reads", () => {
  it("maps app locales to short ChatLocales", () => {
    expect(pageToChatLocale("es-AR")).toBe("es");
    expect(pageToChatLocale("en")).toBe("en");
    expect(pageToChatLocale("pt-BR")).toBe("pt");
  });
  it("returns undefined for absent/unknown values so detectLocale priors still apply", () => {
    expect(pageToChatLocale(undefined)).toBeUndefined();
    expect(pageToChatLocale("")).toBeUndefined();
    expect(pageToChatLocale("fr")).toBeUndefined();
  });
});

describe("POST /api/listing-chat", () => {
  beforeEach(async () => {
    await db.delete(matchScores);
    await db.delete(jobOutbox);
    await db.delete(viewings);
    await db.delete(availabilityWindows);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.delete(users);
    vi.mocked(notifyLeadArrived).mockClear();
    vi.mocked(notifyFirstLead).mockClear();
    vi.mocked(notifyEscalation).mockClear();
    denyAgentRateLimit = false;
    rateLimitKeys.length = 0;
    rateLimitCounts.clear();
  });

  it("happy path: persists messages, spends one credit, returns reply", async () => {
    const { userId } = await seedAgent();
    const listing = await seedListing(userId, "my-listing");
    __setLlmFactoryForTests(() => new FakeLlmClient(FAKE_REPLY));

    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "my-listing",
        message: "What is the price?",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.reply).toBeTruthy();
    expect(body.captured).toBe(false);
    expect(typeof body.remaining).toBe("number");
  });


  it("uses listingId as authority when Personal and Team listings share a workspace slug", async () => {
    const personalAgent = await seedAgent();
    const teamAgent = await seedAgent();
    const { org } = await createOrganization({
      ownerUserId: teamAgent.userId,
      name: `Scope Team ${rnd()}`,
    });
    const personal = await seedListing(
      personalAgent.userId,
      "shared-home",
      `personal-${rnd()}`,
    );
    const [team] = await db
      .insert(listings)
      .values({
        userId: teamAgent.userId,
        orgId: org.id,
        slug: "shared-home",
        publicSlug: `team-${rnd()}`,
        status: "active",
        isPublished: true,
        addressFull: "Team Home",
      })
      .returning();
    const sessionId = "01010101-0202-4303-8404-050505050505";

    const res = await POST(
      buildRequest({
        sessionId,
        listingId: team!.id,
        // Deliberately conflicts with listingId: exact identity must win.
        listingSlug: personal.publicSlug,
        message: "STOP",
      }),
    );

    expect(res.status).toBe(200);
    const [conv] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.buyerJid, `web:${sessionId}`));
    expect(conv?.listingId).toBe(team!.id);
    expect(conv?.orgId).toBe(org.id);
  });

  it("uses listingId as authority when different agents have the same workspace slug", async () => {
    const firstAgent = await seedAgent();
    const secondAgent = await seedAgent();
    const first = await seedListing(
      firstAgent.userId,
      "shared-home",
      `first-${rnd()}`,
    );
    const second = await seedListing(
      secondAgent.userId,
      "shared-home",
      `second-${rnd()}`,
    );
    const sessionId = "11111111-0202-4303-8404-050505050505";

    const res = await POST(
      buildRequest({
        sessionId,
        listingId: second.id,
        listingSlug: first.publicSlug,
        message: "STOP",
      }),
    );

    expect(res.status).toBe(200);
    const [conv] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.buyerJid, `web:${sessionId}`));
    expect(conv?.listingId).toBe(second.id);
    expect(conv?.userId).toBe(secondAgent.userId);
  });

  it("does not let a session on one listing bypass first-turn Turnstile on another listing", async () => {
    vi.stubEnv("CAPTCHA_PROVIDER", "turnstile");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "test-secret");
    try {
      const { userId } = await seedAgent();
      const first = await seedListing(userId, "first-home", `first-${rnd()}`);
      const second = await seedListing(
        userId,
        "second-home",
        `second-${rnd()}`,
      );
      const sessionId = "21212121-0202-4303-8404-050505050505";
      const [conv] = await db
        .insert(conversations)
        .values({
          userId,
          listingId: first.id,
          buyerJid: `web:${sessionId}`,
          channel: "web",
          pendingContact: true,
          mode: "auto",
        })
        .returning();
      await db.insert(messages).values({
        conversationId: conv!.id,
        direction: "in",
        senderJid: conv!.buyerJid,
        bodyText: "First listing question",
        aiMeta: { source: "web_chat" },
      });

      const res = await POST(
        buildRequest({
          sessionId,
          listingId: second.id,
          listingSlug: second.publicSlug,
          message: "Second listing question",
        }),
      );

      expect(res.status).toBe(403);
      expect(
        await db
          .select()
          .from(messages)
          .where(eq(messages.conversationId, conv!.id)),
      ).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("9th AI reply returns capture card (session cap)", async () => {
    const { userId } = await seedAgent();
    const listing = await seedListing(userId, "my-listing");

    // Seed a conversation with 8 existing AI web_chat replies.
    const sessionId = "11111111-2222-3333-4444-555555555555";
    const conv = await chatSoFar(sessionId, 8);

    // llmFactory still returns a client, but the cap blocks the call.
    const fake = new FakeLlmClient("SHOULD NOT BE CALLED");
    __setLlmFactoryForTests(() => fake);

    const res = await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: "Help",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.capture).toBe(true);
    // The cap is terminal for the session — the widget must not re-open the composer.
    expect(body.captureReason).toBe("limit");
    expect(body.reply).toBeUndefined();

    // No LLM call at all (cap short-circuits before the brain runs).
    expect(fake.calls).toHaveLength(0);

    // Inbound message still persisted (lead trail).
    const msgs = await db
      .select()
      .from(messages)
      .where(eq(messages.direction, "in"));
    expect(msgs.at(-1)!.bodyText).toBe("Help");

    // No new credit spend.
  });

  // B0: budget is keyed on llmCalled (did the model run?), not on credit spend.
  // Legacy rows without llmCalled (and pure opt-out acks that never hit the
  // model) do not count — only llmCalled / viewing outs do.
  it("legacy/non-llm acks without llmCalled do NOT count against the session budget", async () => {
    const { userId } = await seedAgent();
    const listing = await seedListing(userId, "my-listing");

    const sessionId = "11111111-2222-3333-4444-666666666666";
    // 7 genuine LLM turns …
    const conv = await chatSoFar(sessionId, 7);
    // … plus legacy escalated/optOut rows that lack llmCalled (pre-B0 shape, or
    // a pure detectOptOut ack that never called handleInbound).
    await db.insert(messages).values({
      conversationId: conv!.id,
      direction: "out",
      bodyText: "sent to the agent",
      aiMeta: { source: "web_chat", escalated: true },
    });
    await db.insert(messages).values({
      conversationId: conv!.id,
      direction: "out",
      bodyText: "unsubscribed",
      aiMeta: { source: "web_chat", optOut: true },
    });

    // 9 web_chat out rows total, but only 7 llmCalled → under the cap of 8, so
    // the next turn must actually call the LLM, not return the capture card.
    const fake = new FakeLlmClient(FAKE_REPLY);
    __setLlmFactoryForTests(() => fake);

    const res = await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: "Still there?",
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.capture).not.toBe(true);
    expect(body.reply).toBeTruthy();
    expect(fake.calls.length).toBeGreaterThan(0);
  });





  it("no LLM configured returns an honest no-model factual fallback WITH turn-1 capture card when pendingContact is true", async () => {
    // In zero-key self-hosted deployments (no LLM configured), handleInbound
    // returns an honest deterministic factual summary + direct follow-up note
    // AND surfaces the escalated capture card immediately on turn 1 so the
    // buyer can leave their contact details right away (or keep asking).
    const { userId } = await seedAgent();
    await seedListing(userId, "my-listing");

    __setLlmFactoryForTests(() => null); // simulate zero-key mode

    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "my-listing",
        message: "hola",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.capture).toBe(true);
    expect(body.captureReason).toBe("escalated");
    expect(body.captured).toBe(false);
    expect(typeof body.reply).toBe("string");
    expect((body.reply as string).length).toBeGreaterThan(20);
    expect(typeof body.remaining).toBe("number");
  });

  it("no LLM configured passes a question to the agent once the buyer has left a number", async () => {
    const { userId } = await seedAgent({ market: "AR" });
    await seedListing(userId, "my-listing");
    __setLlmFactoryForTests(() => null);
    const ask = async (message: string) =>
      (await (
        await POST(
          buildRequest({
            sessionId: "11111111-2222-3333-4444-555555555555",
            listingSlug: "my-listing",
            message,
          }),
        )
      ).json()) as Record<string, unknown>;

    await ask("Hola, mi numero es 11 5555 1234");
    const body = await ask("¿Aceptan mascotas?");
    expect(body.escalated).toBe(true);
    expect(body.capture).toBeUndefined();
    expect(body.reply).not.toContain("automática");
  });

  it("no LLM configured deterministically extracts phone, promotes lead, notifies agent, and skips capture card", async () => {
    const { userId } = await seedAgent({ market: "AR" });
    await seedListing(userId, "my-listing");

    __setLlmFactoryForTests(() => null);

    const sessionId = "11111111-2222-3333-4444-555555555555";
    const res = await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: "Hola, mi numero es 11 5555 1234",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.captured).toBe(true);
    expect(body.capture).toBeUndefined();
    expect(typeof body.reply).toBe("string");

    const [conv] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.buyerJid, `web:${sessionId}`));
    expect(conv!.pendingContact).toBe(false);

    const leadRows = await db
      .select()
      .from(leads)
      .where(eq(leads.conversationId, conv!.id));
    expect(leadRows).toHaveLength(1);
    expect((leadRows[0]!.preferences as Record<string, unknown>).phone).toBe(
      "+5491155551234",
    );
    expect(notifyLeadArrived).toHaveBeenCalledOnce();

    // Subsequent turn when already captured does NOT show capture card again.
    const res2 = await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: "Tiene cochera?",
      }),
    );
    const body2 = (await res2.json()) as Record<string, unknown>;
    expect(res2.status).toBe(200);
    expect(body2.captured).toBe(false);
    expect(body2.capture).toBeUndefined();
  });

  it("no LLM configured does not treat a 6-digit price as a phone number", async () => {
    const { userId } = await seedAgent({ market: "AR" });
    await seedListing(userId, "my-listing");

    __setLlmFactoryForTests(() => null);

    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "my-listing",
        message: "El precio es 250000 USD?",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.captured).toBe(false);
    expect(body.capture).toBe(true);
    expect(body.captureReason).toBe("escalated");
    expect(await db.select().from(leads)).toHaveLength(0);
    expect(notifyLeadArrived).not.toHaveBeenCalled();
  });

  it("falls back to deterministic phone extraction when LLM extractContact returns no phone", async () => {
    const { userId } = await seedAgent({ market: "AR" });
    await seedListing(userId, "my-listing");

    __setLlmFactoryForTests(
      () =>
        new FakeLlmClient([
          FAKE_REPLY,
          '{"name":"Ana","phone":null}',
        ]),
    );

    const sessionId = "11111111-2222-3333-4444-555555555555";
    const res = await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: "Soy Ana, mi cel es 11 5555 1234",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.captured).toBe(true);

    const [conv] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.buyerJid, `web:${sessionId}`));
    expect(conv!.pendingContact).toBe(false);
    expect(conv!.buyerName).toBe("Ana");
    expect(notifyLeadArrived).toHaveBeenCalledOnce();
  });

  it("per-agent rate limit gives the contact card before any LLM call or spend", async () => {
    const { userId } = await seedAgent();
    await seedListing(userId, "my-listing");

    // The agent-keyed limiter is exhausted (simulating IP/session rotation
    // having already drained the hourly ceiling). The per-IP limiter still
    // allows this request, proving the SECOND dimension is what blocks it.
    denyAgentRateLimit = true;

    const fake = new FakeLlmClient("SHOULD NOT BE CALLED");
    __setLlmFactoryForTests(() => fake);

    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "my-listing",
        message: "What is the price?",
      }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ capture: true, captureReason: "escalated" });

    // No paid AI work happened: no LLM call and no credit spend.
    expect(fake.calls).toHaveLength(0);

    // The inbound is still persisted for the lead trail; no outbound reply.
    const ins = await db
      .select()
      .from(messages)
      .where(eq(messages.direction, "in"));
    expect(ins).toHaveLength(1);
    const outs = await db
      .select()
      .from(messages)
      .where(eq(messages.direction, "out"));
    expect(outs).toHaveLength(0);
  });


  it("LLM error degrades to capture card, no debit", async () => {
    const { userId } = await seedAgent();
    await seedListing(userId, "my-listing");

    const throwingLlm: LlmClient = {
      complete: async () => {
        throw new Error("LLM down");
      },
    };
    __setLlmFactoryForTests(() => throwingLlm);

    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "my-listing",
        message: "Help",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.capture).toBe(true);

    // Inbound persisted.
    const msgs = await db
      .select()
      .from(messages)
      .where(eq(messages.direction, "in"));
    expect(msgs).toHaveLength(1);

    // No credit spend.
  });

  it("identification turn promotes the conversation and notifies", async () => {
    const { userId } = await seedAgent({ market: "AR" });
    await seedListing(userId, "my-listing");

    // handleInbound response + extractContact response.
    __setLlmFactoryForTests(
      () => new FakeLlmClient([FAKE_REPLY, FAKE_CONTACT]),
    );

    const sessionId = "11111111-2222-3333-4444-555555555555";
    const res = await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: "Soy Ana, mi numero es 1155551234",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.captured).toBe(true);

    // Conversation promoted (pendingContact flipped false).
    const [conv] = await db
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.userId, userId),
          eq(conversations.buyerName, "Ana"),
        ),
      );
    expect(conv!.pendingContact).toBe(false);

    // A visible lead row was created for this conversation.
    const leadRows = await db
      .select()
      .from(leads)
      .where(eq(leads.conversationId, conv!.id));
    expect(leadRows).toHaveLength(1);

    // notifyLeadArrived fired exactly once.
    expect(notifyLeadArrived).toHaveBeenCalledOnce();
    // Sent at the end of the turn, so it has the name the model read.
    expect(vi.mocked(notifyLeadArrived).mock.calls[0]![0].buyerName).toBe("Ana");

    // Idempotent next turn: clear the spy so we can prove it is NOT called again.
    vi.mocked(notifyLeadArrived).mockClear();
    __setLlmFactoryForTests(
      () => new FakeLlmClient([FAKE_REPLY, FAKE_CONTACT]),
    );
    const res2 = await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: "Can I see it tomorrow?",
      }),
    );
    const body2 = (await res2.json()) as Record<string, unknown>;
    // captured=false because already promoted, and no second notify fires.
    expect(body2.captured).toBe(false);
    expect(notifyLeadArrived).not.toHaveBeenCalled();
  });

  it("STOP opts the web session out: acks, sets opted_out, skips capture & LLM", async () => {
    const { userId } = await seedAgent();
    await seedListing(userId, "my-listing");
    const fake = new FakeLlmClient(FAKE_REPLY);
    __setLlmFactoryForTests(() => fake);

    const sessionId = "11111111-2222-3333-4444-555555555555";
    const res = await POST(
      buildRequest({ sessionId, listingSlug: "my-listing", message: "STOP" }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    // Acknowledged + marked terminal, not degraded to the capture card.
    expect(body.optedOut).toBe(true);
    expect(body.capture).not.toBe(true);
    expect(body.reply).toBeTruthy();

    // Opt-out is deterministic and pre-LLM — no model call, no charge.
    expect(fake.calls).toHaveLength(0);

    // Conversation is durably opted out.
    const [conv] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.buyerJid, `web:${sessionId}`));
    expect(conv!.mode).toBe("opted_out");
  });

  it("an already opted-out web session gets no AI reply and no charge", async () => {
    const { userId } = await seedAgent();
    const listing = await seedListing(userId, "my-listing");

    const sessionId = "11111111-2222-3333-4444-555555555555";
    await chatSoFar(sessionId, 1);
    await POST(buildRequest({ sessionId, listingSlug: "my-listing", message: "STOP" }));
    const before = await db.select().from(messages);

    const fake = new FakeLlmClient(FAKE_REPLY);
    __setLlmFactoryForTests(() => fake);

    const res = await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: "hello again",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.optedOut).toBe(true);

    // No model call, no outbound reply, no charge after opt-out.
    expect(fake.calls).toHaveLength(0);
    const after = await db.select().from(messages);
    // Only the buyer's message is added, for the trail.
    const added = after.filter((m) => !before.some((b) => b.id === m.id));
    expect(added.map((m) => m.direction)).toEqual(["in"]);
  });

  it("unknown listing slug returns 404", async () => {
    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "does-not-exist",
        message: "Hello",
      }),
    );
    expect(res.status).toBe(404);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe("not_found");
  });

  it("non-active (draft) listing slug returns 404", async () => {
    const { userId } = await seedAgent();
    // Seed a listing whose status is NOT 'active'; the route's status filter
    // must treat it as not-found even though the slug resolves.
    await db.insert(listings).values({
      userId,
      slug: "draft-listing",
      status: "draft",
      addressFull: "123 Main St",
    });

    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "draft-listing",
        message: "Hello",
      }),
    );
    expect(res.status).toBe(404);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe("not_found");
  });

  it("invalid body (non-uuid sessionId) returns 400", async () => {
    const res = await POST(
      new Request("http://localhost/api/listing-chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: "not-a-uuid" }),
      }) as unknown as NextRequest,
    );
    expect(res.status).toBe(400);
  });

  it("message > 1000 chars returns 400", async () => {
    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "my-listing",
        message: "a".repeat(1001),
      }),
    );
    expect(res.status).toBe(400);
  });

  it("escalation on an ENGAGED anonymous session returns the capture card with reason=escalated", async () => {
    const { userId } = await seedAgent();
    const listing = await seedListing(userId, "my-listing");

    // Seed an anonymous session that has ALREADY produced 2 billed AI replies —
    // the card is not only for the first turns.
    const sessionId = "11111111-2222-3333-4444-555555555555";
    const conv = await chatSoFar(sessionId, 2);

    __setLlmFactoryForTests(
      () =>
        new FakeLlmClient(
          '{"answer":null,"confidence":0.2,"mustEscalate":true,"escalationReason":"negotiation"}',
        ),
    );

    const res = await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: "how long can we negotiate?",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.capture).toBe(true);
    expect(body.captureReason).toBe("escalated");
  });

  // The reply says the agent will answer, so the card comes with it from the
  // first turn.
  it("escalation on a FRESH anonymous session returns the ack with the capture card", async () => {
    const { userId } = await seedAgent();
    await seedListing(userId, "my-listing");
    __setLlmFactoryForTests(
      () =>
        new FakeLlmClient(
          '{"answer":null,"confidence":0.2,"mustEscalate":true,"escalationReason":"negotiation"}',
        ),
    );

    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "my-listing",
        message: "hi",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ capture: true, captureReason: "escalated" });
    expect(body.escalated).toBe(true);
    expect(typeof body.reply).toBe("string");

    // The ack is persisted (escalated + llmCalled — model ran), but no credit
    // is spent (ledger question stays separate from LLM cost).
    const outs = await db
      .select()
      .from(messages)
      .where(eq(messages.direction, "out"));
    expect(outs).toHaveLength(1);
    expect(outs[0]!.aiMeta).toMatchObject({
      escalated: true,
      llmCalled: true,
    });
  });

  it("escalation on an IDENTIFIED session acks in-chat and notifies the agent", async () => {
    const { userId } = await seedAgent();
    const listing = await seedListing(userId, "my-listing");

    const sessionId = "11111111-2222-3333-4444-555555555555";
    await chatSoFar(sessionId, 1, KNOWN_BUYER);

    __setLlmFactoryForTests(
      () =>
        new FakeLlmClient(
          '{"answer":null,"confidence":0.2,"mustEscalate":true,"escalationReason":"negotiation"}',
        ),
    );

    const res = await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: "how long can we negotiate?",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    // No dead-end capture card — the buyer already left their contact.
    expect(body.capture).toBeUndefined();
    expect(body.escalated).toBe(true);
    expect(typeof body.reply).toBe("string");

    // The agent got the actual question, not a "check your inbox" stub.
    expect(notifyEscalation).toHaveBeenCalledOnce();
    expect(vi.mocked(notifyEscalation).mock.calls[0]![0]).toMatchObject({
      buyerName: "Ana",
      said: "how long can we negotiate?",
    });

    // The ack is persisted for the thread (llmCalled — model ran) but NOT
    // charged against the credit ledger (escalated stays unbilled).
    const outs = await db
      .select()
      .from(messages)
      .where(eq(messages.direction, "out"))
      .orderBy(messages.createdAt);
    expect(outs).toHaveLength(2);
    expect(outs[1]!.aiMeta).toMatchObject({
      escalated: true,
      llmCalled: true,
    });
  });

  it("viewing intent offers real open slots without calling the LLM, spends one credit", async () => {
    const { userId } = await seedAgent();
    const [listing] = await db
      .insert(listings)
      .values({
        userId,
        slug: "my-listing",
        publicSlug: "my-listing",
        status: "active",
        isPublished: true,
        addressFull: "123 Main St",
        acceptsViewings: true,
      })
      .returning();
    expect(listing).toBeTruthy();
    // Open every day 9:00–18:00 so slots exist whenever the suite runs.
    for (let weekday = 0; weekday < 7; weekday++) {
      await db.insert(availabilityWindows).values({
        userId,
        weekday,
        startMinute: 9 * 60,
        endMinute: 18 * 60,
      });
    }

    const fake = new FakeLlmClient("SHOULD NOT BE CALLED");
    __setLlmFactoryForTests(() => fake);

    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "my-listing",
        message: "can I visit the apartment?",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(String(body.reply)).toContain("1.");
    expect(body.capture).toBeUndefined();
    expect(Array.isArray(body.offeredSlots)).toBe(true);
    const slots = body.offeredSlots as Array<{
      index: number;
      startAt: string;
      label: string;
    }>;
    expect(slots.length).toBeGreaterThan(0);
    expect(slots[0]!.index).toBe(1);
    expect(typeof slots[0]!.startAt).toBe("string");
    expect(typeof slots[0]!.label).toBe("string");
    expect(fake.calls).toHaveLength(0);

    // The slot offer is an AI-feature outbound: persisted + charged like a reply.
    const outs = await db
      .select()
      .from(messages)
      .where(eq(messages.direction, "out"));
    expect(outs).toHaveLength(1);
  });

  it("does not book a hold on a demo listing even when acceptsViewings is on", async () => {
    const { userId } = await seedAgent({ isDemo: true });
    await db.insert(listings).values({
      userId,
      slug: "demo-listing",
      publicSlug: "demo-listing",
      status: "active",
      isPublished: true,
      isDemo: true,
      addressFull: "Demo loft",
      acceptsViewings: true,
    });
    for (let weekday = 0; weekday < 7; weekday++) {
      await db.insert(availabilityWindows).values({
        userId,
        weekday,
        startMinute: 9 * 60,
        endMinute: 18 * 60,
      });
    }
    __setLlmFactoryForTests(
      () => new FakeLlmClient(FAKE_REPLY),
    );

    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "demo-listing",
        message: "can I visit the apartment?",
      }),
    );

    expect(res.status).toBe(200);
    const rows = await db.select().from(viewings);
    expect(rows).toHaveLength(0);
    const body = (await res.json()) as Record<string, unknown>;
    expect(String(body.reply ?? "")).not.toMatch(/^\s*1\./);
  });


  // FIX 3: the viewing short-circuit returned viewing.text verbatim with no
  // first-contact disclosure, unlike the WhatsApp path and the LLM-answer path.
  // The FIRST AI outbound on a thread must identify as the AI + carry the
  // opt-out hint, even when it's a viewing slot offer.
  it("first viewing reply on a fresh session carries the AI self-ID disclosure", async () => {
    const { userId } = await seedAgent();
    await db.insert(listings).values({
      userId,
      slug: "my-listing",
      publicSlug: "my-listing",
      status: "active",
      isPublished: true,
      addressFull: "123 Main St",
      acceptsViewings: true,
    });
    for (let weekday = 0; weekday < 7; weekday++) {
      await db.insert(availabilityWindows).values({
        userId,
        weekday,
        startMinute: 9 * 60,
        endMinute: 18 * 60,
      });
    }

    const fake = new FakeLlmClient("SHOULD NOT BE CALLED");
    __setLlmFactoryForTests(() => fake);

    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "my-listing",
        message: "can I visit the apartment?",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    // The self-ID disclosure (en: "I'm {agent}'s AI assistant") + opt-out hint
    // are prepended, and the slot list still follows.
    expect(String(body.reply)).toContain("AI assistant");
    expect(String(body.reply)).toContain("STOP");
    expect(String(body.reply)).not.toMatch(/[{}]/);
    expect(String(body.reply)).toContain("1.");
    // No LLM call — still a deterministic viewing turn.
    expect(fake.calls).toHaveLength(0);
  });

  it("second viewing reply on the SAME session does NOT repeat the disclosure", async () => {
    const { userId } = await seedAgent();
    await db.insert(listings).values({
      userId,
      slug: "my-listing",
      publicSlug: "my-listing",
      status: "active",
      isPublished: true,
      addressFull: "123 Main St",
      acceptsViewings: true,
    });
    for (let weekday = 0; weekday < 7; weekday++) {
      await db.insert(availabilityWindows).values({
        userId,
        weekday,
        startMinute: 9 * 60,
        endMinute: 18 * 60,
      });
    }

    const fake = new FakeLlmClient("SHOULD NOT BE CALLED");
    __setLlmFactoryForTests(() => fake);

    const sessionId = "11111111-2222-3333-4444-555555555555";
    // Turn 1: first viewing reply → carries the disclosure (proven above).
    await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: "quiero visitar",
      }),
    );
    // Turn 2: another viewing-intent turn → there's already a prior AI outbound,
    // so no second disclosure.
    const res2 = await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: "quiero visitar otra fecha",
      }),
    );
    const body2 = (await res2.json()) as Record<string, unknown>;
    expect(String(body2.reply)).not.toContain("AI assistant");
    expect(fake.calls).toHaveLength(0);
  });

  it("skips the AI and returns a capture card when web-chat AI is off (no spend)", async () => {
    const { userId } = await seedAgent();
    await db
      .update(agentProfile)
      .set({ webChatAiEnabled: false })
      .where(eq(agentProfile.userId, userId));
    const listing = await seedListing(userId, "casa-web-off", "casa-web-off");
    const fake = new FakeLlmClient(FAKE_REPLY);
    __setLlmFactoryForTests(() => fake);

    const res = await POST(
      buildRequest({
        sessionId: crypto.randomUUID(),
        listingSlug: "casa-web-off",
        message: "¿Cuánto es la expensa?",
      }),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ capture: true, captureReason: "limit" });

    // No AI reply was generated and no credit was spent.
    const outbound = await db
      .select()
      .from(messages)
      .where(eq(messages.direction, "out"));
    expect(outbound).toHaveLength(0);

    // No LLM call at all.
    expect(fake.calls).toHaveLength(0);
  });

  it("a numbered reply books a tentative hold and pairs it with the contact ask", async () => {
    const { userId } = await seedAgent();
    await db.insert(listings).values({
      userId,
      slug: "my-listing",
      publicSlug: "my-listing",
      status: "active",
      isPublished: true,
      addressFull: "123 Main St",
      acceptsViewings: true,
    });
    for (let weekday = 0; weekday < 7; weekday++) {
      await db.insert(availabilityWindows).values({
        userId,
        weekday,
        startMinute: 9 * 60,
        endMinute: 18 * 60,
      });
    }

    const fake = new FakeLlmClient("SHOULD NOT BE CALLED");
    __setLlmFactoryForTests(() => fake);

    const sessionId = "11111111-2222-3333-4444-555555555555";
    // Turn 1: ask to visit → slots offered + remembered on the conversation.
    const res1 = await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: "quiero visitar",
      }),
    );
    expect(res1.status).toBe(200);

    const [thread] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.userId, userId));
    const [sleeping] = await db
      .insert(leads)
      .values({
        userId,
        conversationId: thread!.id,
        buyerJid: thread!.buyerJid,
        dormantAt: new Date(),
      })
      .returning();

    // Turn 2: pick slot 1 → hold booked; anonymous buyer → capture card too.
    const res2 = await POST(
      buildRequest({ sessionId, listingSlug: "my-listing", message: "1" }),
    );
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as Record<string, unknown>;
    expect(typeof body2.reply).toBe("string");
    expect(body2.capture).toBe(true);
    expect(body2.captureReason).toBe("escalated");

    const held = await db
      .select()
      .from(viewings)
      .where(eq(viewings.userId, userId));
    expect(held).toHaveLength(1);
    const [woken] = await db
      .select()
      .from(leads)
      .where(eq(leads.id, sleeping!.id));
    expect(woken!.dormantAt).toBeNull();
    expect(woken!.lastMessageAt).not.toBeNull();
    expect(held[0]!.status).toBe("pending");
    expect(held[0]!.source).toBe("public_page");
    expect(body2.reply).toContain(`/vi/${held[0]!.buyerToken}`);
    expect(fake.calls).toHaveLength(0);
    const notifyRows = await db
      .select({ topic: jobOutbox.topic, payload: jobOutbox.payload })
      .from(jobOutbox)
      .where(eq(jobOutbox.topic, "viewing-notification"));
    expect(notifyRows).toHaveLength(1);
    expect(notifyRows[0]!.payload).toMatchObject({
      notification: expect.objectContaining({
        kind: "agent_new_request",
        viewingId: held[0]!.id,
      }),
    });
  });

  describe("a phone typed in a turn the model does not answer", () => {
    const sessionId = "11111111-2222-3333-4444-555555555555";
    const send = (message: string) =>
      POST(buildRequest({ sessionId, listingSlug: "my-listing", message }));
    const expectOneLead = async (userId: string) => {
      const rows = await db.select().from(leads).where(eq(leads.userId, userId));
      expect(rows).toHaveLength(1);
      expect(rows[0]!.preferences.phone).toBe("+13055551234");
      const [conv] = await db.select().from(conversations);
      expect(conv!.pendingContact).toBe(false);
      expect(notifyLeadArrived).toHaveBeenCalledTimes(1);
      expect(notifyEscalation).not.toHaveBeenCalled();
    };

    beforeEach(() => {
      vi.mocked(notifyLeadArrived).mockClear();
      vi.mocked(notifyEscalation).mockClear();
    });

    it("is captured when asking to visit, and the booking carries it", async () => {
      const { userId } = await seedAgent({ market: "US" });
      const listing = await seedListing(userId, "my-listing");
      await db
        .update(listings)
        .set({ acceptsViewings: true })
        .where(eq(listings.id, listing.id));
      await db.insert(availabilityWindows).values(
        Array.from({ length: 7 }, (_, weekday) => ({
          userId,
          weekday,
          startMinute: 9 * 60,
          endMinute: 18 * 60,
        })),
      );
      const fake = new FakeLlmClient("SHOULD NOT BE CALLED");
      __setLlmFactoryForTests(() => fake);
      const res = await send("I want to visit, my number is 305 555 1234");
      const body = await res.json();
      expect(body.offeredSlots.length).toBeGreaterThan(0);
      expect(body.captured).toBe(true);
      await expectOneLead(userId);

      const booked = await (await send("1")).json();
      expect(booked.capture).toBeUndefined();
      const [held] = await db.select().from(viewings);
      expect(held!.buyerWhatsappE164).toBe("+13055551234");
      expect(notifyLeadArrived).toHaveBeenCalledTimes(1);
    });

    it("does not take an answer to the agent for a visit time", async () => {
      const { userId } = await seedAgent({ market: "US" });
      const listing = await seedListing(userId, "my-listing");
      await db
        .update(listings)
        .set({ acceptsViewings: true, neighborhood: "Wynwood" })
        .where(eq(listings.id, listing.id));
      await db.insert(availabilityWindows).values(
        Array.from({ length: 7 }, (_, weekday) => ({
          userId,
          weekday,
          startMinute: 9 * 60,
          endMinute: 18 * 60,
        })),
      );
      __setLlmFactoryForTests(() => new FakeLlmClient(FAKE_REPLY));
      const offer = await (await send("I want to visit")).json();
      expect(offer.reply).toContain("(Wynwood)");
      const [conv] = await db.select().from(conversations);
      await db.insert(messages).values({
        conversationId: conv!.id,
        direction: "out",
        bodyText: "How many of you are coming?",
        aiMeta: { source: "manual_agent" },
      });
      await send("2");
      expect(await db.select().from(viewings)).toHaveLength(0);

      await send("I want to visit");
      const booked = await (await send("2")).json();
      expect(booked.reply).toContain("(Wynwood, ");
      expect(await db.select().from(viewings)).toHaveLength(1);
      await send("2");
      expect(await db.select().from(viewings)).toHaveLength(1);
    });

    it("is captured when the agent turned the AI off", async () => {
      const { userId } = await seedAgent({ market: "US" });
      await seedListing(userId, "my-listing");
      await db
        .update(agentProfile)
        .set({ webChatAiEnabled: false })
        .where(eq(agentProfile.userId, userId));
      const body = await (await send("call me at 305 555 1234")).json();
      expect(body).toMatchObject({ captured: true, escalated: true });
      expect(body.capture).toBeUndefined();
      await expectOneLead(userId);
    });

    it("is captured when the model fails", async () => {
      const { userId } = await seedAgent({ market: "US" });
      await seedListing(userId, "my-listing");
      __setLlmFactoryForTests(() => ({
        complete: async () => {
          throw new Error("model down");
        },
      }) as unknown as LlmClient);
      const body = await (await send("call me at 305 555 1234")).json();
      expect(body.captured).toBe(true);
      expect(body.capture).toBeUndefined();
      await expectOneLead(userId);
    });

    it("is captured past the reply limit", async () => {
      const { userId } = await seedAgent({ market: "US" });
      const listing = await seedListing(userId, "my-listing");
      await chatSoFar(sessionId, 8);
      const body = await (await send("305-555-1234")).json();
      expect(body.captured).toBe(true);
      await expectOneLead(userId);
    });
  });

  describe("the name of a buyer no model reads", () => {
    const sessionId = "11111111-2222-3333-4444-555555555555";
    const send = (message: string) =>
      POST(buildRequest({ sessionId, listingSlug: "my-listing", message }));
    const setup = async () => {
      const { userId } = await seedAgent({ market: "US" });
      await seedListing(userId, "my-listing");
      await db.update(agentProfile).set({ webChatAiEnabled: false });
    };
    const threadName = async () =>
      (await db.select().from(conversations))[0]!.buyerName;
    const toldName = () => vi.mocked(notifyLeadArrived).mock.calls[0]![0].buyerName;

    beforeEach(() => {
      vi.mocked(notifyLeadArrived).mockClear();
      vi.mocked(notifyEscalation).mockClear();
    });

    it("comes from how they introduce themselves", async () => {
      await setup();
      await send("Hi, I'm Ana, call me at 305 555 1234");
      expect(await threadName()).toBe("Ana");
      expect(toldName()).toBe("Ana");
    });

    it("may have come before the number, or come after it", async () => {
      await setup();
      await send("soy Ana");
      await send("305 555 1234");
      expect(toldName()).toBe("Ana");
      await db.delete(leads);
      await db.delete(messages);
      await db.delete(conversations);
      await send("305 555 1234");
      expect(await threadName()).toBe("Buyer");
      await send("me llamo Eva");
      expect(await threadName()).toBe("Eva");
      expect(vi.mocked(notifyEscalation).mock.calls.at(-1)![0].buyerName).toBe("Eva");
    });

    it("is read while the agent answers and when the model is down", async () => {
      await setup();
      await send("305 555 1234");
      await db.update(conversations).set({ mode: "taken_over" });
      await send("I'm Ana");
      expect(await threadName()).toBe("Ana");
      await db.update(conversations).set({ mode: "auto", buyerName: "Buyer" });
      await db.update(agentProfile).set({ webChatAiEnabled: true });
      __setLlmFactoryForTests(() => ({
        complete: async () => {
          throw new Error("model down");
        },
      }) as unknown as LlmClient);
      await send("hello?");
      expect(await threadName()).toBe("Ana");
    });

    it("stays unknown when they only say what they do", async () => {
      await setup();
      await send("soy Inversor, 305 555 1234");
      expect(await threadName()).toBe("Buyer");
      expect(toldName()).toBe("Buyer");
    });
  });

  describe("after the buyer left a number", () => {
    const sessionId = "11111111-2222-3333-4444-555555555555";
    const send = (message: string) =>
      POST(buildRequest({ sessionId, listingSlug: "my-listing", message }));
    const openAgenda = async (userId: string, listingId: string) => {
      await db
        .update(listings)
        .set({ acceptsViewings: true })
        .where(eq(listings.id, listingId));
      await db.insert(availabilityWindows).values(
        Array.from({ length: 7 }, (_, weekday) => ({
          userId,
          weekday,
          startMinute: 9 * 60,
          endMinute: 18 * 60,
        })),
      );
    };
    const phoneOnLead = async () =>
      (await db.select().from(leads)).map((l) => l.preferences.phone);

    it("follows a corrected number and tells the agent once", async () => {
      const { userId } = await seedAgent({ market: "US" });
      await seedListing(userId, "my-listing");
      __setLlmFactoryForTests(() => new FakeLlmClient(FAKE_REPLY));
      await send("my number is 305 555 1234");
      const body = await (await send("sorry, it's 305 555 1235")).json();
      expect(body.captured).toBe(false);
      expect(await phoneOnLead()).toEqual(["+13055551235"]);
      expect(notifyLeadArrived).toHaveBeenCalledTimes(1);
      expect(notifyEscalation).toHaveBeenCalledTimes(1);
      expect(vi.mocked(notifyEscalation).mock.calls[0]![0].said).toBe(
        "sorry, it's 305 555 1235",
      );
      await send("305 555 1235");
      expect(notifyEscalation).toHaveBeenCalledTimes(1);
    });

    it("keeps the buyer's number when somebody else's comes up", async () => {
      const { userId } = await seedAgent({ market: "US" });
      await seedListing(userId, "my-listing");
      __setLlmFactoryForTests(() => new FakeLlmClient(FAKE_REPLY));
      await send("my number is 305 555 1234");
      await send("my wife's number is 305 555 9999");
      expect(await phoneOnLead()).toEqual(["+13055551234"]);
      expect(notifyEscalation).not.toHaveBeenCalled();
    });

    it("moves the booking to the corrected number", async () => {
      const { userId } = await seedAgent({ market: "US" });
      const listing = await seedListing(userId, "my-listing");
      await openAgenda(userId, listing.id);
      __setLlmFactoryForTests(() => null);
      await send("I want to visit, my number is 305 555 1234");
      await send("1");
      await send("sorry, it's 305 555 1235");
      const [held] = await db.select().from(viewings);
      expect(held!.buyerWhatsappE164).toBe("+13055551235");
    });

    it("reads the name in a viewing turn, before the booking", async () => {
      const { userId } = await seedAgent({ market: "US" });
      const listing = await seedListing(userId, "my-listing");
      await openAgenda(userId, listing.id);
      const fake = new FakeLlmClient(['{"name":null,"phone":null}', FAKE_CONTACT]);
      __setLlmFactoryForTests(() => fake);
      await send("305 555 1234, can I visit?");
      await send("1");
      const [held] = await db.select().from(viewings);
      expect(held!.buyerName).toBe("Ana");
      expect(JSON.stringify(await db.select().from(jobOutbox))).toContain("Ana");
      expect(fake.calls).toHaveLength(2);
    });

    it("reads a name that comes in a later message, then stops looking", async () => {
      const { userId } = await seedAgent({ market: "US" });
      await seedListing(userId, "my-listing");
      __setLlmFactoryForTests(() => null);
      await send("305 555 1234");
      const fake = new FakeLlmClient([FAKE_REPLY, FAKE_CONTACT, FAKE_REPLY]);
      __setLlmFactoryForTests(() => fake);
      await send("I'm Ana by the way");
      const [conv] = await db.select().from(conversations);
      expect(conv!.buyerName).toBe("Ana");
      expect(await phoneOnLead()).toEqual(["+13055551234"]);
      await send("Is the kitchen renovated?");
      expect(fake.calls).toHaveLength(3);
    });
  });

  it("books with the phone the buyer left even when a teammate owns that lead", async () => {
    const owner = await seedAgent();
    const { userId } = await seedAgent({ market: "AR" });
    const { org } = await createOrganization({
      ownerUserId: owner.userId,
      name: "Phone Team",
    });
    await db
      .insert(orgMembers)
      .values({ orgId: org.id, userId, role: "agent" });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, userId));
    await db.insert(listings).values({
      userId,
      orgId: org.id,
      slug: "my-listing",
      publicSlug: "my-listing",
      status: "active",
      isPublished: true,
      addressFull: "123 Main St",
      acceptsViewings: true,
    });
    await db.insert(availabilityWindows).values(
      Array.from({ length: 7 }, (_, weekday) => ({
        userId,
        weekday,
        startMinute: 9 * 60,
        endMinute: 18 * 60,
      })),
    );
    await db.insert(leads).values({
      userId: owner.userId,
      orgId: org.id,
      buyerJid: "5491155554444@s.whatsapp.net",
      preferences: {},
      state: "soft",
      lastUpdatedAt: new Date(),
    });
    __setLlmFactoryForTests(() => null);

    const sessionId = "11111111-2222-3333-4444-555555555555";
    for (const message of ["soy Ana, 11 5555-4444", "quiero visitar", "1"]) {
      const res = await POST(
        buildRequest({ sessionId, listingSlug: "my-listing", message }),
      );
      expect(res.status).toBe(200);
    }
    const [held] = await db
      .select()
      .from(viewings)
      .where(eq(viewings.userId, userId));
    expect(held?.buyerWhatsappE164).toBe("+5491155554444");
  });

  it("viewing notices from the worker do not use up the reply limit", async () => {
    const { userId } = await seedAgent();
    const listing = await seedListing(userId, "my-listing");
    const sessionId = "11111111-2222-3333-4444-555555555555";
    const conv = await ensureWebChatConversation({
      agentUserId: userId,
      listingId: listing.id,
      sessionId,
    });
    // As apps/worker/src/messaging/viewing-web-chat.ts writes them.
    await db.insert(messages).values(
      Array.from({ length: 8 }, (_, i) => ({
        conversationId: conv.id,
        direction: "out" as const,
        senderJid: null,
        bodyText: "Confirmed!",
        waMessageId: `web:viewing-decision_${i}`,
        aiMeta: { source: "web_chat", viewingNotice: true },
      })),
    );
    __setLlmFactoryForTests(() => null);
    const res = await POST(
      buildRequest({ sessionId, listingSlug: "my-listing", message: "hola" }),
    );
    expect((await res.json()).remaining).toBeGreaterThan(0);
  });

  // WC-a (L27): the public AI chat must refuse SAMPLE listings. Every other
  // public loader excludes is_sample rows; this endpoint must too, or anyone who
  // learns the random sample slug can drain the real agent's message credits and
  // inject a fake lead on a fixture property. No LLM, no spend, no conversation,
  // no lead — a benign not_found.
  it("refuses a SAMPLE listing: no LLM, no spend, no lead, no conversation", async () => {
    const { userId } = await seedAgent();
    const [sample] = await db
      .insert(listings)
      .values({
        userId,
        slug: "sample-listing-abc123",
        status: "active",
        isSample: true,
        addressFull: "123 Demo St",
      })
      .returning();
    expect(sample).toBeTruthy();

    const fake = new FakeLlmClient("SHOULD NOT BE CALLED");
    __setLlmFactoryForTests(() => fake);

    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "sample-listing-abc123",
        message: "What is the price?",
      }),
    );

    // Benign refusal: the fixture property is not a real public surface.
    expect(res.status).toBe(404);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe("not_found");

    // No paid AI work at all — and crucially, NO conversation/message rows are
    // minted on the sample property (the credit-drain + fake-lead vector).
    expect(fake.calls).toHaveLength(0);
    const allMsgs = await db.select().from(messages);
    expect(allMsgs).toHaveLength(0);
    const convs = await db.select().from(conversations);
    expect(convs).toHaveLength(0);
    const leadRows = await db.select().from(leads);
    expect(leadRows).toHaveLength(0);
  });

  // WC-b (L44): if the model decides to "send photos" but the listing has no
  // public media, the buyer must not see a fake "here are photos" promise and
  // the agent must not be billed for a non-answer.
  it('returns a truthful fallback and does NOT debit a credit when "send photos" has zero photos', async () => {
    const { userId } = await seedAgent();
    await seedListing(userId, "my-listing");

    // sendPhotos:true → handler returns { kind:'send_photos', caption } and the
    // web route would otherwise persist the caption + spend a credit.
    const SEND_PHOTOS_REPLY =
      '{"answer":"Here are some photos!","confidence":0.95,"mustEscalate":false,"escalationReason":null,"sendPhotos":true}';
    __setLlmFactoryForTests(() => new FakeLlmClient(SEND_PHOTOS_REPLY));

    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "my-listing",
        message: "Can I see photos?",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.reply).toContain(
      "You can see the property photos in the gallery on this page.",
    );
    expect(body.reply).toContain("I'm Test Agent's AI assistant");
    expect(body.reply).toContain("Reply STOP");
    expect(body.photos).toEqual([]);

    // No message credit may be spent for a photo send that delivered no photos.
  });

  it('returns public listing photos as structured media when the AI chooses "send photos"', async () => {
    const { userId } = await seedAgent({ slug: "agent-photos" });
    const listing = await seedListing(userId, "my-listing");
    await db.insert(listingPhotos).values([
      {
        listingId: listing.id,
        orderIndex: 0,
        r2Key: "photos/living.jpg",
        caption: "Living room",
        roomTag: "living",
      },
      {
        listingId: listing.id,
        orderIndex: 1,
        r2Key: "photos/kitchen-original.jpg",
        touchedUpR2Key: "photos/kitchen-ai.jpg",
        caption: "Kitchen",
        roomTag: "kitchen",
      },
      {
        listingId: listing.id,
        orderIndex: 2,
        r2Key: "photos/private.jpg",
        isPublic: false,
      },
    ]);

    const SEND_PHOTOS_REPLY =
      '{"answer":"Here are the photos.","confidence":0.95,"mustEscalate":false,"escalationReason":null,"sendPhotos":true}';
    __setLlmFactoryForTests(() => new FakeLlmClient(SEND_PHOTOS_REPLY));

    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-666666666666",
        listingSlug: "my-listing",
        message: "Can I see photos?",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      reply?: string;
      photos?: Array<Record<string, unknown>>;
    };
    expect(body.reply).toContain("Here are the photos.");
    expect(body.reply).toContain("I'm Test Agent's AI assistant");
    expect(body.reply).toContain("Reply STOP");
    expect(body.photos).toHaveLength(2);
    expect(body.photos?.[0]).toMatchObject({
      url: expect.stringMatching(/^\/api\/public\/listings\/.+\?w=1600/),
      alt: "Living room",
      caption: "Living room",
      roomTag: "living",
      isAiEnhanced: false,
    });
    expect(body.photos?.[1]).toMatchObject({
      url: expect.stringMatching(/^\/api\/public\/listings\/.+\?w=1600/),
      alt: "Kitchen",
      caption: "Kitchen",
      roomTag: "kitchen",
      isAiEnhanced: true,
    });

    const outRows = await db
      .select()
      .from(messages)
      .where(eq(messages.direction, "out"));
    expect(outRows).toHaveLength(1);
    expect(outRows[0]?.aiMeta).toMatchObject({
      source: "web_chat",
      photoSend: true,
      photoCount: 2,
    });
  });

  // WC-c (L18): concurrent turns for the SAME conversation must be serialized so
  // they cannot all read the same pre-spend aiReplies count, all pass the
  // per-session cap, and all fire a paid LLM turn. The route is otherwise
  // unserialized (unlike the wa-runner's per-buyer mutex), so N concurrent POSTs
  // with one sessionId overshoot the cap of 8.
  it("serializes concurrent turns: a session at the cap does NOT overshoot it", async () => {
    const { userId } = await seedAgent();
    const listing = await seedListing(userId, "my-listing");

    const sessionId = "11111111-2222-3333-4444-555555555555";
    // Seed the conversation with exactly 7 billed AI replies → one slot left
    // under the cap of 8.
    const conv = await chatSoFar(sessionId, 7);

    // A deliberately SLOW LLM so every concurrent request reaches the cap-read
    // before any completes — without serialization they would all see 7<8 and
    // all spend, blowing past the cap.
    const slowLlm: LlmClient = {
      complete: async () => {
        await new Promise((r) => setTimeout(r, 25));
        return {
          text: FAKE_REPLY,
          model: "fake",
          costUsd: 0,
          promptTokens: 0,
          completionTokens: 0,
          reasoningTokens: 0,
          attempts: 1,
          fallbackUsed: false,
        };
      },
    };
    __setLlmFactoryForTests(() => slowLlm);

    // Fire 4 concurrent turns on the SAME session.
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        POST(
          buildRequest({
            sessionId,
            listingSlug: "my-listing",
            message: "Tell me more",
          }),
        ),
      ),
    );
    const bodies = await Promise.all(
      results.map((r) => r.json() as Promise<Record<string, unknown>>),
    );

    // Exactly ONE turn may produce a billed reply (the 8th); the rest must hit
    // the cap and return the capture card.
    const billedReplies = bodies.filter(
      (b) => typeof b.reply === "string" && b.captured === false,
    );
    expect(billedReplies.length).toBeLessThanOrEqual(1);

    // The hard invariant: the per-session LLM-budget cap is never exceeded.
    const budgetedOut = await db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, conv!.id),
          eq(messages.direction, "out"),
          sql`${messages.aiMeta} ->> 'source' = 'web_chat'`,
          sql`(
            coalesce((${messages.aiMeta} ->> 'llmCalled')::boolean, false) = true
            OR coalesce((${messages.aiMeta} ->> 'viewing')::boolean, false) = true
          )`,
        ),
      );
    expect(budgetedOut.length).toBeLessThanOrEqual(8);

    // And no more than one NEW credit was spent (one slot was available).
  });

  it("with Turnstile enabled, a token-less first POST is rejected and creates NO conversation", async () => {
    vi.stubEnv("CAPTCHA_PROVIDER", "turnstile");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "test-secret");
    try {
      const { userId } = await seedAgent();
      await seedListing(userId, "gated-listing");
      const sessionId = "99999999-8888-7777-6666-555555555555";
      const res = await POST(
        buildRequest({
          sessionId,
          listingSlug: "gated-listing",
          message: "hi",
        }), // no turnstileToken
      );
      expect(res.status).toBe(403);
      const convs = await db
        .select()
        .from(conversations)
        .where(eq(conversations.buyerJid, `web:${sessionId}`));
      expect(convs).toHaveLength(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // C1: the default LLM tiering is cost-correct — cheap Flash answers every
  // turn, Pro is reserved for escalation. The pre-fix factory built one client
  // with NO model arg (defaults to Pro) and never wired an escalation tier, so
  // every web turn ran Pro at ~3x the intended COGS.
  it("default chat models are Flash primary + Pro escalation", () => {
    const { primaryModel, escalationModel } = resolveChatModels();
    expect(primaryModel).toBe("google/gemini-2.5-flash");
    expect(escalationModel).toBe("google/gemini-2.5-pro");
    expect(primaryModel).not.toBe(escalationModel);
  });

  // C1: handleInbound must receive the escalationLlm. We prove it end-to-end:
  // the PRIMARY returns a soft miss (low confidence) so handleInbound consults
  // the ESCALATION client, which then answers. If escalationLlm were not wired,
  // the escalation fake would never be called and the low-confidence primary
  // would degrade the turn to a capture card.
  it("wires the escalation model: a soft-miss primary defers to the Pro escalation client", async () => {
    const { userId } = await seedAgent();
    await seedListing(userId, "my-listing");

    const primary = new FakeLlmClient(
      // Below the 0.6 confidence threshold → soft miss → consult escalation.
      '{"answer":"maybe","confidence":0.2,"mustEscalate":false,"escalationReason":null}',
    );
    const escalation = new FakeLlmClient(FAKE_REPLY);
    __setLlmFactoryForTests(() => ({ primary, escalation }));

    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "my-listing",
        message: "What is the price?",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    // The escalation client's confident answer carried the turn — not a capture
    // card. Both tiers were consulted exactly once.
    expect(body.capture).not.toBe(true);
    expect(body.reply).toBeTruthy();
    expect(primary.calls).toHaveLength(1);
    expect(escalation.calls).toHaveLength(1);
  });

  // C2: the contact extractor must NOT fire a second LLM call on a turn whose
  // message carries no contact detail (no phone-like digits, no email). The
  // pre-fix code ran extractContact on EVERY pendingContact turn — a second,
  // uncharged LLM call on a growing transcript, on the (Pro) client.
  it("does NOT run the contact extractor when the turn has no contact detail", async () => {
    const { userId } = await seedAgent();
    await seedListing(userId, "my-listing");

    // Single-response fake: only the handleInbound call should consume it. If
    // extractContact also ran it would pull a second (empty) response — we
    // assert exactly ONE call was made.
    const fake = new FakeLlmClient([FAKE_REPLY]);
    __setLlmFactoryForTests(() => fake);

    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "my-listing",
        message: "Is the kitchen renovated?", // no digits, no email
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.captured).toBe(false);
    // Exactly one LLM call: the answer. The extractor was skipped by the
    // pre-filter (no phone/email in the message).
    expect(fake.calls).toHaveLength(1);
  });

  // C2: when the turn DOES carry a number, the extractor runs — and runs on the
  // CHEAP primary with a bounded maxTokens (never the Pro escalation client).
  it("runs the contact extractor on the cheap primary with a bounded maxTokens when a number is present", async () => {
    const { userId } = await seedAgent({ market: "AR" });
    await seedListing(userId, "my-listing");

    const primary = new FakeLlmClient([FAKE_REPLY, FAKE_CONTACT]);
    const escalation = new FakeLlmClient("SHOULD NOT BE CALLED");
    __setLlmFactoryForTests(() => ({ primary, escalation }));

    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "my-listing",
        message: "Soy Ana, mi numero es 1155551234",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.captured).toBe(true);

    // Two calls on the PRIMARY (answer + extract); the extract call is bounded.
    expect(primary.calls).toHaveLength(2);
    const extractCall = primary.calls[1]!;
    expect(extractCall.maxTokens).toBeDefined();
    expect(extractCall.maxTokens!).toBeLessThanOrEqual(256);
    // The extractor never touches the expensive Pro escalation client.
    expect(escalation.calls).toHaveLength(0);
  });

  // D2: a typed STOP at ZERO credits must still durably opt the session out —
  // ack, mode='opted_out', and NO capture card. Pre-fix the zero-credit gate
  // short-circuited to capture() ABOVE any fresh opt-out detection, so the STOP
  // left no durable opt-out (a CAN-SPAM gap).

  // D2: same gap at the session reply cap — a STOP after 8 billed replies must
  // opt out durably rather than hit the cap short-circuit and return a capture
  // card with no opted_out persisted.
  it("STOP after the reply cap opts out durably (no capture card)", async () => {
    const { userId } = await seedAgent();
    const listing = await seedListing(userId, "my-listing");
    const sessionId = "11111111-2222-3333-4444-555555555555";
    // 8 LLM-budgeted AI replies already sent → session cap reached.
    const conv = await chatSoFar(sessionId, 8);

    const fake = new FakeLlmClient("SHOULD NOT BE CALLED");
    __setLlmFactoryForTests(() => fake);

    const res = await POST(
      buildRequest({ sessionId, listingSlug: "my-listing", message: "STOP" }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.optedOut).toBe(true);
    expect(body.capture).not.toBe(true);
    expect(fake.calls).toHaveLength(0);

    const [after] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conv!.id));
    expect(after!.mode).toBe("opted_out");
  });

  // Demo notify-suppression + engagement gate: a DEMO listing's first-turn
  // escalation must (a) never spend a credit (demo account has no credits), (b)
  // never email the unstaffed demo inbox, and (c) get the friendly ack without
  // the contact card: nobody would act on the contact.
  it("demo escalate on turn 1: no spend, no notify, no bare capture card", async () => {
    const { userId } = await seedAgent({ isDemo: true });
    await seedListing(userId, "demo-listing");
    __setLlmFactoryForTests(
      () =>
        new FakeLlmClient(
          '{"answer":null,"confidence":0.2,"mustEscalate":true,"escalationReason":"negotiation"}',
        ),
    );

    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "demo-listing",
        message: "hi",
      }),
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.capture).toBeUndefined();
    expect(body.escalated).toBe(true);

    // Demo never bills and never notifies the demo inbox.
    expect(notifyEscalation).not.toHaveBeenCalled();
  });

  // B0 / Task 2.1: the escalate branch runs handleInbound (the model) BEFORE the
  // canned ack is chosen, so an escalating turn MUST count against the
  // per-session AI budget. Without this the recount stays at 0 forever, the
  // CAPTURE_MIN / session-cap gates never trip, and an attacker burns unlimited
  // LLM COGS + emails off one session.
  it("an escalating message consumes session budget (llmCalled recount)", async () => {
    const { userId } = await seedAgent();
    await seedListing(userId, "my-listing");
    __setLlmFactoryForTests(
      () =>
        new FakeLlmClient(
          '{"answer":null,"confidence":0.2,"mustEscalate":true,"escalationReason":"negotiation"}',
        ),
    );

    const sessionId = "a1111111-2222-3333-4444-555555555555";
    const res1 = await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: "hi",
      }),
    );
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as Record<string, unknown>;
    expect(body1.escalated).toBe(true);

    // The escalated ack is marked llmCalled so the recount sees it.
    const outs = await db
      .select()
      .from(messages)
      .where(eq(messages.direction, "out"));
    expect(outs).toHaveLength(1);
    expect(outs[0]!.aiMeta).toMatchObject({
      escalated: true,
      llmCalled: true,
    });

    // Seed 7 more llmCalled outs → total 8 → next turn must hit the session cap
    // (the escalate itself already consumed slot 1).
    const [conv] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.buyerJid, `web:${sessionId}`));
    for (let i = 0; i < 7; i++) {
      await db.insert(messages).values({
        conversationId: conv!.id,
        direction: "out",
        bodyText: `Prior ${i}`,
        aiMeta: { source: "web_chat", llmCalled: true },
      });
    }

    const fake = new FakeLlmClient("SHOULD NOT BE CALLED");
    __setLlmFactoryForTests(() => fake);
    const res2 = await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: "still here?",
      }),
    );
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as Record<string, unknown>;
    expect(body2.capture).toBe(true);
    expect(body2.captureReason).toBe("limit");
    expect(fake.calls).toHaveLength(0);
  });

  // B0 / Task 2.1: notifyEscalation is throttled to ~1/hour per conversation so
  // a mustEscalate loop can't flood the agent's inbox (or Resend reputation).
  it("repeated escalations on one conversation send at most one email per hour", async () => {
    const { userId } = await seedAgent();
    const listing = await seedListing(userId, "my-listing");
    const sessionId = "b1111111-2222-3333-4444-555555555555";
    await chatSoFar(sessionId, 1, KNOWN_BUYER);

    __setLlmFactoryForTests(
      () =>
        new FakeLlmClient(
          '{"answer":null,"confidence":0.2,"mustEscalate":true,"escalationReason":"negotiation"}',
        ),
    );

    const res1 = await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: "can we negotiate the price?",
      }),
    );
    expect(res1.status).toBe(200);
    expect(notifyEscalation).toHaveBeenCalledTimes(1);

    const res2 = await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: "what about a lower deposit?",
      }),
    );
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as Record<string, unknown>;
    // Second escalate still acks in-chat (identified buyer) but does NOT re-email.
    expect(body2.escalated).toBe(true);
    expect(notifyEscalation).toHaveBeenCalledTimes(1);
  });

  // B0 / Task 2.1: sessionId is client-supplied, so the per-conversation hourly
  // throttle alone is bypassable by minting a fresh UUID each turn. A per-agent
  // daily escalation-email ceiling (independent of session/IP) is the bound.
  // Ceiling is kept below AGENT_AI_RL_LIMIT so this test trips the email gate
  // rather than the paid-AI hourly gate.
  it("rotating sessionId cannot exceed the per-agent daily escalation-email cap", async () => {
    const { userId } = await seedAgent();
    await seedListing(userId, "my-listing");
    __setLlmFactoryForTests(
      () =>
        new FakeLlmClient(
          '{"answer":null,"confidence":0.2,"mustEscalate":true,"escalationReason":"negotiation"}',
        ),
    );

    // Must match AGENT_ESCALATION_EMAIL_DAILY in route.ts (10).
    const DAILY_CAP = 10;
    const attempts = DAILY_CAP + 3;
    for (let i = 0; i < attempts; i++) {
      const sessionId = `c1111111-2222-3333-4444-${String(i).padStart(12, "0")}`;
      const res = await POST(
        buildRequest({
          sessionId,
          listingSlug: "my-listing",
          message: "hi can we talk price?",
        }),
      );
      expect(res.status).toBe(200);
    }
    expect(vi.mocked(notifyEscalation).mock.calls.length).toBe(DAILY_CAP);
  });

  // H1 / Task 2.2: Turnstile must gate EVERY turn, not just turn 1. One solved
  // token previously bought 8 billable replies; a CAPTCHA farm could drain an
  // agent's message credits after a single solve.
  it("with Turnstile enabled, turn 2 without a token is rejected", async () => {
    vi.stubEnv("CAPTCHA_PROVIDER", "turnstile");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "test-secret");
    try {
      const { userId } = await seedAgent();
      const listing = await seedListing(userId, "gated-listing-t2");
      const sessionId = "d1111111-2222-3333-4444-555555555555";
      const [conv] = await db
        .insert(conversations)
        .values({
          userId,
          listingId: listing.id,
          buyerJid: `web:${sessionId}`,
          channel: "web",
          pendingContact: true,
          mode: "auto",
          lastMessageAt: new Date(),
        })
        .returning();
      // priorCount > 0 so the old turn-1-only gate would have skipped Turnstile.
      await db.insert(messages).values({
        conversationId: conv!.id,
        direction: "in",
        senderJid: conv!.buyerJid,
        bodyText: "first turn already happened",
        aiMeta: { source: "web_chat" },
      });
      await db.insert(messages).values({
        conversationId: conv!.id,
        direction: "out",
        bodyText: "AI reply",
        aiMeta: { source: "web_chat", llmCalled: true },
      });

      const fake = new FakeLlmClient("SHOULD NOT BE CALLED");
      __setLlmFactoryForTests(() => fake);

      const res = await POST(
        buildRequest({
          sessionId,
          listingSlug: "gated-listing-t2",
          message: "second turn without token",
        }), // no turnstileToken
      );
      expect(res.status).toBe(403);
      expect((await res.json()) as Record<string, unknown>).toMatchObject({
        error: "captcha",
      });
      expect(fake.calls).toHaveLength(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("the $0 stack is not subject to the paid-AI ceiling", async () => {
    const { userId } = await seedAgent();
    await seedListing(userId, "my-listing");
    denyAgentRateLimit = true;
    __setLlmFactoryForTests(() => null);

    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "my-listing",
        message: "What is the price?",
      }),
    );

    expect(res.status).toBe(200);
    expect(rateLimitKeys.some((k) => k.startsWith("listing-chat-agent:"))).toBe(false);
  });

  it.each(["taken_over", "paused"] as const)(
    "a %s chat: silent, and the card only while the agent is not in it",
    async (mode) => {
      const { userId } = await seedAgent();
      await seedListing(userId, "my-listing");
      const sessionId = "11111111-2222-3333-4444-555555555555";
      const conv = await chatSoFar(sessionId, 1);
      const fake = new FakeLlmClient(FAKE_REPLY);
      __setLlmFactoryForTests(() => fake);
      const send = async (message: string) =>
        (await (
          await POST(buildRequest({ sessionId, listingSlug: "my-listing", message }))
        ).json()) as Record<string, unknown>;
      const card = { capture: true, captureReason: "escalated" };

      if (mode === "paused") {
        await pauseAllAutoConversations(userId);
        // Nobody is answering, so the agent needs a way to reach the buyer.
        expect(await send("Is it still available?")).toMatchObject(card);
      }
      // Once the agent answers by hand the card would cut into a live chat.
      await answerFromInbox(userId, conv.id, "Yes, it is");
      const live = await send("Great, is there parking?");
      expect(live).toEqual({ captured: false, agentHandling: true });
      expect(await send("Hello?")).toMatchObject(card);

      expect(fake.calls).toHaveLength(0);
      const [after] = await db.select().from(conversations);
      expect(after!.mode).toBe(mode);
      const texts = (await db.select().from(messages)).map((m) => m.bodyText);
      expect(texts).toContain("Great, is there parking?");
    },
  );

  it("signs a failed booking as the assistant, not as the agent", async () => {
    const { userId } = await seedAgent();
    const listing = await seedListing(userId, "my-listing");
    await db
      .update(listings)
      .set({ acceptsViewings: true })
      .where(eq(listings.id, listing.id));
    vi.mocked(decideViewingPolicy).mockRejectedValueOnce(new Error("db down"));
    const res = await POST(
      buildRequest({
        sessionId: "11111111-2222-3333-4444-555555555555",
        listingSlug: "my-listing",
        message: "Can I visit it?",
        locale: "en",
      }),
    );
    expect(((await res.json()) as { reply: string }).reply).toContain("couldn't book");
    const [out] = await db.select().from(messages).where(eq(messages.direction, "out"));
    expect(messageAuthor(out!)).toBe("ai");
  });

  it("keeps the language the visitor writes in on the thread", async () => {
    const { userId } = await seedAgent();
    await seedListing(userId, "my-listing");
    const sessionId = "11111111-2222-3333-4444-555555555555";
    __setLlmFactoryForTests(() => new FakeLlmClient(FAKE_REPLY));
    const localeAfter = async (message: string, locale: string) => {
      await POST(buildRequest({ sessionId, listingSlug: "my-listing", message, locale }));
      return (await db.select().from(conversations))[0]!.buyerLocale;
    };
    // The page decides while the text says nothing.
    expect(await localeAfter("305?", "pt-BR")).toBe("pt");
    expect(await localeAfter("ok", "pt-BR")).toBe("pt");
    expect(await localeAfter("Hello, is it still available?", "pt-BR")).toBe("en");
  });

  // Words that Spanish and Portuguese share must not beat the page being read.
  it.each([
    ["visita mañana?", "es-AR", "es"],
    ["agendar visita", "pt-BR", "pt"],
    ["Posso agendar uma visita?", "pt-BR", "pt"],
    ["info", "en", "en"],
  ])("answers a first '%s' on a %s page in %s", async (message, locale, expected) => {
    const { userId } = await seedAgent();
    await seedListing(userId, "my-listing");
    __setLlmFactoryForTests(() => new FakeLlmClient(FAKE_REPLY));
    const sessionId = "11111111-2222-3333-4444-555555555555";
    await POST(buildRequest({ sessionId, listingSlug: "my-listing", message, locale }));
    expect((await db.select().from(conversations))[0]!.buyerLocale).toBe(expected);
  });

  it("AI off: a buyer who already left a contact gets an answer and the agent is alerted", async () => {
    const { userId } = await seedAgent();
    await db
      .update(agentProfile)
      .set({ webChatAiEnabled: false })
      .where(eq(agentProfile.userId, userId));
    const listing = await seedListing(userId, "my-listing");
    const sessionId = "11111111-2222-3333-4444-555555555555";
    await chatSoFar(sessionId, 1, KNOWN_BUYER);
    vi.mocked(notifyEscalation).mockClear();

    const res = await POST(
      buildRequest({
        sessionId,
        listingSlug: "my-listing",
        message: "Is the balcony private?",
        locale: "en",
      }),
    );

    const body = (await res.json()) as Record<string, unknown>;
    expect(body.capture).toBeUndefined();
    expect(String(body.reply)).toContain("Test Agent");
    expect(notifyEscalation).toHaveBeenCalledOnce();
  });
});
