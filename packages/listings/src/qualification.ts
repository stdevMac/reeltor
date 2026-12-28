import { getMarketProfile, type MarketCode } from './markets';

/**
 * Per-market buyer/tenant qualification schema registry.
 *
 * SHAPE CONTRACT (this is the documented way to add the next market):
 *   1. Add a `QualificationSchema` under the market's `MarketCode` key in
 *      QUALIFICATION_SCHEMAS below.
 *   2. Its `questions[].label` values are ENGLISH prompt-facing labels, exactly
 *      like `renderRequisitosBlock` in @reeltor/conversation: the LLM answers in
 *      the buyer's language. Settings shows the agent
 *      `settings.ai.questions.<key>` from the message catalogs instead: add the
 *      key there in every locale.
 *   3. Its `rental.suggestedGuarantees` are keys that MUST already exist in
 *      GUARANTEE_LABELS (packages/conversation/src/rental-requirements.ts) or
 *      they will render verbatim to the buyer.
 *   4. Nothing else in the codebase may branch on market. If you find yourself
 *      writing `if (market === 'AR')` outside this file, the value belongs here.
 *
 * A market with NO entry resolves to GENERIC_QUALIFICATION_SCHEMA, never to AR:
 * falling back to AR would push Argentine credit questions ("apto crédito UVA")
 * at a Brazilian or British buyer, which is worse than asking nothing.
 * Currency presentment always comes from the market profile, so even a market
 * with no qualification entry presents its own currency.
 */
export interface QualificationQuestion {
  /** Stable machine key. Never localized, never renumbered. */
  key: string;
  /** English prompt-facing label. */
  label: string;
  /** Whether the AI asks it by default. Agents can flip this per account. */
  enabled: boolean;
}

export interface QualificationRentalSchema {
  /** Guarantee keys offered as checkboxes in the rentals UI. */
  suggestedGuarantees: string[];
  /**
   * Whether the market's rentals commonly track a documentation-completeness
   * state ("carpeta completa"). Drives the complete/incomplete file status the
   * AI reports back to the agent.
   */
  tracksFileStatus: boolean;
}

export interface QualificationTaxIdentity {
  /** Field key, e.g. 'cuit' (AR), 'cpf' (BR), 'nif' (ES). */
  key: string;
  /** Anchored regex source string for client + server validation. */
  pattern: string;
}

export interface QualificationSchema {
  questions: QualificationQuestion[];
  rental: QualificationRentalSchema;
  presentment: { currencies: string[] };
  /** Null when the market has no consumer-facing tax identity to collect. */
  taxIdentity: QualificationTaxIdentity | null;
}

const q = (key: string, label: string, enabled = true): QualificationQuestion => ({
  key,
  label,
  enabled,
});

/**
 * The safe default for any market without a populated entry. Deliberately
 * universal: area, size, budget, timing, financing. No local credit products,
 * no local guarantee instruments, no tax identity.
 */
export const GENERIC_QUALIFICATION_SCHEMA: Omit<QualificationSchema, 'presentment'> = {
  questions: [
    q('area', 'Which area or neighborhood are they looking in?'),
    q('size', 'How many bedrooms do they need?'),
    q('budget', 'What is their budget range, and in which currency?'),
    q('timeline', 'When do they need to move?'),
    q('financing', 'Are they paying cash or financing?'),
  ],
  rental: { suggestedGuarantees: ['security_deposit', 'guarantor'], tracksFileStatus: false },
  taxIdentity: null,
};

export const QUALIFICATION_SCHEMAS: Partial<
  Record<MarketCode, Omit<QualificationSchema, 'presentment'>>
> = {
  AR: {
    questions: [
      q('barrio', 'Which barrio or zone are they looking in?'),
      q('ambientes', 'How many ambientes do they need?'),
      q(
        'presupuesto',
        'What is their budget, and is it in ARS or USD? Always repeat the currency back.',
      ),
      q('apto_credito', 'Do they need the property to be apto crédito (mortgage-eligible, e.g. UVA)?'),
      q('plazo', 'What is their timeline to move?'),
      q(
        'requisitos',
        'For rentals: which guarantee can they provide, and is their documentation file complete?',
      ),
    ],
    rental: {
      // KEEP IN SYNC with GUARANTEE_LABELS in
      // packages/conversation/src/rental-requirements.ts. That module stays the
      // single renderer of the REQUISITOS block; this registry only decides
      // WHICH guarantee keys a market offers.
      suggestedGuarantees: [
        'garantia_propietaria',
        'finaer',
        'seguro_caucion',
        'garante_personal',
      ],
      tracksFileStatus: true,
    },
    taxIdentity: { key: 'cuit', pattern: '^\\d{2}-?\\d{8}-?\\d$' },
  },
  BR: {
    questions: [
      q('bairro', 'Which bairro or region are they looking in?'),
      q('quartos', 'How many quartos do they need?'),
      q('orcamento', 'What is their budget range in BRL?'),
      q('financiamento', 'Are they paying cash or using financing (e.g. FGTS / Minha Casa)?'),
      q('prazo', 'When do they need to move?'),
      q('garantia', 'For rentals: which guarantee can they provide?'),
    ],
    rental: {
      suggestedGuarantees: ['fiador', 'seguro_fianca', 'caucao', 'titulo_capitalizacao'],
      tracksFileStatus: true,
    },
    taxIdentity: { key: 'cpf', pattern: '^\\d{3}\\.?\\d{3}\\.?\\d{3}-?\\d{2}$' },
  },
  ES: {
    questions: [
      q('zona', 'Which zona or barrio are they looking in?'),
      q('habitaciones', 'How many habitaciones do they need?'),
      q('presupuesto', 'What is their budget range in EUR?'),
      q('hipoteca', 'Do they already have mortgage pre-approval?'),
      q('plazo', 'When do they need to move?'),
      q('garantia', 'For rentals: which guarantee or deposit can they provide?'),
    ],
    rental: {
      suggestedGuarantees: ['aval_bancario', 'nomina', 'security_deposit'],
      tracksFileStatus: false,
    },
    taxIdentity: { key: 'nif', pattern: '^[0-9XYZ]\\d{7}[A-Z]$' },
  },
};

/**
 * Resolve the effective schema for a market. Currency presentment is always
 * taken from the market profile so a market with no qualification entry still
 * presents its own currency instead of ARS.
 */
export function getQualificationSchema(
  market: MarketCode | null | undefined,
): QualificationSchema {
  const profile = getMarketProfile(market);
  // A NULL/unknown market gets the GENERIC schema, not AR's — even though
  // getMarketProfile falls back to AR for currency/area. Presentment defaults
  // are market data; qualification questions are cultural and must not be
  // guessed.
  const base =
    (market && QUALIFICATION_SCHEMAS[market]) || GENERIC_QUALIFICATION_SCHEMA;
  return {
    questions: base.questions.map((entry) => ({ ...entry })),
    rental: {
      suggestedGuarantees: [...base.rental.suggestedGuarantees],
      tracksFileStatus: base.rental.tracksFileStatus,
    },
    presentment: { currencies: [...profile.priceCurrencies] },
    taxIdentity: base.taxIdentity ? { ...base.taxIdentity } : null,
  };
}

/**
 * Merge an agent's stored overrides onto the market defaults. Stored entries
 * may only re-label or disable a question the registry already defines; an
 * unknown key is DROPPED so a stale row from a previous market can never inject
 * a question the current market does not have.
 */
export function mergeQualificationQuestions(
  market: MarketCode | null | undefined,
  stored: QualificationQuestion[] | null | undefined,
): QualificationQuestion[] {
  const defaults = getQualificationSchema(market).questions;
  if (!stored || stored.length === 0) return defaults;
  const byKey = new Map(stored.map((entry) => [entry.key, entry]));
  return defaults.map((def) => {
    const override = byKey.get(def.key);
    if (!override) return def;
    const label = override.label?.trim();
    return {
      key: def.key,
      label: label && label.length > 0 ? label.slice(0, 160) : def.label,
      enabled: override.enabled !== false,
    };
  });
}
