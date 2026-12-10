import { scoreBand } from './score-band';

// i18n keys for the dominant breakdown factor we surface next to each
// matched-listing card. We pick the highest-scoring sub-component that
// crosses a sensible threshold; if everything is zero we fall back to a
// generic "general match" label so the card still reads.
export function topFactorKey(breakdown: {
  budget: number;
  beds: number;
  baths: number;
  neighborhood: number;
  recency: number;
  qualified: number;
}): string {
  const entries: Array<[string, number, number]> = [
    ['budget', breakdown.budget, 20],
    ['neighborhood', breakdown.neighborhood, 8],
    ['beds', breakdown.beds, 8],
    ['baths', breakdown.baths, 5],
  ];
  const candidates = entries.filter(([, score, threshold]) => score >= threshold);
  if (candidates.length === 0) return 'general';
  candidates.sort((a, b) => b[1] - a[1]);
  return candidates[0]![0]!;
}

export type MatchFactorDisplay =
  | { kind: 'none' }
  | { kind: 'broad' }
  | { kind: 'factor'; factor: string };

/**
 * A5 (2026-06-06 review): a Weak match must never read "Strong match on
 * general match". Weak band -> say nothing; otherwise name the dominant
 * factor, or fall back to neutral broad-match copy.
 */
export function matchFactorDisplay(
  score: number,
  breakdown: Parameters<typeof topFactorKey>[0],
): MatchFactorDisplay {
  if (scoreBand(score) === 'weak') return { kind: 'none' };
  const factor = topFactorKey(breakdown);
  if (factor === 'general') return { kind: 'broad' };
  return { kind: 'factor', factor };
}
