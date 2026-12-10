import { and, asc, eq } from 'drizzle-orm';
import {
  actorRecordPredicate,
  db,
  listings,
  resolveWorkspaceScope,
} from '@reeltor/db';

export interface ActiveListingSummary {
  id: string;
  slug: string;
  addressPublicPart: string | null;
  neighborhood: string | null;
}

/**
 * Upper bound on the roster the AI can disambiguate over. Was 10, which was a
 * SILENT INVENTORY CEILING: an agency with 11+ active listings had properties a
 * buyer could never select in chat, and the ceiling bit hardest on the largest
 * (highest-paying) accounts. 25 covers the realistic single-agent portfolio;
 * `buildDisambiguation` pages the RENDERED question so a 25-line WhatsApp wall
 * is never sent (see packages/conversation/src/disambiguate.ts).
 */
export const ACTIVE_ROSTER_LIMIT = 25;

/**
 * The agent's active, non-sample listings (oldest first), for multi-listing
 * disambiguation. Ordering MUST match the numbering the buyer is shown, so a
 * reply of "2" maps to the second entry here.
 */
export async function listAgentActiveListings(
  userId: string,
  limit = ACTIVE_ROSTER_LIMIT,
): Promise<ActiveListingSummary[]> {
  const scope = await resolveWorkspaceScope(userId);
  return db
    .select({
      id: listings.id,
      slug: listings.slug,
      addressPublicPart: listings.addressPublicPart,
      neighborhood: listings.neighborhood,
    })
    .from(listings)
    .where(
      and(
        actorRecordPredicate(scope, listings),
        eq(listings.status, 'active'),
        eq(listings.isSample, false),
      ),
    )
    .orderBy(asc(listings.createdAt))
    .limit(limit);
}

/**
 * Match a buyer's disambiguation reply to one listing in the roster, or null.
 * Number reply ("2", "#2", "2.") → that 1-based entry. Otherwise a case-insensitive
 * neighborhood/addressPublicPart substring that hits EXACTLY one entry. Ambiguous
 * or no match → null (caller asks again). Pure — no DB access.
 */
export function selectListingFromReply(
  text: string,
  roster: ActiveListingSummary[],
): string | null {
  const t = text.trim();
  const num = t.match(/^#?\s*(\d{1,2})\s*[.)]?\s*$/);
  if (num) {
    const idx = Number(num[1]) - 1;
    return idx >= 0 && idx < roster.length ? roster[idx]!.id : null;
  }
  const lower = t.toLowerCase();
  const hits = roster.filter(
    (r) =>
      (r.neighborhood && lower.includes(r.neighborhood.toLowerCase())) ||
      (r.addressPublicPart &&
        lower.includes(r.addressPublicPart.toLowerCase())),
  );
  return hits.length === 1 ? hits[0]!.id : null;
}

/**
 * KB-1: extract the machine-parseable listing token `[#<slug>]` injected into
 * the wa.me prefill on the public listing page. Slugs are kebab-case lowercase
 * (created by `slugify` in @reeltor/listings), 1-64 chars. Returns the first
 * bracketed token's slug (sans `[#` `]`) or null. Pure — no DB access.
 */
export function extractListingSlugFromText(text: string): string | null {
  const m = text.match(/\[#([a-z0-9][a-z0-9-]{0,62}[a-z0-9]?)\]/i);
  return m ? m[1]!.toLowerCase() : null;
}

/**
 * Web→WhatsApp handoff: extract the `[~<token>]` web-session reference the
 * chat widget appends to its "Continue on WhatsApp" prefill. The token is a
 * prefix of the buyer's own web-chat sessionId (a bearer value already in
 * their localStorage — embedding it leaks nothing they don't hold), and the
 * recorder uses it to adopt the anonymous web conversation when no
 * phone-keyed lead exists. Pure — no DB access.
 */
export function extractWebSessionRefFromText(text: string): string | null {
  const m = text.match(/\[~([a-z0-9][a-z0-9-]{3,35})\]/i);
  return m ? m[1]!.toLowerCase() : null;
}

/**
 * KB-1: resolve a listing slug to its id, scoped to THIS agent and only when
 * the listing is active. A slug that belongs to another agent, is inactive, or
 * does not exist returns null so the caller falls back to the
 * disambiguate-or-escalate path. Never throws on a miss.
 */
export async function resolveListingIdFromSlug(
  userId: string,
  slug: string,
): Promise<string | null> {
  const scope = await resolveWorkspaceScope(userId);
  const [row] = await db
    .select({ id: listings.id })
    .from(listings)
    .where(
      and(
        actorRecordPredicate(scope, listings),
        eq(listings.slug, slug),
        eq(listings.status, 'active'),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

/**
 * The single source of truth for "which listing is this conversation about?".
 *
 * Resolution order (Decision C — single-listing anchoring + disambiguation):
 *   1. If the conversation is anchored (convListingId non-null) and that row is
 *      still active and non-sample, return it.
 *   2. Otherwise count the agent's ACTIVE listings:
 *      - exactly 1  → return it (safe single-listing fallback).
 *      - 0 or >1    → return null, which makes the caller escalate to the
 *        agent instead of guessing the wrong property.
 *
 * Both createDrizzleConversationLookup (the AI context) and
 * createDrizzleContextLabel (the escalation summary label) call this so the
 * fallback semantics can never drift between the two paths.
 */
export interface ResolvedListing {
  id: string;
  slug: string;
  addressPublicPart: string | null;
}

export async function resolveConversationListing(
  userId: string,
  convListingId: string | null,
): Promise<ResolvedListing | null> {
  const scope = await resolveWorkspaceScope(userId);
  if (convListingId) {
    // The anchor must clear the SAME bar as a freshly-resolved listing:
    // active + non-sample. Demo listings are intentionally allowed here: the AI
    // answers about them, while excludeSamplesAndDrafts is the stricter PUBLIC
    // surface predicate. A status change to sold/rented/pending/held does NOT
    // null the conversation FK (only a hard DELETE does), so without this filter
    // a stale anchor would keep grounding the AI on an off-market property and
    // bill the agent per reply.
    const [row] = await db
      .select({
        id: listings.id,
        slug: listings.slug,
        addressPublicPart: listings.addressPublicPart,
      })
      .from(listings)
      .where(
        and(
          eq(listings.id, convListingId),
          actorRecordPredicate(scope, listings),
          eq(listings.status, 'active'),
          eq(listings.isSample, false),
        ),
      )
      .limit(1);
    if (row) return row;
    // Anchor no longer resolves (deleted, or no longer active/non-sample) —
    // fall through to the active-listing rule below.
  }

  // limit(2) keeps the ambiguity check O(1): we only need to know whether the
  // count is exactly 1.
  //
  // is_sample is excluded: the onboarding sample listing is usually seeded
  // status='active' but lands as `draft` instead at a full workspace
  // (settleActiveListingSlot in sample-listing-seeder.ts) — either way it is
  // hidden from every public surface (services.ts), so this exclusion is
  // unaffected. Counting it here makes an agent with ONE real active
  // listing look like ">1 active", so the conversation never anchors and every
  // buyer message escalates before the AI runs. Demo listings are intentionally
  // allowed here too: the AI answers about them; excludeSamplesAndDrafts is the
  // stricter PUBLIC-surface predicate. The anchored branch above applies this
  // same active + non-sample bar, so a stale anchor (sold, rented, or the sample
  // fixture) consistently falls through to this rule rather than grounding the
  // AI on an off-market property.
  const active = await db
    .select({
      id: listings.id,
      slug: listings.slug,
      addressPublicPart: listings.addressPublicPart,
    })
    .from(listings)
    .where(
      and(
        actorRecordPredicate(scope, listings),
        eq(listings.status, 'active'),
        eq(listings.isSample, false),
      ),
    )
    .orderBy(asc(listings.createdAt))
    .limit(2);

  if (active.length === 1) return active[0]!;
  return null;
}
