import { z } from 'zod';
import type { LeadPreferences } from '@reeltor/db';
import { withBudgetOf } from '@reeltor/db/budget-fields';
import type { ChatLocale } from './detect-locale';
import type { HistoryEntry } from './build-prompt';
import type { LlmClient } from './llm-client';
import { MalformedLlmResponse } from './classify-response';

// The prompt asks for "null or []" and small models also drop keys entirely.
// Either means "not mentioned" and must not discard the facts they did extract.
const nullable = <T extends z.ZodType>(schema: T) =>
  schema.nullish().transform((v) => v ?? null);
const stringList = z
  .array(z.string())
  .nullish()
  .transform((v) => v ?? []);

const PreferencesSchema = z.object({
  budgetMinUsd: nullable(z.number().int()),
  budgetMaxUsd: nullable(z.number().int()),
  budgetCurrency: nullable(z.string()),
  budgetNativeMin: nullable(z.number().int()),
  budgetNativeMax: nullable(z.number().int()),
  beds: nullable(z.number().int()),
  // 2.5 baths is a normal answer in US listings.
  baths: nullable(z.number()),
  neighborhoods: stringList,
  timeline: nullable(z.string()),
  financing: nullable(z.string()),
  languages: stringList,
  notes: nullable(z.string()),
  incomeCoverageClaimed: nullable(z.number()),
  guaranteesAvailable: stringList,
  occupants: nullable(z.string()),
  qualificationNotes: nullable(z.string()),
  /** One short sentence naming the facts that qualify the buyer; never stored on the lead row. */
  qualificationReason: nullable(z.string()),
});

export type ExtractedPreferences = z.infer<typeof PreferencesSchema>;

export interface ExtractLeadInput {
  history: HistoryEntry[];
  buyerLocale: ChatLocale;
  llm: LlmClient;
}

export interface ExtractLeadResult {
  preferences: LeadPreferences;
  state: 'soft' | 'qualified';
  /** Model-authored justification for a stage move; null when soft or omitted. */
  qualificationReason: string | null;
}

const QUALIFIED_THRESHOLD = 3;

function countSignals(p: ExtractedPreferences): number {
  let n = 0;
  // Budget is the strongest intent signal: weight 2.
  if (
    p.budgetMinUsd !== null ||
    p.budgetMaxUsd !== null ||
    p.budgetNativeMin !== null ||
    p.budgetNativeMax !== null
  )
    n += 2;
  if (p.beds !== null) n++;
  if (p.neighborhoods.length > 0) n++;
  if (p.timeline !== null) n++;
  if (p.financing !== null) n++;
  // Rental qualification (income coverage or available guarantees) is a real
  // intent signal: weight 1.
  if (p.incomeCoverageClaimed !== null || p.guaranteesAvailable.length > 0) n++;
  return n;
}

const LANGUAGE_NAME: Record<ChatLocale, string> = {
  es: 'Spanish (Argentina)',
  pt: 'Brazilian Portuguese',
  en: 'English',
};

export function buildLeadExtractionPrompt(
  history: HistoryEntry[],
  buyerLocale: ChatLocale,
): { system: string; user: string } {
  const system = [
    `You extract structured buyer preferences from a real estate conversation in ${LANGUAGE_NAME[buyerLocale]}.`,
    'Return JSON only, with no commentary or markdown, matching this schema:',
    '{"budgetMinUsd": number|null, "budgetMaxUsd": number|null, "budgetCurrency": string|null, "budgetNativeMin": number|null, "budgetNativeMax": number|null, "beds": number|null, "baths": number|null, "neighborhoods": string[], "timeline": string|null, "financing": "cash"|"mortgage"|"mixed"|null, "languages": string[], "notes": string|null, "incomeCoverageClaimed": number|null, "guaranteesAvailable": string[], "occupants": string|null, "qualificationNotes": string|null, "qualificationReason": string|null}',
    'For budget: return the amount in its original currency in budgetNativeMin/budgetNativeMax (whole units, no thousands separators) and its ISO-4217 code in budgetCurrency (e.g. ARS, BRL, USD). If the currency is already USD, also set budgetMinUsd/budgetMaxUsd to the same value. Otherwise leave budgetMinUsd/budgetMaxUsd null.',
    'neighborhoods is a list of place names mentioned by the buyer (not the agent).',
    'languages is the locale code(s) used by the buyer (e.g., "es-AR").',
    'When a fact is not present, return null or [] — do not guess.',
    'For rentals: incomeCoverageClaimed is the income-to-rent multiple the buyer claims (e.g. "ganamos el triple del alquiler" → 3); guaranteesAvailable lists guarantee types the buyer says they can provide (e.g. "tenemos seguro de caución" → ["seguro_caucion"]); occupants describes who will live there. Null/[] when not mentioned.',
    "qualificationReason: ONE short sentence, in the buyer's own language, naming the concrete facts that make this buyer qualified (or null if they are not). Never invent facts.",
  ].join('\n');

  const lines = history
    .map((h) => `${h.who.toUpperCase()}: ${h.text}`)
    .join('\n');
  const user = `TRANSCRIPT:\n${lines}`;

  return { system, user };
}

function stripFences(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim();
}

export async function extractLeadPreferences(
  input: ExtractLeadInput,
): Promise<ExtractLeadResult> {
  if (input.history.length === 0) {
    return { preferences: {}, state: 'soft', qualificationReason: null };
  }
  // LE-5: don't spend an LLM call on a single opener — require at least 2
  // buyer turns of signal before extracting. NOTE: this only skips the LLM
  // call (and returns empty {soft} preferences); the caller (lead-extractor.ts
  // upsertLeadRow) may still write a soft lead row. This gate does NOT prevent
  // row creation.
  const buyerTurns = input.history.filter((h) => h.who === 'buyer').length;
  if (buyerTurns < 2) {
    return { preferences: {}, state: 'soft', qualificationReason: null };
  }
  const prompt = buildLeadExtractionPrompt(input.history, input.buyerLocale);
  const raw = (await input.llm.complete(prompt)).text;
  const stripped = stripFences(raw);
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped);
  } catch (err) {
    throw new MalformedLlmResponse(
      `invalid JSON in lead extraction: ${(err as Error).message}`,
      raw,
    );
  }
  const result = PreferencesSchema.safeParse(parsed);
  if (!result.success) {
    throw new MalformedLlmResponse(
      `schema mismatch on lead extraction: ${result.error.message}`,
      raw,
    );
  }

  const preferences: LeadPreferences = {};
  if (result.data.budgetMinUsd !== null) preferences.budgetMinUsd = result.data.budgetMinUsd;
  if (result.data.budgetMaxUsd !== null) preferences.budgetMaxUsd = result.data.budgetMaxUsd;
  if (result.data.budgetCurrency !== null)
    preferences.budgetCurrency = result.data.budgetCurrency.trim().toUpperCase();
  if (result.data.budgetNativeMin !== null)
    preferences.budgetNativeMin = result.data.budgetNativeMin;
  if (result.data.budgetNativeMax !== null)
    preferences.budgetNativeMax = result.data.budgetNativeMax;
  if (result.data.beds !== null) preferences.beds = result.data.beds;
  if (result.data.baths !== null) preferences.baths = result.data.baths;
  if (result.data.neighborhoods.length > 0) preferences.neighborhoods = result.data.neighborhoods;
  if (result.data.timeline !== null) preferences.timeline = result.data.timeline;
  if (result.data.financing !== null) preferences.financing = result.data.financing;
  if (result.data.languages.length > 0) preferences.languages = result.data.languages;
  if (result.data.notes !== null) preferences.notes = result.data.notes;

  const qual: NonNullable<LeadPreferences['rentalQualification']> = {};
  if (result.data.incomeCoverageClaimed !== null)
    qual.incomeCoverageClaimed = result.data.incomeCoverageClaimed;
  if (result.data.guaranteesAvailable.length > 0)
    qual.guaranteesAvailable = result.data.guaranteesAvailable;
  if (result.data.occupants !== null) qual.occupants = result.data.occupants;
  if (result.data.qualificationNotes !== null) qual.notes = result.data.qualificationNotes;
  if (Object.keys(qual).length > 0) preferences.rentalQualification = qual;

  const state: 'soft' | 'qualified' =
    countSignals(result.data) >= QUALIFIED_THRESHOLD ? 'qualified' : 'soft';
  const qualificationReason =
    typeof result.data.qualificationReason === 'string'
      ? result.data.qualificationReason.trim().slice(0, 500) || null
      : null;
  return { preferences, state, qualificationReason };
}

/**
 * Deep-merge a freshly extracted preference set into the lead's existing
 * preferences. Scalars take `incoming` only when it is a defined, non-null
 * value (never erase a known fact with null). Array fields are unioned and
 * deduped. `agentNotes` is agent-owned and is preserved from `existing`,
 * never taken from `incoming` (the LLM must never touch it).
 */
export function mergePreferences(
  existing: LeadPreferences,
  incoming: LeadPreferences,
): LeadPreferences {
  const out: LeadPreferences = { ...existing };
  const scalarKeys = [
    'budgetMinUsd',
    'budgetMaxUsd',
    'budgetCurrency',
    'budgetNativeMin',
    'budgetNativeMax',
    'beds',
    'baths',
    'timeline',
    'financing',
    'notes',
  ] as const;
  for (const key of scalarKeys) {
    const v = incoming[key];
    if (v !== undefined && v !== null) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (out as any)[key] = v;
    }
  }
  const arrayKeys = ['neighborhoods', 'languages'] as const;
  for (const key of arrayKeys) {
    const inc = incoming[key];
    if (inc && inc.length > 0) {
      const union = [...(existing[key] ?? [])];
      for (const item of inc) if (!union.includes(item)) union.push(item);
      out[key] = union;
    }
  }
  // agentNotes is agent-owned: keep existing, ignore incoming entirely.
  if (existing.agentNotes !== undefined) out.agentNotes = existing.agentNotes;
  // rentalQualification: deep-merge (scalars non-null win, arrays union).
  if (incoming.rentalQualification) {
    const ex = existing.rentalQualification ?? {};
    const inc = incoming.rentalQualification;
    const q: NonNullable<LeadPreferences['rentalQualification']> = { ...ex };
    if (inc.incomeCoverageClaimed != null) q.incomeCoverageClaimed = inc.incomeCoverageClaimed;
    if (inc.occupants != null) q.occupants = inc.occupants;
    if (inc.notes != null) q.notes = inc.notes;
    if (inc.guaranteesAvailable?.length) {
      const union = [...(ex.guaranteesAvailable ?? [])];
      for (const g of inc.guaranteesAvailable) if (!union.includes(g)) union.push(g);
      q.guaranteesAvailable = union;
    }
    out.rentalQualification = q;
  }
  for (const field of existing.agentSetFields ?? []) {
    if (field in existing) Object.assign(out, { [field]: existing[field as keyof LeadPreferences] });
  }
  // An amount the agent corrected is not undone by reading the old chat again.
  return existing.budgetSetByAgent ? withBudgetOf(out, existing) : out;
}
