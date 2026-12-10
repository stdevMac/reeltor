export type Band = 'strong' | 'fair' | 'weak';

export function scoreBand(score: number): Band {
  if (score >= 60) return 'strong';
  if (score >= 30) return 'fair';
  return 'weak';
}
