/**
 * Human-cadence jitter helper.
 *
 * Extracted from Engine so both the AI-reply path (Engine.handleBuyer) and
 * the agent-initiated first-touch outbound path (wa-runner outbound bridge)
 * use the SAME 1–3s jitter logic. PRODUCT.md: outbound messages should feel
 * attentive but not robotic — never sub-second and never identical pacing.
 */

export interface JitterConfig {
  /** Min milliseconds to wait before sending. */
  minMs: number;
  /** Max milliseconds to wait before sending. */
  maxMs: number;
  /** Pluggable sleep + RNG so tests run instantly + deterministically. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

/**
 * PRODUCT.md: AI replies and agent-initiated first-touch messages should
 * feel attentive but not robotic — apply a 1–3s delay before sending.
 */
export const HUMAN_CADENCE_JITTER: JitterConfig = { minMs: 1000, maxMs: 3000 };

const realSleep = (ms: number): Promise<void> =>
  new Promise<void>((r) => setTimeout(r, ms));

export async function applyJitter(j: JitterConfig | undefined): Promise<void> {
  if (!j) return;
  if (j.maxMs <= 0 || j.minMs < 0) return;
  if (j.maxMs <= j.minMs) {
    // Misconfiguration — fall back to the min and continue.
    const sleep = j.sleep ?? realSleep;
    await sleep(Math.max(0, j.minMs));
    return;
  }
  const rand = j.random ?? Math.random;
  const range = j.maxMs - j.minMs;
  const ms = Math.floor(j.minMs + rand() * range);
  const sleep = j.sleep ?? realSleep;
  await sleep(ms);
}
