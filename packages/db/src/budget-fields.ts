import type { LeadPreferences } from './schema';

const BUDGET_FIELDS = [
  'budgetMinUsd',
  'budgetMaxUsd',
  'budgetCurrency',
  'budgetNativeMin',
  'budgetNativeMax',
  'budgetSetByAgent',
] as const;

/** `target` with the whole budget of `source`: its amounts and currency are one. */
export function withBudgetOf(
  target: LeadPreferences,
  source: LeadPreferences,
): LeadPreferences {
  const out: LeadPreferences = { ...target };
  for (const field of BUDGET_FIELDS) delete out[field];
  return Object.assign(
    out,
    Object.fromEntries(
      BUDGET_FIELDS.filter((f) => source[f] != null).map((f) => [f, source[f]]),
    ),
  );
}
