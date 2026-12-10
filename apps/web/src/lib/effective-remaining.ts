/**
 * Teams Tier 1 (Feature 4): a pooled-credit team member spends against a SHARED
 * org pool, but a manager can cap how much of that pool the member may draw per
 * month (org_members.monthly{Video,Message,Touchup}Cap; null = uncapped). The
 * sidebar credits block used to show the raw pool total, which a capped member
 * misreads as personally theirs.
 *
 * This pure helper computes what a member can ACTUALLY still make of one kind:
 * the smaller of the shared pool balance and their remaining cap headroom
 * (cap minus month-to-date spend), never below zero. An uncapped kind (cap null)
 * shows the pool balance unchanged.
 *
 * Kept dependency-free so it is trivially unit-testable and reusable server-side.
 */
export function effectiveRemaining(
  poolBalance: number,
  cap: number | null,
  memberMonthToDateSpend: number,
): number {
  if (cap === null) return poolBalance;
  const capHeadroom = cap - memberMonthToDateSpend;
  return Math.max(0, Math.min(poolBalance, capHeadroom));
}
