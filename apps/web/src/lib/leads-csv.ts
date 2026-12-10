/**
 * Budget cells for the leads CSV export.
 *
 * The export used to emit `preferences.budget`, a key that has never existed:
 * the real shape is budgetMinUsd / budgetMaxUsd / budgetCurrency /
 * budgetNativeMin / budgetNativeMax (packages/db/src/schema.ts LeadPreferences).
 * Budgets arrive in many currencies, so the export carries BOTH a native cell
 * and a USD cell instead of silently collapsing to one. Values are whole units
 * (not cents) exactly as extracted, with no locale grouping separators, so a
 * spreadsheet parses them as numbers in any market.
 */
export interface LeadBudgetCells {
  native: string;
  usd: string;
}

interface Budgetish {
  budgetCurrency?: unknown;
  budgetNativeMin?: unknown;
  budgetNativeMax?: unknown;
  budgetMinUsd?: unknown;
  budgetMaxUsd?: unknown;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function range(code: string, min: number | null, max: number | null): string {
  if (min != null && max != null) return `${code} ${min} - ${max}`;
  if (max != null) return `${code} <= ${max}`;
  if (min != null) return `${code} >= ${min}`;
  return '';
}

export function leadBudgetCells(
  prefs: Budgetish | null | undefined,
): LeadBudgetCells {
  const p = prefs ?? {};
  const rawCode =
    typeof p.budgetCurrency === 'string' ? p.budgetCurrency.toUpperCase() : null;
  // A native currency of USD is the same money as the USD columns; printing it
  // in both cells would read as two different budgets.
  const nativeCode = rawCode && rawCode !== 'USD' ? rawCode : null;
  return {
    native: nativeCode
      ? range(nativeCode, num(p.budgetNativeMin), num(p.budgetNativeMax))
      : '',
    usd: range('USD', num(p.budgetMinUsd), num(p.budgetMaxUsd)),
  };
}
