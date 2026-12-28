import { z } from 'zod';
import type { RentalRequirements } from '@reeltor/db';

const RentalRequirementsSchema = z
  .object({
    incomeMultiple: z.number().nullable().optional(),
    acceptedGuarantees: z.array(z.string()).optional(),
    upfrontMonths: z.number().nullable().optional(),
    petsAllowed: z.boolean().nullable().optional(),
    otherConditions: z.string().nullable().optional(),
  })
  .strict();

/** Known guarantee keys → human labels. Unknown keys render verbatim (the
 * settings UI lets agents add free-form guarantees). */
const GUARANTEE_LABELS: Record<string, string> = {
  garantia_propietaria: 'garantía propietaria',
  finaer: 'FINAER',
  seguro_caucion: 'seguro de caución',
  garante_personal: 'garante personal',
  fiador: 'fiador',
  seguro_fianca: 'seguro fiança',
  caucao: 'caução',
  titulo_capitalizacao: 'título de capitalização',
  security_deposit: 'security deposit',
  aval_bancario: 'aval bancario',
  nomina: 'nómina (proof of salary)',
  guarantor: 'guarantor',
  post_dated_cheques: 'post-dated cheques',
  credit_check: 'credit check',
};

function hasContent(r: RentalRequirements): boolean {
  return (
    r.incomeMultiple != null ||
    (r.acceptedGuarantees?.length ?? 0) > 0 ||
    r.upfrontMonths != null ||
    r.petsAllowed != null ||
    !!r.otherConditions?.trim()
  );
}

/** Zod-validate raw jsonb. Malformed or empty → null (never throw: this runs
 * on the hot conversation path; bad config must not kill a buyer reply). */
export function parseRentalRequirements(raw: unknown): RentalRequirements | null {
  if (raw == null) return null;
  const parsed = RentalRequirementsSchema.safeParse(raw);
  if (!parsed.success) {
    console.warn('[rental-requirements] malformed config ignored:', parsed.error.message);
    return null;
  }
  return hasContent(parsed.data) ? parsed.data : null;
}

/** Effective requisitos: listing override ?? agent default; rent/temporary only. */
export function resolveRentalRequirements(
  listing: { operationType: string | null; rentalRequirements?: unknown },
  agentRentalRequirements: unknown,
): RentalRequirements | null {
  if (listing.operationType !== 'rent' && listing.operationType !== 'temporary') return null;
  return (
    parseRentalRequirements(listing.rentalRequirements) ??
    parseRentalRequirements(agentRentalRequirements)
  );
}

/** Stable-label block appended to the LISTING grounding context. English
 * labels match listing-context.ts conventions; the LLM answers in the buyer's
 * language. KEEP IN SYNC with packages/evals case fixtures. */
export function renderRequisitosBlock(reqs: RentalRequirements): string {
  const lines: string[] = ['REQUISITOS DE ALQUILER (rental qualification requirements):'];
  if (reqs.incomeMultiple != null) {
    lines.push(`- income requirement: ${reqs.incomeMultiple}x monthly rent`);
  }
  if (reqs.acceptedGuarantees?.length) {
    const labels = reqs.acceptedGuarantees.map((k) => GUARANTEE_LABELS[k] ?? k);
    lines.push(`- accepted guarantees: ${labels.join(', ')}`);
  }
  if (reqs.upfrontMonths != null) {
    lines.push(`- upfront to move in: ${reqs.upfrontMonths} months of rent`);
  }
  if (reqs.petsAllowed != null) {
    lines.push(`- pets: ${reqs.petsAllowed ? 'allowed' : 'not allowed'}`);
  }
  if (reqs.otherConditions?.trim()) {
    lines.push(`- other conditions: ${reqs.otherConditions.trim()}`);
  }
  return lines.join('\n');
}
