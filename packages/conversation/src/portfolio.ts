/**
 * The compact candidate summary the AI is allowed to suggest FROM when a buyer
 * asks what else is available.
 *
 * DESIGN: structured filtering + a compact summary, NOT vector RAG. The agent's
 * listings already live in Postgres with structured columns (price, beds, baths,
 * neighborhood, status), the candidate set is at most a few dozen rows, and an
 * agent must be able to explain why a property was suggested. A deterministic
 * scorer (scoreLeadAgainstListing in @reeltor/listings) plus these lines beats
 * an embedding index on cost, explainability, and freshness.
 *
 * SAFETY: every field here is already buyer-public. The block is assembled by
 * the caller from the SAME visibility gates as buildListingContext, and the
 * handler adds it to the grounding text so replyHasUngroundedSignificantNumber
 * still catches a fabricated price.
 */
export interface PortfolioCandidate {
  /** listings.id — used to resolve cover photos after the model picks. */
  id: string;
  /** Buyer-safe label (publicListingTitle output). */
  label: string;
  operation: string | null;
  propertyType: string | null;
  /** Pre-formatted, locale-aware (formatListingPrice). */
  priceText: string | null;
  beds: number | null;
  baths: number | null;
  /** Pre-formatted with the market's area unit, e.g. "55 m²" / "620 ft²". */
  areaText: string | null;
  neighborhood: string | null;
}

/**
 * Hard cap on candidates. Six gives the model real choice while adding roughly
 * 150 input tokens; docs/PRICING.md §5 sizes the blended reply cost on ~1,800
 * input tokens, and §5.2 already flags long-thread token creep as the live risk.
 */
export const MAX_PORTFOLIO_CANDIDATES = 6;

/** Per-field cap so a pathological label cannot blow the per-reply token budget. */
const MAX_LABEL_CHARS = 36;

function line(index: number, c: PortfolioCandidate): string {
  const label = c.label.trim().slice(0, MAX_LABEL_CHARS) || 'listing';
  const parts: string[] = [];
  if (c.propertyType) parts.push(c.propertyType);
  if (c.operation) parts.push(`for ${c.operation}`);
  // Skip neighborhood when it is already the label (common for publicListingTitle).
  const hood = (c.neighborhood ?? '').trim();
  if (hood && hood.slice(0, MAX_LABEL_CHARS) !== label) {
    parts.push(hood.slice(0, MAX_LABEL_CHARS));
  }
  if (c.priceText) parts.push(c.priceText);
  if (c.beds !== null) parts.push(`${c.beds} beds`);
  if (c.baths !== null) parts.push(`${c.baths} baths`);
  if (c.areaText) parts.push(c.areaText);
  return parts.length > 0
    ? `${index}) ${label}: ${parts.join(', ')}`
    : `${index}) ${label}`;
}

/**
 * Render the candidate block, or NULL when there is nothing to offer — NULL
 * keeps the prompt byte-identical to the pre-portfolio assembly, so an agent
 * with one listing sees no behavioural or cost change at all.
 */
export function renderPortfolioBlock(
  candidates: PortfolioCandidate[] | null | undefined,
): string | null {
  if (!candidates || candidates.length === 0) return null;
  const lines = candidates
    .slice(0, MAX_PORTFOLIO_CANDIDATES)
    .map((c, i) => line(i + 1, c));
  return [
    'OTHER ACTIVE LISTINGS FROM THIS AGENT (buyer-safe, you may suggest these):',
    ...lines,
  ].join('\n');
}
