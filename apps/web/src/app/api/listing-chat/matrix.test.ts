import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  agentProfile,
  availabilityWindows,
  conversations,
  db,
  leads,
  listings,
  messages,
  users,
} from "@reeltor/db";
import { FakeLlmClient } from "@reeltor/conversation";
import { getMessages } from "@reeltor/i18n";
import { MSG } from "@reeltor/scheduling";
import type { NextRequest } from "next/server";

vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));
vi.mock("@reeltor/storage-notify/notify", () => ({
  notifyLeadArrived: vi.fn(),
  notifyFirstLead: vi.fn(),
  notifyEscalation: vi.fn(),
  viewingLink: (base: string) => `${base}/en/app/agenda`,
}));
// The agent who answers from the inbox.
const agentSession = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/ensure-user", () => ({
  UnauthenticatedError: class extends Error {},
  ensureUser: async () => ({ id: agentSession.id }),
}));
vi.mock("@/lib/org-context", () => ({
  ViewerReadOnlyError: class extends Error {},
  assertNotViewer: async () => {},
}));
const counts = new Map<string, number>();
vi.mock("@/lib/rate-limit", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/rate-limit")>()),
  checkRateLimit: async (key: string, limit: number, retryAfter: number) => {
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return { allowed: count <= limit, count, retryAfter };
  },
}));

import { promisesContact } from "@/lib/contact-promise";
import { POST as replyFromInbox } from "../inbox/reply/route";
import { POST, __setLlmFactoryForTests } from "./route";
import { notifyEscalation, notifyLeadArrived } from "@reeltor/storage-notify/notify";

const MESSAGES = {
  question: "Is it still available?",
  visit: "Can I visit it?",
  number: "305 555 1234",
  corrected: "Sorry, my number is 305 555 9999",
  stranger: "My wife's number is 305 555 7777",
  name: "I'm Ana Smith",
  link: "Is it this one? https://www.zillow.com/homedetails/2134567890_zpid/",
  stop: "STOP",
  empty: "Which floor is it on?",
};
type Kind = keyof typeof MESSAGES;
const STATES = [
  "plain",
  "slots",
  "noSlots",
  "limit",
  "aiOff",
  "noModel",
  "modelFails",
  "agentAnswered",
  "agentAway",
  "optedOut",
  "demo",
] as const;
type State = (typeof STATES)[number];

const SESSION = "11111111-2222-3333-4444-555555555555";
let ip = 0;
async function send(message: string) {
  ip += 1;
  const res = await POST(
    new Request("http://localhost/api/listing-chat", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": `203.0.113.${ip % 250}` },
      body: JSON.stringify({ sessionId: SESSION, listingSlug: "home", message, locale: "en" }),
    }) as unknown as NextRequest,
  );
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}
const model = (answer: string) => () =>
  new FakeLlmClient(
    JSON.stringify({ answer, confidence: 0.95, mustEscalate: false, escalationReason: null }),
  );

const outgoing = async () =>
  (
    await db
      .select({ text: messages.bodyText })
      .from(messages)
      .where(eq(messages.direction, "out"))
      .orderBy(messages.createdAt)
  ).map((row) => row.text);

async function run(state: State, known: boolean, kind: Kind) {
  await db.delete(users);
  counts.clear();
  const [user] = await db
    .insert(users)
    .values({ email: "agent@test.local", isDemo: state === "demo" })
    .returning();
  const userId = user!.id;
  await db
    .insert(agentProfile)
    .values({ userId, slug: "marcos", displayName: "Marcos", market: "AR", languages: ["en"] });
  await db.insert(listings).values({
    userId,
    slug: "home",
    publicSlug: "home",
    status: "active",
    isPublished: true,
    market: "US",
    addressFull: "77 Secret St",
    notes: "SECRET owner in a hurry",
    acceptsViewings: state === "slots" || state === "noSlots",
  });
  if (state === "slots") {
    await db.insert(availabilityWindows).values(
      [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
        userId,
        weekday,
        startMinute: 540,
        endMinute: 1080,
      })),
    );
  }
  __setLlmFactoryForTests(model("It is."));
  const first = await send(known ? "Hello, 305 555 1234" : "Hello");
  const [conv] = await db.select().from(conversations);
  if (state === "agentAnswered" || state === "agentAway") {
    agentSession.id = userId;
    const res = await replyFromInbox(
      new Request("http://localhost/api/inbox/reply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversationId: conv!.id, text: "Marcos here" }),
      }),
    );
    expect(res.status).toBe(200);
    // Nobody has answered this one yet.
    if (state === "agentAway") await send("Great");
  }
  if (state === "optedOut") await send("STOP");
  if (state === "aiOff") await db.update(agentProfile).set({ webChatAiEnabled: false });
  // The model answers 8 messages of a chat; the first is above.
  for (let i = 1; state === "limit" && i < 8; i++) await send("And now?");
  if (kind === "empty") __setLlmFactoryForTests(model(""));
  if (state === "noModel") __setLlmFactoryForTests(() => null as never);
  if (state === "modelFails") {
    __setLlmFactoryForTests(
      () => ({ complete: () => Promise.reject(new Error("down")) }) as never,
    );
  }
  vi.mocked(notifyLeadArrived).mockClear();
  vi.mocked(notifyEscalation).mockClear();
  const sentBefore = await outgoing();
  const body = await send(MESSAGES[kind]);
  const [thread] = await db.select().from(conversations);
  const rows = await db.select().from(leads);
  const outs = (await outgoing()).slice(sentBefore.length);
  return { body, first, thread: thread!, leads: rows, outs };
}

const { ai } = getMessages("en");
const PASSED_ON = ai.webEscalatedAck.replace("{agent}", "Marcos");
/** What a reply may be. A dot is no reply. */
const REPLIES: Record<string, (reply: unknown) => void> = {
  ".": (reply) => expect(reply).toBeUndefined(),
  answer: (reply) => expect(reply).toBe("It is."),
  passed: (reply) => expect(reply).toBe(PASSED_ON),
  // Without the assistant, no "anything else I can help with?".
  aiOut: (reply) => expect(reply).toBe(ai.webEscalatedAckAiOff.replace("{agent}", "Marcos")),
  noTimes: (reply) => expect(reply).toBe(MSG.en.noSlots),
  times: (reply) => expect(reply).toMatch(/^Here are some times you can visit:\n1\. .+\n/),
  facts: (reply) => expect(reply).toMatch(/^Here are the details for Property:/),
  bye: (reply) => expect(reply).toBe(ai.optOutAck),
};

/**
 * One cell per message kind, in the order of MESSAGES: the reply, then
 * "+card" for the contact card (or "+limit" for the one that ends the chat),
 * "+lead" for the new lead email, "+mail" for the question or change email.
 */
const TABLE: Array<[State, "anonymous" | "known", string]> = [
  ["plain", "anonymous", "answer answer answer+lead answer+lead answer+card answer answer bye passed+card+mail"],
  ["plain", "known", "answer answer answer answer+mail answer answer answer bye passed+mail"],
  ["slots", "anonymous", "answer times answer+lead answer+lead answer+card answer answer bye passed+card+mail"],
  ["slots", "known", "answer times answer answer+mail answer answer answer bye passed+mail"],
  ["noSlots", "anonymous", "answer noTimes+card+mail answer+lead answer+lead answer+card answer answer bye passed+card+mail"],
  ["noSlots", "known", "answer noTimes+mail answer answer+mail answer answer answer bye passed+mail"],
  ["limit", "anonymous", ".+limit .+limit aiOut+lead aiOut+lead .+limit .+limit .+limit bye .+limit"],
  ["limit", "known", "aiOut+mail aiOut+mail aiOut+mail aiOut+mail aiOut+mail aiOut+mail aiOut+mail bye aiOut+mail"],
  ["aiOff", "anonymous", ".+limit .+limit aiOut+lead aiOut+lead .+limit .+limit .+limit bye .+limit"],
  ["aiOff", "known", "aiOut+mail aiOut+mail aiOut+mail aiOut+mail aiOut+mail aiOut+mail aiOut+mail bye aiOut+mail"],
  ["noModel", "anonymous", "facts+card facts+card aiOut+lead aiOut+lead facts+card facts+card facts+card bye facts+card"],
  ["noModel", "known", "aiOut+mail aiOut+mail aiOut+mail aiOut+mail aiOut+mail aiOut+mail aiOut+mail bye aiOut+mail"],
  ["modelFails", "anonymous", ".+card .+card aiOut+lead aiOut+lead .+card .+card .+card bye .+card"],
  ["modelFails", "known", "aiOut+mail aiOut+mail aiOut+mail aiOut+mail aiOut+mail aiOut+mail aiOut+mail bye aiOut+mail"],
  ["agentAnswered", "anonymous", ". . .+lead .+lead . . . bye ."],
  ["agentAnswered", "known", ". . . .+mail . . . bye ."],
  ["agentAway", "anonymous", ".+card .+card .+lead .+lead .+card .+card .+card bye .+card"],
  ["agentAway", "known", ". . . .+mail . . . bye ."],
  ["optedOut", "anonymous", ". . . . . . . . ."],
  ["optedOut", "known", ". . . . . . . . ."],
  // Nobody staffs the demo inbox: no card and no email.
  ["demo", "anonymous", "answer answer answer answer answer answer answer bye passed"],
  ["demo", "known", "answer answer answer answer answer answer answer bye passed"],
];

const CELLS = TABLE.flatMap(([state, contact, row]) =>
  row.split(" ").map((cell, i) => {
    const kind = (Object.keys(MESSAGES) as Kind[])[i]!;
    return { state, contact, kind, cell };
  }),
);

describe("every chat state and message kind", () => {
  it("covers them all", () => {
    expect(CELLS).toHaveLength(STATES.length * 2 * Object.keys(MESSAGES).length);
  });

  it.each(CELLS)("$state, $contact, $kind: $cell", async ({ state, contact, kind, cell }) => {
    const known = contact === "known";
    const { body, first, thread, leads: rows, outs } = await run(state, known, kind);
    const [reply, ...marks] = cell.split("+");
    const has = (mark: string) => marks.includes(mark);
    const leadMails = vi.mocked(notifyLeadArrived).mock.calls;
    const otherMails = vi.mocked(notifyEscalation).mock.calls;

    // The reply, and the same one kept in the thread.
    REPLIES[reply!]!(body.reply);
    expect(outs).toEqual(body.reply === undefined ? [] : [body.reply]);

    // The contact card, only while there is no contact.
    expect(body.capture).toBe(has("card") || has("limit") ? true : undefined);
    expect(body.captureReason).toBe(has("limit") ? "limit" : has("card") ? "escalated" : undefined);

    // One email at most, about this message.
    expect(leadMails).toHaveLength(has("lead") ? 1 : 0);
    expect(otherMails).toHaveLength(has("mail") ? 1 : 0);
    for (const [mail] of leadMails) expect(mail.bodyPreview).toBe(MESSAGES[kind]);

    // The lead: only the buyer's own number and name.
    const optedOut = state === "optedOut";
    const own =
      !optedOut && kind === "corrected"
        ? "+13055559999"
        : known || (!optedOut && kind === "number")
          ? "+13055551234"
          : null;
    expect(rows.map((lead) => lead.preferences.phone)).toEqual(own ? [own] : []);
    expect(body.captured ?? false).toBe(!known && own !== null);
    expect(thread.pendingContact).toBe(own === null);
    expect(thread.buyerName).toBe(
      own === null ? null : kind === "name" && !optedOut ? "Ana Smith" : "Buyer",
    );
    const withAgent = state === "agentAnswered" || state === "agentAway";
    expect(thread.mode).toBe(
      kind === "stop" || optedOut ? "opted_out" : withAgent ? "taken_over" : "auto",
    );

    // Never a dead end: an answer, a card, a person in the chat, or an opt-out.
    if (state !== "agentAnswered" && !(withAgent && own !== null) && !optedOut) {
      expect(body.reply !== undefined || body.capture === true).toBe(true);
    }
    if (state !== "demo" && own === null && promisesContact(String(body.reply ?? ""))) {
      expect(body.capture).toBe(true);
    }

    // Nothing private and no raw placeholder, in the first reply either.
    for (const response of [first, body]) {
      expect(JSON.stringify(response)).not.toMatch(/secret|agent@test\.local/i);
      expect(String(response.reply ?? "")).not.toMatch(/[{}]/);
    }
    expect(first.reply).toContain("Marcos's AI assistant");
  });
});
