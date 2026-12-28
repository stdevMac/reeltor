/**
 * POST /api/listings/[id]/first-touch
 *
 * Thin REST wrapper around `firstTouchAction` so the matching panel's
 * client component (`'use client'`) can call it via fetch (server actions
 * inside a confirmation modal are clunkier than a single POST).
 *
 * Body:
 *   { leadId: string, text: string }
 *
 * Returns:
 *   200 { ok: true, conversationId }                    — published outbound
 *   400 { ok: false, error: 'empty_text' }
 *   402 { ok: false, error: 'insufficient_credits' }
 *   402 { ok: false, error: 'cap_reached', kind: 'message', cap }
 *   403 { ok: false, error: 'unauthorized_lead'|'unauthorized_listing' }
 *   409 { ok: false, error: 'not_paired' }
 *
 * PRODUCT.md gate: outbound only to existing lead-bank buyers. The action
 * itself enforces leads.userId === ensureUser().id. This route adds NO
 * additional authority — it just shells through.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/api";
import { assertNotViewer, ViewerReadOnlyError } from "@/lib/org-context";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  firstTouchAction,
  revalidateAfterFirstTouch,
} from "@/app/[locale]/app/listings/[id]/_actions";

export const runtime = "nodejs";

/**
 * Rate limit: 10 req/min per user. First-touch is a paid outbound WhatsApp
 * path (message credits + Kapso). Without a ceiling a scripted client could
 * spam the lead bank during a Redis outage or until credits deplete.
 */
const RL_LIMIT = 10;
const RL_WINDOW_S = 60;

interface RouteContext {
  params: Promise<{ id: string }>;
}

const PostBody = z.object({
  leadId: z.string().guid(),
  text: z.string().min(1).max(2000),
  /** Locale used by the page that initiated the request, for revalidation. */
  locale: z.string().min(2).max(8).optional(),
});

export const POST = withAuth(async (user, req, ctx: RouteContext) => {
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: "viewer_read_only" }, { status: 403 });
    }
    throw err;
  }

  const rl = await checkRateLimit(
    `first-touch:${user.id}`,
    RL_LIMIT,
    RL_WINDOW_S,
  );
  if (!rl.allowed) {
    return NextResponse.json(
      { ok: false, error: "rate_limited", retryAfter: rl.retryAfter },
      { status: 429, headers: { "Retry-After": String(rl.retryAfter) } },
    );
  }

  const { id: listingId } = await ctx.params;
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json" },
      { status: 400 },
    );
  }
  const parsed = PostBody.safeParse(json);
  if (!parsed.success) {
    // Stable code only — do not echo Zod flatten trees to the client.
    return NextResponse.json(
      { ok: false, error: "invalid_body" },
      { status: 400 },
    );
  }

  const result = await firstTouchAction({
    listingId,
    leadId: parsed.data.leadId,
    text: parsed.data.text,
  });
  if (!result.ok) {
    return NextResponse.json(result, { status: statusFor(result.error) });
  }
  if (parsed.data.locale) {
    await revalidateAfterFirstTouch(parsed.data.locale, listingId);
  }
  return NextResponse.json(result, { status: 200 });
});

function statusFor(
  err:
    | "unauthorized_lead"
    | "unauthorized_listing"
    | "not_paired"
    | "insufficient_credits"
    | "cap_reached"
    | "subscription_required"
    | "team_access_revoked"
    | "team_subscription_required"
    | "plan_required"
    | "contact_assigned_to_another_agent"
    | "viewer_read_only"
    | "unauthorized"
    | "empty_text"
    | "opted_out"
    | "already_contacted"
    | "unsupported_peer",
): number {
  switch (err) {
    // The action re-resolves the actor, so a session invalidated between this
    // route's own auth and the action's is a 401, not a 403.
    case "unauthorized":
      return 401;
    case "unauthorized_lead":
    case "unauthorized_listing":
    // A read-only team member is forbidden from triggering the outbound (403),
    // same class as an ownership failure.
    case "viewer_read_only":
    case "team_access_revoked":
      return 403;
    case "not_paired":
    case "contact_assigned_to_another_agent":
    case "opted_out":
    case "already_contacted":
    case "unsupported_peer":
      return 409;
    case "insufficient_credits":
    case "cap_reached":
    case "subscription_required":
    case "plan_required":
    case "team_subscription_required":
      return 402;
    case "empty_text":
      return 400;
  }
}
