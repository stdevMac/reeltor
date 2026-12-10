import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  agentProfile,
  conversations,
  db,
  listingPhotos,
  listings,
  matchScores,
  messages,
  users,
} from "@reeltor/db";
import { FakeLlmClient } from "@reeltor/conversation";
import type { NextRequest } from "next/server";

// This file exists because the main route suite is structurally blind to the
// bug it guards: verifyTurnstile returns true whenever TURNSTILE_SECRET_KEY is
// unset, which is exactly the shape of CI and local dev. So every existing test
// passes a captcha it never actually solved, and turn-2 enforcement — the thing
// that broke production — is untested there by construction.
//
// Here we mock the verifier to behave like a configured production deployment:
// exactly one token is good, and (like the real Turnstile) it is single-use.
// That makes "the buyer's second message" a real assertion.
const usedTokens = new Set<string>();
vi.mock("@/lib/captcha", () => ({
  verifyCaptcha: async (token: string) => {
    if (token !== "good-token") return false;
    if (usedTokens.has(token)) return false; // real tokens do not replay
    usedTokens.add(token);
    return true;
  },
}));

vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));

vi.mock("@reeltor/storage-notify/notify", () => ({
  notifyLeadArrived: vi.fn(),
  notifyFirstLead: vi.fn(),
  notifyEscalation: vi.fn(),
}));

vi.mock("@reeltor/storage-notify/r2", () => ({
  publicDownload: vi.fn(async (key: string) => `https://cdn.test/${key}`),
}));

vi.mock("@/lib/rate-limit", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/rate-limit")>();
  return {
    ...actual,
    checkRateLimit: async (_key: string, limit: number, windowS: number) => ({
      allowed: true,
      count: 1,
      retryAfter: windowS,
      limit,
    }),
  };
});

import { POST, __setLlmFactoryForTests } from "./route";
import { CHAT_CREDENTIAL_COOKIE } from "@/lib/listing-chat-credential";

const FAKE_REPLY =
  '{"answer":"Hello! How can I help?","confidence":0.95,"mustEscalate":false,"escalationReason":null}';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedAgent(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local`, isDemo: false })
    .returning();
  if (!u) throw new Error("seed failed");
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: "Test Agent",
    languages: ["en"],
  });
  return u.id;
}

async function seedListing(userId: string, slug: string) {
  const [l] = await db
    .insert(listings)
    .values({
      userId,
      slug,
      status: "active",
      isPublished: true,
      addressFull: "123 Main St",
      publicSlug: slug,
    })
    .returning();
  if (!l) throw new Error("listing seed failed");
  return l;
}

let nextTestIp = 0;
function buildRequest(
  body: Record<string, unknown>,
  cookie?: string,
): NextRequest {
  nextTestIp += 1;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-forwarded-for": `198.51.100.${(nextTestIp % 253) + 1}`,
  };
  if (cookie) headers.cookie = cookie;
  return new Request("http://localhost/api/listing-chat", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  }) as unknown as NextRequest;
}

const SESSION = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";

describe("listing-chat Turnstile with the secret configured", () => {
  beforeEach(async () => {
    await db.delete(matchScores);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.delete(users);
    usedTokens.clear();
    __setLlmFactoryForTests(() => new FakeLlmClient(FAKE_REPLY));
  });

  it("rejects a first message with no token", async () => {
    const userId = await seedAgent();
    const slug = `ts-${rnd()}`;
    await seedListing(userId, slug);
    const res = await POST(
      buildRequest({ sessionId: SESSION, listingSlug: slug, message: "hi" }),
    );
    expect(res.status).toBe(403);
    expect(await db.select().from(messages)).toHaveLength(0);
  });

  it("accepts the first message with a good token and issues a session credential", async () => {
    const userId = await seedAgent();
    const slug = `ts-${rnd()}`;
    await seedListing(userId, slug);

    const res = await POST(
      buildRequest({
        sessionId: SESSION,
        listingSlug: slug,
        message: "What is the price?",
        turnstileToken: "good-token",
      }),
    );

    expect(res.status).toBe(200);
    const credential = res.cookies.get(CHAT_CREDENTIAL_COOKIE);
    expect(credential?.value).toBeTruthy();
    expect(credential?.httpOnly).toBe(true);
  });

  it("accepts the SECOND message with the credential and no new token", async () => {
    // The launch blocker: Turnstile tokens are single-use, so the widget cannot
    // produce a fresh one per message. Without the credential every buyer's
    // second message 403s in production.
    const userId = await seedAgent();
    const slug = `ts-${rnd()}`;
    await seedListing(userId, slug);

    const first = await POST(
      buildRequest({
        sessionId: SESSION,
        listingSlug: slug,
        message: "What is the price?",
        turnstileToken: "good-token",
      }),
    );
    expect(first.status).toBe(200);
    const credential = first.cookies.get(CHAT_CREDENTIAL_COOKIE)!.value;

    const second = await POST(
      buildRequest(
        { sessionId: SESSION, listingSlug: slug, message: "Any parking?" },
        `${CHAT_CREDENTIAL_COOKIE}=${credential}`,
      ),
    );
    expect(second.status).toBe(200);

    const msgs = await db.select().from(messages);
    expect(msgs).toHaveLength(4); // two turns, in+out each
  });

  it("rejects the second message when the credential is absent", async () => {
    const userId = await seedAgent();
    const slug = `ts-${rnd()}`;
    await seedListing(userId, slug);

    const first = await POST(
      buildRequest({
        sessionId: SESSION,
        listingSlug: slug,
        message: "What is the price?",
        turnstileToken: "good-token",
      }),
    );
    expect(first.status).toBe(200);

    const second = await POST(
      buildRequest({ sessionId: SESSION, listingSlug: slug, message: "Any parking?" }),
    );
    expect(second.status).toBe(403);
  });

  it("rejects a credential replayed under a rotated sessionId", async () => {
    // Rotating sessionId is how an attacker resets the per-session AI reply
    // budget. The credential is bound to the session precisely so that move
    // costs a fresh CAPTCHA solve.
    const userId = await seedAgent();
    const slug = `ts-${rnd()}`;
    await seedListing(userId, slug);

    const first = await POST(
      buildRequest({
        sessionId: SESSION,
        listingSlug: slug,
        message: "What is the price?",
        turnstileToken: "good-token",
      }),
    );
    const credential = first.cookies.get(CHAT_CREDENTIAL_COOKIE)!.value;

    const rotated = await POST(
      buildRequest(
        {
          sessionId: "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb",
          listingSlug: slug,
          message: "Any parking?",
        },
        `${CHAT_CREDENTIAL_COOKIE}=${credential}`,
      ),
    );
    expect(rotated.status).toBe(403);
  });

  it("rejects a credential minted for a different listing", async () => {
    const userId = await seedAgent();
    const slugA = `ts-${rnd()}`;
    const slugB = `ts-${rnd()}`;
    await seedListing(userId, slugA);
    await seedListing(userId, slugB);

    const first = await POST(
      buildRequest({
        sessionId: SESSION,
        listingSlug: slugA,
        message: "What is the price?",
        turnstileToken: "good-token",
      }),
    );
    const credential = first.cookies.get(CHAT_CREDENTIAL_COOKIE)!.value;

    const crossed = await POST(
      buildRequest(
        { sessionId: SESSION, listingSlug: slugB, message: "Any parking?" },
        `${CHAT_CREDENTIAL_COOKIE}=${credential}`,
      ),
    );
    expect(crossed.status).toBe(403);
  });
});
