import type { Listing } from '@reeltor/db';
import { isFieldPublic, projectPublic, publicListingTitle, getMarketProfile, M2_TO_SQFT } from '@reeltor/listings';
import { formatFee, formatListingPrice } from './format-currency';
import type { ListingContext } from './build-prompt';
import { resolveRentalRequirements, renderRequisitosBlock } from './rental-requirements';

const OPERATION_LABEL: Record<string, string> = {
  sale: 'sale',
  rent: 'rent',
  temporary: 'temporary rental',
};

export interface ListingContextOpts {
  /** Raw agent_profile.rental_requirements jsonb (unvalidated). */
  agentRentalRequirements?: unknown;
  /**
   * Transport the buyer is reaching the AI through. 'whatsapp' (default) is the
   * agent's own paired number — a trusted surface where the AI may ground on
   * the listing's CONFIDENTIAL notes (it must still never repeat them). 'web'
   * is the public on-listing page: an anonymous visitor talking to a
   * third-party LLM. CV-c (M5/L30): on 'web' the confidential notes are NEVER
   * injected — a prompt-injection bypass on a public surface must not be able
   * to leak seller-confidential notes to a buyer. Defense-in-depth, not the
   * sole protection (the prompt instruction + the runtime overlap backstop in
   * the handler also guard the WhatsApp path).
   */
  channel?: 'whatsapp' | 'web';
}

/**
 * Build the public-facing listing summary the AI is allowed to ground answers
 * in. Every line is gated by isFieldPublic (per-listing override → default
 * visibility) and a null-guard. `locale` is the buyer's chat locale mapped to a
 * BCP-47 tag (es-AR / pt-BR / en) so prices and expensas group digits the way
 * the buyer expects; it defaults to es-AR since most callers are LATAM agents.
 */
export function buildListingContext(
  listing: Listing,
  locale = 'es-AR',
  opts: ListingContextOpts = {},
): ListingContext {
  const fv = listing.fieldVisibility;
  const lines: string[] = [];

  // Area unit follows the listing's market (m² for AR/BR, ft² for US/UAE).
  // Stored area is always m²; convert for sqft markets so the AI grounds (and
  // instructs the buyer) in the market's customary unit. US default when null.
  const sqft = getMarketProfile(listing.market).areaUnit === 'sqft';
  const areaUnit = sqft ? 'ft²' : 'm²';
  const toArea = (m2: number) => (sqft ? Math.round(m2 * M2_TO_SQFT) : m2);

  if (isFieldPublic('addressPublicPart', fv) && listing.addressPublicPart) {
    lines.push(`- area: ${listing.addressPublicPart}`);
  }
  if (isFieldPublic('addressFull', fv) && listing.addressFull) {
    lines.push(`- address: ${listing.addressFull}`);
  }
  if (isFieldPublic('operationType', fv) && listing.operationType != null) {
    lines.push(
      `- operation: ${OPERATION_LABEL[listing.operationType] ?? listing.operationType}`,
    );
  }
  if (isFieldPublic('propertyType', fv) && listing.propertyType != null) {
    lines.push(`- property type: ${listing.propertyType}`);
  }
  if (
    isFieldPublic('priceCents', fv) &&
    listing.priceCents !== null &&
    listing.priceCents !== undefined
  ) {
    lines.push(
      `- price: ${formatListingPrice(listing.priceCents, listing.currency ?? 'USD', locale)}`,
    );
  }
  if (isFieldPublic('fees', fv) && listing.fees?.length) {
    for (const f of listing.fees) {
      lines.push(`- ${f.key}: ${formatFee(f.amountCents, f.currency, f.cadence as 'monthly' | 'annual', locale)}`);
    }
  }
  if (isFieldPublic('neighborhood', fv) && listing.neighborhood != null) {
    lines.push(`- neighborhood: ${listing.neighborhood}`);
  }
  if (isFieldPublic('beds', fv) && listing.beds !== null) {
    lines.push(`- beds: ${listing.beds}`);
  }
  if (isFieldPublic('baths', fv) && listing.baths !== null) {
    lines.push(`- baths: ${listing.baths}`);
  }
  if (isFieldPublic('m2', fv) && listing.m2 !== null) {
    lines.push(`- ${areaUnit}: ${toArea(listing.m2)}`);
  }
  if (isFieldPublic('m2Covered', fv) && listing.m2Covered != null) {
    lines.push(`- ${areaUnit} covered: ${toArea(listing.m2Covered)}`);
  }
  if (isFieldPublic('parkingSpots', fv) && listing.parkingSpots != null) {
    lines.push(`- parking: ${listing.parkingSpots}`);
  }
  if (isFieldPublic('floor', fv) && listing.floor != null) {
    lines.push(`- floor: ${listing.floor}`);
  }
  if (isFieldPublic('age', fv) && listing.age != null) {
    lines.push(`- age / antigüedad: ${listing.age}`);
  }
  if (isFieldPublic('orientation', fv) && listing.orientation != null) {
    lines.push(`- orientation: ${listing.orientation}`);
  }
  if (isFieldPublic('disposition', fv) && listing.disposition != null) {
    lines.push(`- disposition: ${listing.disposition}`);
  }
  if (isFieldPublic('amenities', fv) && listing.amenities.length > 0) {
    lines.push(`- amenities: ${listing.amenities.join(', ')}`);
  }
  if (isFieldPublic('descriptionLong', fv) && listing.descriptionLong) {
    lines.push(`- description: ${listing.descriptionLong}`);
  }

  const effectiveReqs = resolveRentalRequirements(listing, opts.agentRentalRequirements);

  // CV-c (M5/L30): the listing's confidential notes are grounding context only
  // for the agent's own trusted WhatsApp number. On the public web chat (an
  // anonymous visitor + third-party LLM) they are never injected at all, so a
  // prompt-injection bypass cannot exfiltrate seller-confidential notes.
  const privateNotes = opts.channel === 'web' ? null : listing.notes;

  return {
    // The title is fed verbatim into the LLM's LISTING grounding block, so the
    // model can repeat it to the buyer. It must NEVER be addressFull (private):
    // use the same leak-proof helper as every public surface — addressPublicPart
    // → "<type> in <neighborhood>" → neighborhood → prettified slug.
    // The projection comes first: it drops fields the agent marked private.
    title: publicListingTitle(projectPublic(listing)),
    status: listing.status,
    publicSummary: lines.join('\n') || '(no public details)',
    privateNotes,
    rentalRequisitos: effectiveReqs ? renderRequisitosBlock(effectiveReqs) : null,
    areaUnit,
  };
}
