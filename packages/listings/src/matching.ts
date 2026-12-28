import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  actorRecordPredicate,
  db,
  leads,
  listingPhotos,
  listings,
  matchScores,
  resolveWorkspaceScope,
  videos,
  type Lead,
  type LeadPreferences,
  type Listing,
} from '@reeltor/db';
import { excludeSamplesAndDrafts } from './visibility';

/**
 * Lead matching: for a given listing, score every lead in the agent's bank
 * against it, return the top N, and persist the scores so the dashboard
 * can show transparent breakdowns.
 *
 * The scorer is intentionally deterministic (no LLM) for v1 — agents need
 * to understand WHY a buyer was ranked highly, and an explainable
 * heuristic beats a black-box embedding here.
 */

export interface ScoreBreakdown {
  budget: number; // 0..40
  beds: number; // 0..15
  baths: number; // 0..10
  neighborhood: number; // 0..15
  recency: number; // 0..10
  qualified: number; // 0..10
  total: number; // sum, bounded 0..100
}

export interface MatchResult {
  lead: Lead;
  score: number;
  breakdown: ScoreBreakdown;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

/**
 * Neutral budget signal: emitted when the buyer DID quote a budget but it's in
 * a different currency than the listing and we have no FX to convert. It must be
 * > 0 (the lead still has a real budget — don't drop them from ranking) yet
 * below the "budget fit" threshold (30) so summarizeMatchReason never claims a
 * fit we couldn't actually verify. Treated as "unknown", not "strong fit".
 */
const BUDGET_NEUTRAL = 15;

/**
 * Resolve the lead's budget range INTO the listing's currency (as cents), or
 * signal that no comparable range exists.
 *
 * Preference order:
 *  - USD budget (budgetMinUsd/Max) ONLY when the listing currency is USD
 *  - native budget (budgetNativeMin/Max) when budgetCurrency === listing.currency
 *
 * Returns:
 *  - { kind: 'none' }      — buyer quoted no budget at all → 0 pts
 *  - { kind: 'mismatch' }  — buyer quoted a budget we can't convert → neutral
 *  - { kind: 'range', min, max } — comparable bounds in listing cents (either nullable)
 */
function resolveBudgetCents(
  listingCurrency: string,
  prefs: LeadPreferences,
):
  | { kind: 'none' }
  | { kind: 'mismatch' }
  | { kind: 'range'; min: number | null; max: number | null } {
  const code = (listingCurrency || 'USD').toUpperCase();
  const nativeCode = prefs.budgetCurrency?.toUpperCase();
  const hasNative =
    prefs.budgetNativeMin != null || prefs.budgetNativeMax != null;
  const hasUsd = prefs.budgetMinUsd != null || prefs.budgetMaxUsd != null;

  // USD budget against a USD listing → directly comparable.
  if (hasUsd && code === 'USD') {
    return {
      kind: 'range',
      min: prefs.budgetMinUsd != null ? prefs.budgetMinUsd * 100 : null,
      max: prefs.budgetMaxUsd != null ? prefs.budgetMaxUsd * 100 : null,
    };
  }

  // Native budget, same currency as the listing → directly comparable.
  if (hasNative && nativeCode && nativeCode === code) {
    return {
      kind: 'range',
      min: prefs.budgetNativeMin != null ? prefs.budgetNativeMin * 100 : null,
      max: prefs.budgetNativeMax != null ? prefs.budgetNativeMax * 100 : null,
    };
  }

  // Buyer quoted SOME budget, but in a currency we can't convert to the
  // listing's — neutral, not a spurious 0.
  if (hasNative || hasUsd) return { kind: 'mismatch' };

  return { kind: 'none' };
}

/**
 * Budget signal. If the lead specified a budget range (in a currency we can
 * compare to the listing), we award:
 *  - Full 40 pts if the listing price sits inside that range.
 *  - Partial credit if the listing is within tolerance of either boundary.
 *  - 0 if the listing has no price, or the lead set no budget at all.
 *  - A neutral signal if the lead's budget is in an unconvertible currency.
 */
function scoreBudget(
  priceCents: number | null,
  listingCurrency: string,
  prefs: LeadPreferences,
): number {
  if (priceCents == null) return 0;
  const resolved = resolveBudgetCents(listingCurrency, prefs);
  if (resolved.kind === 'none') return 0;
  if (resolved.kind === 'mismatch') return BUDGET_NEUTRAL;
  const { min, max } = resolved;
  if (min == null && max == null) return 0;
  if (min != null && max != null) {
    if (priceCents >= min && priceCents <= max) return 40;
    // Proportional miss from the nearest boundary. Linear falloff to 0 at
    // 25% above max (or 25% below min). Generous enough to surface buyers
    // who are "almost there", strict enough that a wildly-priced listing
    // doesn't get false hits.
    const dist = priceCents < min ? min - priceCents : priceCents - max;
    const tolerance = Math.max((max - min) * 0.5, max * 0.25);
    if (dist >= tolerance) return 0;
    return Math.round(40 * (1 - dist / tolerance));
  }
  // Open-ended preferences — give half credit if within 20% of the single
  // boundary they did set.
  if (min != null) {
    if (priceCents >= min) return 20;
    return Math.round(20 * (priceCents / min));
  }
  if (max != null) {
    if (priceCents <= max) return 20;
    return Math.round(20 * Math.max(0, 1 - (priceCents - max) / max));
  }
  return 0;
}

function scoreBeds(beds: number | null, prefs: LeadPreferences): number {
  if (beds == null || prefs.beds == null) return 0;
  const diff = Math.abs(beds - prefs.beds);
  if (diff === 0) return 15;
  if (diff === 1) return 8;
  return 0;
}

function scoreBaths(baths: number | null, prefs: LeadPreferences): number {
  if (baths == null || prefs.baths == null) return 0;
  const diff = Math.abs(baths - prefs.baths);
  // Half a bath away is near: 2 or 3 for a wish of 2.5.
  if (diff < 1) return diff === 0 ? 10 : 8;
  if (diff === 1) return 5;
  return 0;
}

/** Buyers type "nunez" or "sao paulo"; compare without case or accents. */
function foldPlaceName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function scoreNeighborhood(
  listing: Pick<Listing, 'addressPublicPart' | 'addressFull'> &
    Partial<Pick<Listing, 'neighborhood'>>,
  prefs: LeadPreferences,
): number {
  const wanted = prefs.neighborhoods ?? [];
  if (wanted.length === 0) return 0;
  // The structured neighborhood is usually the only place the area is named:
  // "Av. Santa Fe 3200" does not say Palermo.
  const haystack = foldPlaceName(
    [listing.neighborhood, listing.addressPublicPart, listing.addressFull]
      .filter(Boolean)
      .join(' '),
  );
  for (const n of wanted) {
    const name = foldPlaceName(n ?? '');
    if (name && haystack.includes(name)) return 15;
  }
  return 0;
}

function scoreRecency(lead: Lead): number {
  const ms = Date.now() - lead.lastUpdatedAt.getTime();
  const days = ms / (1000 * 60 * 60 * 24);
  if (days <= 3) return 10;
  if (days <= 14) return 6;
  if (days <= 60) return 3;
  return 0;
}

function scoreQualified(lead: Lead): number {
  return lead.state === 'qualified' ? 10 : 4;
}

export function scoreLeadAgainstListing(
  listing: Pick<
    Listing,
    | 'priceCents'
    | 'currency'
    | 'beds'
    | 'baths'
    | 'addressPublicPart'
    | 'addressFull'
  > &
    Partial<Pick<Listing, 'neighborhood'>>,
  lead: Lead,
): ScoreBreakdown {
  const prefs = lead.preferences ?? {};
  const budget = scoreBudget(
    listing.priceCents,
    listing.currency ?? 'USD',
    prefs,
  );
  const beds = scoreBeds(listing.beds, prefs);
  const baths = scoreBaths(listing.baths, prefs);
  const neighborhood = scoreNeighborhood(listing, prefs);
  const recency = scoreRecency(lead);
  const qualified = scoreQualified(lead);
  const total = clamp(
    budget + beds + baths + neighborhood + recency + qualified,
    0,
    100,
  );
  return { budget, beds, baths, neighborhood, recency, qualified, total };
}

/**
 * Upsert scores for every pair just computed, not only the ones returned.
 * Persisting the top N alone left a pair that dropped out of it (price raised,
 * buyer changed area) with its old, higher score, which the stored-match panels
 * then kept showing first.
 */
async function persistMatchScores(
  pairs: { listingId: string; leadId: string; breakdown: ScoreBreakdown }[],
): Promise<void> {
  const computedAt = new Date();
  await db.transaction(async (tx) => {
    for (let i = 0; i < pairs.length; i += 500) {
      await tx
        .insert(matchScores)
        .values(
          pairs.slice(i, i + 500).map((p) => ({
            listingId: p.listingId,
            leadId: p.leadId,
            score: p.breakdown.total,
            reasoning: p.breakdown as unknown as Record<string, unknown>,
            computedAt,
          })),
        )
        .onConflictDoUpdate({
          target: [matchScores.listingId, matchScores.leadId],
          set: {
            score: sql`excluded.score`,
            reasoning: sql`excluded.reasoning`,
            computedAt,
          },
        });
    }
  });
}

/**
 * Top-N leads scored against a listing. Persists every non-zero score to
 * match_scores (idempotent via the listing_lead unique index).
 */
export async function rankLeadsForListing(
  userId: string,
  listing: Listing,
  opts: { limit?: number; persist?: boolean } = {},
): Promise<MatchResult[]> {
  const limit = opts.limit ?? 5;
  const persist = opts.persist ?? true;
  const scope = await resolveWorkspaceScope(userId);

  const rows = await db
    .select()
    .from(leads)
    .where(
      and(actorRecordPredicate(scope, leads), isNull(leads.mergedIntoLeadId)),
    );
  const scored = rows.map((lead) => ({
    lead,
    breakdown: scoreLeadAgainstListing(listing, lead),
  }));
  const ranked = scored
    .filter((r) => r.breakdown.total > 0)
    .sort((a, b) => b.breakdown.total - a.breakdown.total)
    .slice(0, limit)
    .map((r) => ({
      lead: r.lead,
      score: r.breakdown.total,
      breakdown: r.breakdown,
    }));

  if (persist && scored.length > 0) {
    await persistMatchScores(
      scored.map((r) => ({
        listingId: listing.id,
        leadId: r.lead.id,
        breakdown: r.breakdown,
      })),
    );
  }

  return ranked;
}

/**
 * Inverse driver: score every published listing the agent owns against a
 * single lead. Reuses the per-pair scorer and the same idempotent upsert
 * pattern as rankLeadsForListing. Used by the lead detail page so an
 * agent can see "which of my listings match this buyer?".
 */
export async function rankListingsForLead(
  userId: string,
  lead: Lead,
  opts: { limit?: number; persist?: boolean } = {},
): Promise<MatchResult[]> {
  const limit = opts.limit ?? 5;
  const persist = opts.persist ?? true;
  const scope = await resolveWorkspaceScope(userId);

  const rows = await db
    .select()
    .from(listings)
    .where(
      and(
        actorRecordPredicate(scope, listings),
        excludeSamplesAndDrafts(listings),
      ),
    );
  const scored = rows.map((listing) => ({
    listing,
    breakdown: scoreLeadAgainstListing(listing, lead),
  }));
  const ranked = scored
    .filter((r) => r.breakdown.total > 0)
    .sort((a, b) => b.breakdown.total - a.breakdown.total)
    .slice(0, limit)
    .map((r) => ({
      // The MatchResult shape is lead-centric; for an inverse driver we
      // still return per-pair results, but here `lead` is fixed and the
      // varying side is `listing`. Callers that need listing info should
      // use getStoredMatchesForLead or the listings-joined variant below.
      lead,
      score: r.breakdown.total,
      breakdown: r.breakdown,
      listing: r.listing,
    }));

  if (persist && scored.length > 0) {
    await persistMatchScores(
      scored.map((r) => ({
        listingId: r.listing.id,
        leadId: lead.id,
        breakdown: r.breakdown,
      })),
    );
  }

  return ranked.map(({ lead, score, breakdown }) => ({
    lead,
    score,
    breakdown,
  }));
}

/**
 * Display-shaped row for the lead-detail Matched Listings panel:
 * pulls the persisted score + breakdown joined to the listing's public
 * fields and the first photo's R2 key (for thumbnailing).
 */
export interface LeadMatchListingRow {
  listingId: string;
  slug: string;
  title: string | null;
  addressPublicPart: string | null;
  addressFull: string;
  neighborhood: string | null;
  propertyType: Listing['propertyType'];
  fieldVisibility: Listing['fieldVisibility'];
  priceCents: number | null;
  currency: string | null;
  beds: number | null;
  baths: number | null;
  thumbnailR2Key: string | null;
  score: number;
  breakdown: ScoreBreakdown;
  /** publicSlug of the listing's latest ready video, or null if none exists. */
  videoSlug: string | null;
}

export async function getStoredMatchListingsForLead(
  userId: string,
  leadId: string,
  limit = 5,
): Promise<LeadMatchListingRow[]> {
  const scope = await resolveWorkspaceScope(userId);
  const rows = await db
    .select({
      listingId: matchScores.listingId,
      slug: listings.slug,
      title: listings.title,
      addressPublicPart: listings.addressPublicPart,
      addressFull: listings.addressFull,
      neighborhood: listings.neighborhood,
      propertyType: listings.propertyType,
      fieldVisibility: listings.fieldVisibility,
      priceCents: listings.priceCents,
      currency: listings.currency,
      beds: listings.beds,
      baths: listings.baths,
      score: matchScores.score,
      reasoning: matchScores.reasoning,
    })
    .from(matchScores)
    .innerJoin(listings, eq(listings.id, matchScores.listingId))
    .where(
      and(
        eq(matchScores.leadId, leadId),
        actorRecordPredicate(scope, listings),
        excludeSamplesAndDrafts(listings),
      ),
    )
    .orderBy(desc(matchScores.score))
    .limit(limit);

  if (rows.length === 0) return [];

  // Bulk-fetch the first photo (order_index = lowest) per listing in one
  // round-trip rather than N queries.
  const ids = rows.map((r) => r.listingId);
  const photoRows = await db
    .select({
      listingId: listingPhotos.listingId,
      r2Key: listingPhotos.r2Key,
      orderIndex: listingPhotos.orderIndex,
    })
    .from(listingPhotos)
    .where(inArray(listingPhotos.listingId, ids))
    .orderBy(listingPhotos.listingId, listingPhotos.orderIndex);
  const firstPhotoByListing = new Map<string, string>();
  for (const p of photoRows) {
    if (!firstPhotoByListing.has(p.listingId)) {
      firstPhotoByListing.set(p.listingId, p.r2Key);
    }
  }

  // Bulk-fetch the latest ready video publicSlug per listing in one round-trip.
  // Uses DISTINCT ON (listing_id) ordered by (listing_id, created_at DESC) so
  // Postgres returns exactly one row per listing — the most-recently-created
  // ready video — without any client-side dedup.
  //
  // The id set is bound as an explicit `IN (...)` parameter list rather than
  // `= ANY(${ids})`: under postgres-js, embedding a JS array via the Drizzle
  // `sql` template serializes as a malformed array literal (PG 22P02), which
  // threw the moment a lead had any stored match. `ids` is guaranteed non-empty
  // here (we return early above when there are no match rows).
  const videoRows = await db.execute<{
    listing_id: string;
    public_slug: string | null;
  }>(
    sql`
      SELECT DISTINCT ON (listing_id) listing_id, public_slug
      FROM videos
      WHERE listing_id IN (${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )})
        AND status = 'ready'
      ORDER BY listing_id, created_at DESC
    `,
  );
  const videoSlugByListing = new Map<string, string>();
  for (const v of videoRows) {
    if (v.listing_id && v.public_slug) {
      videoSlugByListing.set(v.listing_id, v.public_slug);
    }
  }

  return rows.map((r) => ({
    listingId: r.listingId,
    slug: r.slug,
    title: r.title,
    addressPublicPart: r.addressPublicPart,
    addressFull: r.addressFull,
    neighborhood: r.neighborhood,
    propertyType: r.propertyType,
    fieldVisibility: r.fieldVisibility,
    priceCents: r.priceCents,
    currency: r.currency,
    beds: r.beds,
    baths: r.baths,
    thumbnailR2Key: firstPhotoByListing.get(r.listingId) ?? null,
    score: r.score,
    breakdown: r.reasoning as unknown as ScoreBreakdown,
    videoSlug: videoSlugByListing.get(r.listingId) ?? null,
  }));
}

/**
 * Stored lead matches for a listing. The rows returned here are full buyer
 * records, so the query carries its own tenancy predicate rather than trusting
 * the caller: only the leads of whoever looks, since the panel is there to write
 * to them and a teammate's buyer is the teammate's to write to. match_scores only
 * guarantees both parents share a workspace, so a Team match row can pair
 * one agent's listing with a teammate's lead once that lead is reassigned.
 */
export async function getStoredMatchesForListing(
  userId: string,
  listingId: string,
  limit = 5,
): Promise<MatchResult[]> {
  const scope = await resolveWorkspaceScope(userId);
  const rows = await db
    .select({
      score: matchScores.score,
      reasoning: matchScores.reasoning,
      lead: leads,
    })
    .from(matchScores)
    .innerJoin(leads, eq(leads.id, matchScores.leadId))
    .where(
      and(
        eq(matchScores.listingId, listingId),
        actorRecordPredicate(scope, leads),
        isNull(leads.mergedIntoLeadId),
      ),
    )
    .orderBy(sql`${matchScores.score} DESC`)
    .limit(limit);
  return rows.map((r) => ({
    lead: r.lead,
    score: r.score,
    breakdown: r.reasoning as unknown as ScoreBreakdown,
  }));
}

/**
 * Default first-touch draft text for the "Send first message" CTA on the
 * matching panel.
 *
 * The template is intentionally short and warm — it identifies the agent,
 * names a single concrete reason this listing matches the buyer (price
 * fit, beds fit, neighborhood fit), and ends with a low-pressure question.
 * The agent always sees + edits this text in the modal before confirming;
 * this is a starting point, not a hard send.
 *
 * Language picked from agent_profile.languages first → buyer_locale fallback
 * → 'en'. Three locales supported (es-AR, pt-BR, en) matching @reeltor/i18n.
 */
export type FirstTouchLocale = 'es-AR' | 'pt-BR' | 'en';

export function pickFirstTouchLocale(
  agentLanguages: string[],
  buyerLocale: string | null,
): FirstTouchLocale {
  for (const lang of agentLanguages) {
    if (lang === 'es-AR' || lang === 'pt-BR' || lang === 'en') return lang;
  }
  if (
    buyerLocale === 'es-AR' ||
    buyerLocale === 'pt-BR' ||
    buyerLocale === 'en'
  )
    return buyerLocale;
  if (buyerLocale?.startsWith('es')) return 'es-AR';
  if (buyerLocale?.startsWith('pt')) return 'pt-BR';
  return 'en';
}

export interface FirstTouchDraftInput {
  agentDisplayName: string;
  listingHeadline: string;
  /** Optional one-line reason this match scored highly (e.g. "Recoleta, 3 amb."). */
  reason: string | null;
  agentLanguages: string[];
  buyerLocale: string | null;
}

export function buildFirstTouchDraft(input: FirstTouchDraftInput): string {
  const locale = pickFirstTouchLocale(input.agentLanguages, input.buyerLocale);
  const headline = input.listingHeadline.trim();
  const reason = input.reason?.trim();
  switch (locale) {
    case 'es-AR':
      return reason
        ? `Hola, soy ${input.agentDisplayName}. Tengo una propiedad que encaja con lo que buscás: ${headline} (${reason}). ¿Querés que te pase fotos y precio?`
        : `Hola, soy ${input.agentDisplayName}. Tengo una propiedad que puede encajar con lo que buscás: ${headline}. ¿Querés que te pase fotos y precio?`;
    case 'pt-BR':
      return reason
        ? `Oi, aqui é ${input.agentDisplayName}. Tenho um imóvel que combina com o que você procura: ${headline} (${reason}). Quer que eu te mande fotos e o valor?`
        : `Oi, aqui é ${input.agentDisplayName}. Tenho um imóvel que pode combinar com o que você procura: ${headline}. Quer que eu te mande fotos e o valor?`;
    case 'en':
    default:
      return reason
        ? `Hi, this is ${input.agentDisplayName}. I have a listing that fits what you're after: ${headline} (${reason}). Want me to send photos and price?`
        : `Hi, this is ${input.agentDisplayName}. I have a listing that might fit what you're after: ${headline}. Want me to send photos and price?`;
  }
}

/**
 * Short reason string for the first-touch draft, in the language the draft is
 * written in. This is interpolated into buildFirstTouchDraft's localized
 * sentence, so an English fragment inside a Spanish sentence is a visible
 * quality bug for every non-English market. Accented characters are avoided so
 * the fragment survives any transport that mangles encoding.
 */
const MATCH_REASON_LABELS: Record<
  FirstTouchLocale,
  { budget: string; beds: string; neighborhood: string }
> = {
  'es-AR': {
    budget: 'entra en el presupuesto',
    beds: 'coincide en ambientes',
    neighborhood: 'esta en la zona',
  },
  'pt-BR': {
    budget: 'cabe no orcamento',
    beds: 'bate nos quartos',
    neighborhood: 'fica no bairro',
  },
  en: {
    budget: 'fits the budget',
    beds: 'matches the bedrooms',
    neighborhood: 'is in the neighborhood',
  },
};

export function summarizeMatchReason(
  breakdown: ScoreBreakdown,
  locale: FirstTouchLocale = 'en',
): string | null {
  const labels = MATCH_REASON_LABELS[locale] ?? MATCH_REASON_LABELS.en;
  const reasons: string[] = [];
  if (breakdown.budget >= 30) reasons.push(labels.budget);
  if (breakdown.beds >= 10) reasons.push(labels.beds);
  if (breakdown.neighborhood >= 10) reasons.push(labels.neighborhood);
  if (reasons.length === 0) return null;
  return reasons.join(', ');
}
