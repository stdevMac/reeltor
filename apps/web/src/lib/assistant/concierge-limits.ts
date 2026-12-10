import { createHash, randomUUID } from 'node:crypto';
import { positiveNumberOr } from '@/lib/assistant/spend-cap-env';

const CONCIERGE_GLOBAL_DAILY_CAP_DEFAULT_USD = 5;
const CONCIERGE_PER_SESSION_DAILY_CAP_DEFAULT_USD = 0.5;
/** Per-turn cost estimate used by the chat route to size the IP daily budget. */
export const CONCIERGE_SPEND_ESTIMATE_USD = 0.02;

export function mintConciergeSessionToken(): string {
  return randomUUID();
}

export function hashIp(ip: string): string {
  return createHash('sha256').update(ip).digest('hex').slice(0, 32);
}

/** Global concierge daily spend ceiling. Degrades to the default on 0/NaN. */
export function resolveConciergeGlobalDailyCapUsd(): number {
  return positiveNumberOr(
    process.env.CONCIERGE_DAILY_SPEND_CAP_USD,
    CONCIERGE_GLOBAL_DAILY_CAP_DEFAULT_USD,
  );
}

/**
 * S2: per-session daily spend sub-cap under the global concierge budget.
 * Default US$0.50 so one chatty session cannot exhaust the whole day. A
 * misconfigured value (0 → 429 every turn, "0.5usd" → NaN → blocks every turn)
 * degrades to the default instead of locking the assistant out.
 */
export function resolveConciergePerSessionDailyCapUsd(): number {
  return positiveNumberOr(
    process.env.CONCIERGE_PER_SESSION_DAILY_SPEND_CAP_USD,
    CONCIERGE_PER_SESSION_DAILY_CAP_DEFAULT_USD,
  );
}

/**
 * M-2: per-IP daily spend sub-cap under the global concierge budget.
 * Default = global / 5 so one IP cannot exhaust the whole day for every
 * prospect (the pre-fix abuse mode: 250 turns × $0.02 in ~13 min). Mirrors
 * the ANON_SURFACE_LIMITS per-IP + global shape used by proof/grader.
 */
export function resolveConciergePerIpDailyCapUsd(
  globalCap = resolveConciergeGlobalDailyCapUsd(),
): number {
  return positiveNumberOr(
    process.env.CONCIERGE_PER_IP_DAILY_SPEND_CAP_USD,
    globalCap / 5,
  );
}

/**
 * Convert a USD per-IP daily cap into a turn count for the Redis fixed-window
 * limiter (which only counts requests, not dollars). Floor to at least 1 so a
 * misconfigured tiny cap cannot silently close the surface.
 */
export function conciergeIpDailyTurnLimit(
  perIpCapUsd: number = resolveConciergePerIpDailyCapUsd(),
  estimateUsd: number = CONCIERGE_SPEND_ESTIMATE_USD,
): number {
  if (!(estimateUsd > 0) || !(perIpCapUsd > 0)) return 1;
  return Math.max(1, Math.floor(perIpCapUsd / estimateUsd));
}

export const CONCIERGE_LIMITS = {
  maxMessageLength: 2000,
  maxMessagesPerSession: 30,
  maxTokensPerSession: 50_000,
  /** Conservative per-turn reserve so a session near the cap cannot overshoot mid-reply. */
  maxTokensPerTurnReserve: 8_000,
  ipRateLimit: { count: 20, windowSec: 60 },
  globalDailySpendUsd: resolveConciergeGlobalDailyCapUsd(),
  perSessionDailySpendUsd: resolveConciergePerSessionDailyCapUsd(),
  /** M-2: one IP's share of the global daily reserve. */
  perIpDailySpendUsd: resolveConciergePerIpDailyCapUsd(),
  transcriptRetentionDays: Number(process.env.CONCIERGE_RETENTION_DAYS ?? '90'),
} as const;
