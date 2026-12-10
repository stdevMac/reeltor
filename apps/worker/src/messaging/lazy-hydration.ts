import { userIdFromCommandsChannel, type WaCommand } from '@reeltor/messaging';

/**
 * State the hydration decision consults. Kept as a tiny port so the decision is
 * a pure function (unit-testable) while main.ts owns the actual Set/Map/clock.
 */
export interface HydrationGate {
  /** Is this agent already wired (boot loop or a prior hydration)? */
  isWired: (userId: string) => boolean;
  /** Is this userId in the short-TTL negative cache (a recent DB miss)? */
  isNegativeCached: (userId: string, now: number) => boolean;
}

/**
 * Decide whether a `wa:commands:*` pattern message should trigger LAZY
 * hydration of a previously-unknown agent. Returns the userId to hydrate, or
 * null to ignore. Pure: no DB, no Redis, no side effects.
 *
 * Ignored cases:
 *  - channel that isn't `wa:commands:<userId>` (defensive — the pattern only
 *    matches this shape, but parse defensively anyway);
 *  - an agent the runner is already servicing (its own per-agent control bridge
 *    handles the command — hydrating again would double-wire);
 *  - a malformed payload, or any command that isn't `connect` (only a
 *    deliberate pairing means "this agent is now serviceable"; wiring an agent
 *    that is disconnecting is wasteful and pointless);
 *  - a userId in the negative cache (a recent DB miss) so a burst of connects
 *    for a genuinely-nonexistent/deleted agent can't hammer Postgres.
 */
export function hydrationTarget(
  channel: string,
  payload: string,
  gate: HydrationGate,
  now: number,
): string | null {
  const userId = userIdFromCommandsChannel(channel);
  if (!userId) return null;
  if (gate.isWired(userId)) return null;
  let cmd: WaCommand | null = null;
  try {
    cmd = JSON.parse(payload) as WaCommand;
  } catch {
    return null;
  }
  if (cmd?.kind !== 'connect') return null;
  if (gate.isNegativeCached(userId, now)) return null;
  return userId;
}
