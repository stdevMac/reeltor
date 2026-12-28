"use server";

/**
 * Server actions scoped to a single listing detail page.
 *
 * Currently houses the first-touch outbound action that publishes an
 * OutboundCommand on `wa:outbound:<userId>` for the wa-runner to pick up.
 *
 * PRODUCT.md hard rule: outbound only to existing lead-bank buyers, never
 * cold. This file's `firstTouchAction` is the ONLY codepath where the web
 * tier can trigger a buyer-bound WhatsApp message — and it validates
 * `leads.userId === ensureUser().id` BEFORE publishing. Do not weaken
 * that gate.
 */

import { revalidatePath } from "next/cache";
import { notifyIndexNowPaths } from "@/lib/indexnow";
import { redirect } from "next/navigation";
import { and, eq, inArray, sql } from "drizzle-orm";
import { locales } from "@reeltor/i18n";
import {
  AssignedRecordCollisionError,
  agentProfile,
  actorRecordPredicate,
  buyerOptedOut,
  conversations,
  db,
  insertOutbox,
  jobOutbox,
  leads,
  listings,
  lockBuyers,
  lockWorkspaceTransition,
  workspaceOrgId,
  messages,
  resolveWorkspaceScope,
  videos,
  loadWhatsappPairing,
  type Conversation,
  type JobOutboxTransaction,
} from "@reeltor/db";
import { messageDeliveredSql } from "@reeltor/db/message-kind";
import {
  cancelViewingsForListing,
} from "@reeltor/scheduling";
import { ensureUserOrRedirect } from "@/lib/action-auth";
import { resolveActorOrFail } from "@/lib/action-auth";
import { assertNotViewer, ViewerReadOnlyError } from "@/lib/org-context";
import {
  collectListingMediaKeys,
  enqueueMediaKeyCleanup,
} from "@/lib/media-cleanup";
import { notifyViewingsCancelled } from "@/lib/cancel-listing-viewings";
import { marketingPageHref } from "@/lib/marketing/share";
import { isWhatsappPeerJid } from "@reeltor/messaging";
import { parseRentalRequirements } from "@reeltor/conversation";
import type { RentalRequirements } from "@reeltor/db";
import { refreshListingMatches } from "@/lib/lead-match-refresh";
import { renewPublicSlug } from "@reeltor/listings";
import { publishListing } from "@/lib/listing-publish";
import {
  runBeforeDeleteListingIntentForTests,
  runBeforeFirstTouchIntentForTests,
} from "./_action-test-hooks";

async function requireListingMutationAccess(
  locale: string,
  _userId: string,
): Promise<void> {
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      redirect(`/${locale}/app/listings?error=viewer_read_only`);
    }
    throw err;
  }
}

export interface FirstTouchInput {
  /** The agent's listing — must be owned by ensureUser(). */
  listingId: string;
  /** The lead.id (NOT buyerJid) — must be owned by ensureUser() per leads.userId. */
  leadId: string;
  /** Final, agent-edited message text to send. */
  text: string;
}

export type FirstTouchResult =
  | { ok: true; conversationId: string }
  | { ok: false; error: "plan_required"; requiredPlan: "pro" }
  | { ok: false; error: "cap_reached"; kind: "message"; cap: number }
  | {
      ok: false;
      error:
        | "contact_assigned_to_another_agent"
        | "unauthorized_lead"
        | "unauthorized_listing"
        | "not_paired"
        | "insufficient_credits"
        | "subscription_required"
        | "team_access_revoked"
        | "team_subscription_required"
        | "viewer_read_only"
        // Stale session: a still-valid JWT whose user row is gone. Used to
        // escape this action as a raw throw from ensureUser().
        | "unauthorized"
        | "empty_text"
        // Buyer previously replied STOP; never re-contact via first-touch.
        | "opted_out"
        // This buyer already got a first message about this listing.
        | "already_contacted"
        // The buyer only ever wrote through web chat or Telegram.
        | "unsupported_peer";
    };

/**
 * Handle the "Send first message" CTA on the matching panel.
 *
 * Flow:
 *   1. Resolve agent via ensureUser().
 *   2. Verify the listing belongs to this agent.
 *   3. Verify the lead belongs to this agent (this is the gate that
 *      enforces PRODUCT.md: only the agent's own lead-bank buyers).
 *   4. Verify the agent's WhatsApp session is paired (workJid set,
 *      no lastDisconnectReason).
 *   5. Open or update a conversations row for (userId, buyerJid),
 *      attaching listingId for context.
 *   6. Publish OutboundCommand on wa:outbound:<userId>. The runner
 *      applies jitter, sends via Kapso, and records the outbound on
 *      the conversation so /app/inbox shows it.
 *
 * Returns 403 conceptually (mapped to `unauthorized_lead` /
 * `unauthorized_listing`) when either ownership check fails, 409 when
 * not paired, 200 with the conversation id on success.
 */
export async function firstTouchAction(
  input: FirstTouchInput,
): Promise<FirstTouchResult> {
  const text = input.text.trim();
  if (text.length === 0) return { ok: false, error: "empty_text" };

  const actor = await resolveActorOrFail();
  if (!actor.ok) return { ok: false, error: actor.error };
  const user = actor.user;

  // Read-only team members (role 'viewer') must never trigger a buyer-bound
  // outbound message. No-op for solo agents and manager/agent members. Runs
  // before any DB work and before publishOutbound.
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return { ok: false, error: "viewer_read_only" };
    }
    throw err;
  }
  const scope = await resolveWorkspaceScope(user.id);

  // 1. Listing must belong to this agent.
  const [listing] = await db
    .select({ id: listings.id, orgId: listings.orgId })
    .from(listings)
    .where(
      and(
        eq(listings.id, input.listingId),
        actorRecordPredicate(scope, listings),
      ),
    )
    .limit(1);
  if (!listing) return { ok: false, error: "unauthorized_listing" };

  // 2. Lead must belong to this agent (HARD GATE — never cold contact).
  const [lead] = await db
    .select({
      id: leads.id,
      userId: leads.userId,
      buyerJid: leads.buyerJid,
      conversationId: leads.conversationId,
      orgId: leads.orgId,
    })
    .from(leads)
    .where(and(eq(leads.id, input.leadId), actorRecordPredicate(scope, leads)))
    .limit(1);
  if (!lead) return { ok: false, error: "unauthorized_lead" };
  if (lead.orgId !== listing.orgId) {
    return { ok: false, error: "unauthorized_lead" };
  }

  // Never first-touch a buyer who already opted out (STOP), on any number or
  // thread of theirs. The worker asks again right before it sends.
  if (await buyerOptedOut(db, lead)) return { ok: false, error: "opted_out" };

  // 3. The agent's WhatsApp must work. The button on the matching panel is
  //    disabled otherwise — this is a belt-and-suspenders check.
  if (!(await loadWhatsappPairing(user.id)).usable) {
    return { ok: false, error: "not_paired" };
  }

  // 4. Open or update the conversations row.
  let conversationId: string;
  try {
    conversationId = await ensureConversationAndFirstTouchIntent({
      userId: user.id,
      leadId: input.leadId,
      listingId: input.listingId,
      text,
    });
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return { ok: false, error: "viewer_read_only" };
    }
    if (err instanceof UnsupportedPeerError) {
      return { ok: false, error: "unsupported_peer" };
    }
    if (err instanceof AlreadyContactedError) {
      return { ok: false, error: "already_contacted" };
    }
    if (err instanceof FirstTouchAuthorityError) {
      return {
        ok: false,
        error:
          err.kind === "listing"
            ? "unauthorized_listing"
            : "unauthorized_lead",
      };
    }
    if (err instanceof AssignedRecordCollisionError) {
      return { ok: false, error: "contact_assigned_to_another_agent" };
    }
    throw err;
  }

  return { ok: true, conversationId };
}

class AlreadyContactedError extends Error {}

class UnsupportedPeerError extends Error {}

class FirstTouchAuthorityError extends Error {
  constructor(readonly kind: "listing" | "lead") {
    super(`unauthorized ${kind}`);
    this.name = "FirstTouchAuthorityError";
  }
}

/**
 * Queue the one first message a buyer gets per listing. Asking again is refused
 * unless the earlier attempt is known to have failed.
 */
async function queueFirstTouch(
  tx: JobOutboxTransaction,
  args: {
    userId: string;
    orgId: string | null;
    buyerJid: string;
    text: string;
    conversationId: string;
    listingId: string;
  },
): Promise<void> {
  const { userId, orgId, buyerJid, text, conversationId, listingId } = args;
  const enqueue = (dedupeKey: string) =>
    insertOutbox(tx, {
      topic: "wa-outbound",
      dedupeKey,
      payload: {
        userId,
        orgId,
        command: { kind: "first_touch", buyerJid, text, conversationId, listingId },
      },
    });

  // Up to v1.4 the keys had no listing, so read it from what was queued.
  const [sentByOldRelease] = await tx
    .select({ id: jobOutbox.id })
    .from(jobOutbox)
    .where(
      and(
        eq(jobOutbox.dedupeKey, `wa-first-touch_${conversationId}`),
        sql`${jobOutbox.payload}->'command'->>'listingId' = ${listingId}`,
      ),
    )
    .limit(1);
  const key = `wa-first-touch_${conversationId}_${listingId}`;
  if (!sentByOldRelease && (await enqueue(key))) return;

  // Release the failed message's marker, so the worker accepts one more try. A
  // second click finds no marker left and is refused.
  const markers = [`wa-first-touch:${conversationId}:${listingId}`];
  if (sentByOldRelease) markers.push(`wa-first-touch:${conversationId}`);
  const [failed] = await tx
    .update(messages)
    .set({
      waMessageId: null,
      // Without its key this is all that tells what the row was.
      aiMeta: sql`${messages.aiMeta} || '{"firstTouch":true}'::jsonb`,
    })
    .where(
      and(
        eq(messages.conversationId, conversationId),
        inArray(messages.waMessageId, markers),
        sql`NOT ${messageDeliveredSql()}`,
      ),
    )
    .returning({ id: messages.id });
  if (failed && (await enqueue(`${key}_${failed.id}`))) return;
  throw new AlreadyContactedError();
}

async function ensureConversationAndFirstTouchIntent(args: {
  userId: string;
  leadId: string;
  listingId: string;
  text: string;
}): Promise<string> {
  await runBeforeFirstTouchIntentForTests();
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, args.userId);
    const scope = await resolveWorkspaceScope(args.userId, tx);
    if (scope.kind === "organization" && scope.role === "viewer") {
      throw new ViewerReadOnlyError();
    }
    const [listing] = await tx
      .select({ orgId: listings.orgId })
      .from(listings)
      .where(
        and(
          eq(listings.id, args.listingId),
          actorRecordPredicate(scope, listings),
        ),
      )
      .limit(1);
    if (!listing) throw new FirstTouchAuthorityError("listing");
    const orgId = listing.orgId;
    await lockBuyers(tx, { orgId, userId: args.userId });
    const [lead] = await tx
      .select({
        buyerJid: leads.buyerJid,
        orgId: leads.orgId,
        name: sql<string | null>`NULLIF(TRIM(${leads.preferences}->>'name'), '')`,
      })
      .from(leads)
      .where(
        and(eq(leads.id, args.leadId), actorRecordPredicate(scope, leads)),
      )
      .limit(1);
    if (!lead || lead.orgId !== orgId) {
      throw new FirstTouchAuthorityError("lead");
    }
    const buyerJid = lead.buyerJid;
    // Web-chat and Telegram buyers have no WhatsApp address to write to.
    if (!isWhatsappPeerJid(buyerJid)) throw new UnsupportedPeerError();
    const assignedIdentity =
      orgId === null
        ? and(
            eq(conversations.userId, args.userId),
            sql`${conversations.orgId} IS NULL`,
          )
        : and(
            eq(conversations.userId, args.userId),
            eq(conversations.orgId, orgId),
          );
    const [existing] = await tx
      .select({
        id: conversations.id,
        listingId: conversations.listingId,
        buyerName: conversations.buyerName,
      })
      .from(conversations)
      .where(and(assignedIdentity, eq(conversations.buyerJid, buyerJid)))
      .limit(1);

    const now = new Date();
    if (existing) {
      // If the conversation already exists without a listingId, attach
      // this listing so the inbox shows the right context. Another listing
      // stays until the message is delivered: only then is the chat about this
      // one (succeedFirstTouchCredit in the worker).
      const patch: Partial<Conversation> = { lastMessageAt: now };
      if (!existing.listingId) patch.listingId = args.listingId;
      if (!existing.buyerName?.trim() && lead.name) patch.buyerName = lead.name;
      await tx
        .update(conversations)
        .set(patch)
        .where(and(eq(conversations.id, existing.id), assignedIdentity));
      await queueFirstTouch(tx, {
        userId: args.userId,
        orgId,
        buyerJid,
        text: args.text,
        conversationId: existing.id,
        listingId: args.listingId,
      });
      return existing.id;
    }

    if (orgId !== null) {
      const [sameTeamConversation] = await tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(
            eq(conversations.orgId, orgId),
            eq(conversations.buyerJid, buyerJid),
          ),
        )
        .limit(1);
      if (sameTeamConversation) {
        throw new AssignedRecordCollisionError("conversation", buyerJid);
      }
    }
    const [created] = await tx
      .insert(conversations)
      .values({
        userId: args.userId,
        orgId,
        listingId: args.listingId,
        buyerJid,
        buyerName: lead.name,
        mode: "auto",
        lastMessageAt: now,
      })
      // Race-safe against conversations_user_buyer_unique: a concurrent create
      // no-ops here; we re-select the winner below.
      .onConflictDoNothing({
        target:
          orgId === null
            ? [conversations.userId, conversations.buyerJid]
            : [conversations.orgId, conversations.buyerJid],
        where:
          orgId === null
            ? sql`${conversations.orgId} IS NULL`
            : sql`${conversations.orgId} IS NOT NULL`,
      })
      .returning({ id: conversations.id });
    if (created) {
      await queueFirstTouch(tx, {
        userId: args.userId,
        orgId,
        buyerJid,
        text: args.text,
        conversationId: created.id,
        listingId: args.listingId,
      });
      return created.id;
    }
    const [winner] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(and(assignedIdentity, eq(conversations.buyerJid, buyerJid)))
      .limit(1);
    if (!winner) {
      if (orgId !== null) {
        throw new AssignedRecordCollisionError("conversation", buyerJid);
      }
      throw new Error("failed to create conversation");
    }
    await queueFirstTouch(tx, {
      userId: args.userId,
      orgId,
      buyerJid,
      text: args.text,
      conversationId: winner.id,
      listingId: args.listingId,
    });
    return winner.id;
  });
}

/**
 * Revalidates the listing detail + inbox so the post-action redirect
 * shows the new conversation row. Called from the client after the
 * action returns ok.
 */
export async function revalidateAfterFirstTouch(
  locale: string,
  listingId: string,
): Promise<void> {
  if (!(locales as readonly string[]).includes(locale)) return;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(listingId)) {
    return;
  }
  const { scope } = await assertNotViewer();
  const [owned] = await db
    .select({ id: listings.id })
    .from(listings)
    .where(and(eq(listings.id, listingId), actorRecordPredicate(scope, listings)))
    .limit(1);
  if (!owned) return;
  revalidatePath(`/${locale}/app/listings/${listingId}`);
  revalidatePath(`/${locale}/app/inbox`);
}

/**
 * PUB-02: revalidate every locale's public surfaces for a listing so unpublish
 * / delete does not leave ISR serving stale /p /u /v pages for 30–60 min.
 */
async function revalidatePublicListingPaths(args: {
  publicSlug: string | null;
  listingSlug: string | null;
  agentSlug: string | null;
  videoPublicSlugs?: string[];
}): Promise<void> {
  const indexPaths: string[] = [];
  if (args.publicSlug) {
    indexPaths.push(`/p/${args.publicSlug}`);
  } else if (args.agentSlug && args.listingSlug) {
    indexPaths.push(`/u/${args.agentSlug}/listings/${args.listingSlug}`);
  }
  if (args.agentSlug) {
    indexPaths.push(`/u/${args.agentSlug}`);
  }
  for (const loc of locales) {
    if (args.publicSlug) {
      revalidatePath(`/${loc}/p/${args.publicSlug}`);
    }
    if (args.agentSlug && args.listingSlug) {
      revalidatePath(
        `/${loc}/u/${args.agentSlug}/listings/${args.listingSlug}`,
      );
      revalidatePath(`/${loc}/u/${args.agentSlug}`);
    }
    for (const vSlug of args.videoPublicSlugs ?? []) {
      revalidatePath(`/${loc}/v/${vSlug}`);
    }
  }
  // Fire-and-forget: invalidates sitemap cache immediately and submits to
  // IndexNow when INDEXNOW_KEY is configured.
  void notifyIndexNowPaths(indexPaths).catch(() => {});
}

/**
 * Toggle public visibility without changing the transaction/business status.
 */
export async function togglePublishAction(
  locale: string,
  listingId: string,
): Promise<void> {
  const user = await ensureUserOrRedirect(locale);
  await requireListingMutationAccess(locale, user.id);
  const scope = await resolveWorkspaceScope(user.id);

  const [listing] = await db
    .select({
      id: listings.id,
      isPublished: listings.isPublished,
      isSample: listings.isSample,
      publicSlug: listings.publicSlug,
      slug: listings.slug,
    })
    .from(listings)
    .where(
      and(eq(listings.id, listingId), actorRecordPredicate(scope, listings)),
    )
    .limit(1);
  // UX-08: surface sample_read_only so the UI can toast instead of silent no-op.
  if (!listing) return;
  if (listing.isSample) {
    redirect(`/${locale}/app/listings/${listingId}?error=sample_read_only`);
  }

  const nextPublished = !listing.isPublished;

  if (nextPublished) {
    if (!(await publishListing(listing.id))) {
      revalidatePath(`/${locale}/app/listings/${listingId}`);
      return;
    }
  } else {
    await db
      .update(listings)
      .set({ isPublished: false, publishedAt: null, updatedAt: new Date() })
      .where(eq(listings.id, listing.id));
  }

  const [profile] = await db
    .select({ slug: agentProfile.slug })
    .from(agentProfile)
    .where(eq(agentProfile.userId, user.id))
    .limit(1);

  const videoRows = await db
    .select({ publicSlug: videos.publicSlug })
    .from(videos)
    .where(eq(videos.listingId, listingId));
  const videoPublicSlugs = videoRows
    .map((v) => v.publicSlug)
    .filter((s): s is string => !!s);

  revalidatePath(`/${locale}/app/listings`);
  revalidatePath(`/${locale}/app/listings/${listingId}`);
  await revalidatePublicListingPaths({
    publicSlug: listing.publicSlug,
    listingSlug: listing.slug,
    agentSlug: profile?.slug ?? null,
    videoPublicSlugs,
  });

  if (nextPublished) {
    await refreshListingMatches(user.id, listingId, { alert: true });

    redirect(
      marketingPageHref(locale, {
        listingId,
        template: "just_listed",
      }),
    );
  }
}

/** Replaces a public link that tells an address the agent hides. */
export async function renewPublicLinkAction(
  locale: string,
  listingId: string,
): Promise<void> {
  const user = await ensureUserOrRedirect(locale);
  await requireListingMutationAccess(locale, user.id);
  const scope = await resolveWorkspaceScope(user.id);

  const [listing] = await db
    .select({ id: listings.id, isSample: listings.isSample })
    .from(listings)
    .where(
      and(eq(listings.id, listingId), actorRecordPredicate(scope, listings)),
    )
    .limit(1);
  if (!listing) return;
  if (listing.isSample) {
    redirect(`/${locale}/app/listings/${listingId}?error=sample_read_only`);
  }

  const { before, after, videoSlugs } = await renewPublicSlug(user.id, listing.id);

  const [profile] = await db
    .select({ slug: agentProfile.slug })
    .from(agentProfile)
    .where(eq(agentProfile.userId, before.userId))
    .limit(1);
  revalidatePath(`/${locale}/app/listings`);
  revalidatePath(`/${locale}/app/listings/${listingId}`);
  for (const version of [before, after]) {
    await revalidatePublicListingPaths({
      publicSlug: version.publicSlug,
      listingSlug: version.slug,
      agentSlug: profile?.slug ?? null,
      videoPublicSlugs: videoSlugs,
    });
  }
}

/**
 * Toggle whether this listing accepts autonomous viewing bookings.
 *
 * Mirrors togglePublishAction: ownership-gated on listings.userId, then a
 * direct column update. The buyer-facing public page and the in-chat AI
 * booking flow both read listings.acceptsViewings to decide whether to
 * surface a "book a viewing" affordance.
 */
export async function setAcceptsViewingsAction(
  locale: string,
  listingId: string,
  value: boolean,
): Promise<void> {
  const user = await ensureUserOrRedirect(locale);
  await requireListingMutationAccess(locale, user.id);
  const scope = await resolveWorkspaceScope(user.id);

  const [listing] = await db
    .select({
      id: listings.id,
      acceptsViewings: listings.acceptsViewings,
      isSample: listings.isSample,
    })
    .from(listings)
    .where(
      and(eq(listings.id, listingId), actorRecordPredicate(scope, listings)),
    )
    .limit(1);
  if (!listing) return;
  if (listing.isSample) {
    redirect(`/${locale}/app/listings/${listingId}?error=sample_read_only`);
  }

  await db
    .update(listings)
    .set({ acceptsViewings: value, updatedAt: new Date() })
    .where(eq(listings.id, listing.id));

  revalidatePath(`/${locale}/app/listings/${listingId}`);
}

export async function setRentalRequirementsAction(
  locale: string,
  listingId: string,
  value: RentalRequirements | null,
): Promise<void> {
  const user = await ensureUserOrRedirect(locale);
  await requireListingMutationAccess(locale, user.id);
  const scope = await resolveWorkspaceScope(user.id);

  const [listing] = await db
    .select({ id: listings.id, isSample: listings.isSample })
    .from(listings)
    .where(
      and(eq(listings.id, listingId), actorRecordPredicate(scope, listings)),
    )
    .limit(1);
  if (!listing) return;
  if (listing.isSample) {
    redirect(`/${locale}/app/listings/${listingId}?error=sample_read_only`);
  }

  if (value !== null) {
    const parsed = parseRentalRequirements(value);
    if (!parsed) return; // malformed — silently reject
    // Bounds checks (zod strict validates shape; these enforce domain ranges)
    if (
      (parsed.incomeMultiple != null &&
        (parsed.incomeMultiple < 1 || parsed.incomeMultiple > 10)) ||
      (parsed.upfrontMonths != null &&
        (parsed.upfrontMonths < 0 || parsed.upfrontMonths > 12))
    ) {
      return;
    }
    // Slice otherConditions to 500 chars
    if (parsed.otherConditions && parsed.otherConditions.length > 500) {
      parsed.otherConditions = parsed.otherConditions.slice(0, 500);
    }
    value = parsed;
  }

  await db
    .update(listings)
    .set({ rentalRequirements: value, updatedAt: new Date() })
    .where(eq(listings.id, listing.id));

  revalidatePath(`/${locale}/app/listings/${listingId}`);
}

/**
 * Delete a listing with ownership check. Collects listing media keys and
 * enqueues durable R2 cleanup in the same transaction as the row delete so
 * object bytes never outlive the Postgres rows. Redirects to /app/listings.
 */
export async function deleteListingAction(
  locale: string,
  listingId: string,
): Promise<void> {
  const user = await ensureUserOrRedirect(locale);
  // Read-only (role 'viewer') team members cannot delete org listings. No-op
  // for solo users and manager/agent members. Runs before any work.
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      redirect(`/${locale}/app/listings?error=viewer_read_only`);
    }
    throw err;
  }
  await runBeforeDeleteListingIntentForTests();
  const outcome = await db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, user.id);
    const scope = await resolveWorkspaceScope(user.id, tx);
    if (scope.kind === "organization" && scope.role === "viewer") {
      throw new ViewerReadOnlyError();
    }
    const [listing] = await tx
      .select({
        id: listings.id,
        isSample: listings.isSample,
        publicSlug: listings.publicSlug,
        slug: listings.slug,
      })
      .from(listings)
      .where(
        and(eq(listings.id, listingId), actorRecordPredicate(scope, listings)),
      )
      .limit(1);
    if (!listing) return { kind: "not-found" as const };
    if (listing.isSample) return { kind: "sample" as const };
    await lockBuyers(tx, { orgId: workspaceOrgId(scope), userId: user.id });

    const [profile] = await tx
      .select({ slug: agentProfile.slug })
      .from(agentProfile)
      .where(eq(agentProfile.userId, user.id))
      .limit(1);
    const videoRows = await tx
      .select({ publicSlug: videos.publicSlug })
      .from(videos)
      .where(eq(videos.listingId, listingId));
    const videoPublicSlugs = videoRows
      .map((v) => v.publicSlug)
      .filter((s): s is string => !!s);
    const mediaKeys = await collectListingMediaKeys(user.id, listing.id, tx);
    const cancelled = await cancelViewingsForListing(
      user.id,
      listing.id,
      new Date(),
      tx,
    );
    await notifyViewingsCancelled(tx, cancelled, "listing_unavailable");
    await tx.delete(listings).where(eq(listings.id, listing.id));
    await enqueueMediaKeyCleanup(tx, user.id, mediaKeys);
    return {
      kind: "deleted" as const,
      publicSlug: listing.publicSlug,
      listingSlug: listing.slug,
      agentSlug: profile?.slug ?? null,
      videoPublicSlugs,
    };
  }).catch((err) => {
    if (err instanceof ViewerReadOnlyError) {
      redirect(`/${locale}/app/listings?error=viewer_read_only`);
    }
    throw err;
  });
  if (outcome.kind === "not-found") return;
  if (outcome.kind === "sample") {
    redirect(`/${locale}/app/listings/${listingId}?error=sample_read_only`);
  }
  revalidatePath(`/${locale}/app/listings`);
  await revalidatePublicListingPaths({
    publicSlug: outcome.publicSlug,
    listingSlug: outcome.listingSlug,
    agentSlug: outcome.agentSlug,
    videoPublicSlugs: outcome.videoPublicSlugs,
  });
  redirect(`/${locale}/app/listings`);
}
