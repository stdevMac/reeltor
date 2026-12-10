/**
 * M-2 / Task 2.4: concierge public sales assistant must not let one IP burn
 * the whole $5/day global reserve. Per-IP daily spend sub-cap + Turnstile on
 * session mint (tested on the route). Mirrors ANON_SURFACE_LIMITS shape
 * (per-IP daily + global) with USD spend rather than request counts.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  resolveConciergeGlobalDailyCapUsd,
  resolveConciergePerIpDailyCapUsd,
  resolveConciergePerSessionDailyCapUsd,
  conciergeIpDailyTurnLimit,
  CONCIERGE_LIMITS,
  CONCIERGE_SPEND_ESTIMATE_USD,
} from './concierge-limits';

describe('resolveConciergePerIpDailyCapUsd (M-2)', () => {
  const prior = process.env.CONCIERGE_PER_IP_DAILY_SPEND_CAP_USD;

  afterEach(() => {
    if (prior === undefined) delete process.env.CONCIERGE_PER_IP_DAILY_SPEND_CAP_USD;
    else process.env.CONCIERGE_PER_IP_DAILY_SPEND_CAP_USD = prior;
  });

  it('defaults to global / 5 (one IP cannot exhaust the day)', () => {
    delete process.env.CONCIERGE_PER_IP_DAILY_SPEND_CAP_USD;
    // Default global is $5 → per-IP $1. At ~$0.02/turn that is ~50 turns, not 250.
    expect(resolveConciergePerIpDailyCapUsd(5)).toBe(1);
  });

  it('honours an explicit env override', () => {
    process.env.CONCIERGE_PER_IP_DAILY_SPEND_CAP_USD = '0.4';
    expect(resolveConciergePerIpDailyCapUsd(5)).toBe(0.4);
  });

  it('degrades a zero override to the default (never locks out)', () => {
    process.env.CONCIERGE_PER_IP_DAILY_SPEND_CAP_USD = '0';
    expect(resolveConciergePerIpDailyCapUsd(5)).toBe(1);
  });

  it('degrades a NaN override to the default', () => {
    process.env.CONCIERGE_PER_IP_DAILY_SPEND_CAP_USD = '0.5usd';
    expect(resolveConciergePerIpDailyCapUsd(5)).toBe(1);
  });
});

describe('CONCIERGE_LIMITS exposes the per-IP sub-cap', () => {
  it('includes a positive perIpDailySpendUsd under the global cap', () => {
    expect(CONCIERGE_LIMITS.perIpDailySpendUsd).toBeGreaterThan(0);
    expect(CONCIERGE_LIMITS.perIpDailySpendUsd).toBeLessThanOrEqual(
      resolveConciergeGlobalDailyCapUsd(),
    );
    // Sanity: still expose the existing session sub-cap.
    expect(resolveConciergePerSessionDailyCapUsd()).toBeGreaterThan(0);
  });
});

describe('conciergeIpDailyTurnLimit', () => {
  it('sizes turns so one IP cannot reach the global 250-turn abuse path', () => {
    // $1 / $0.02 = 50 turns — well under the ~250 that burned the day.
    expect(conciergeIpDailyTurnLimit(1, CONCIERGE_SPEND_ESTIMATE_USD)).toBe(50);
  });

  it('floors to at least 1', () => {
    expect(conciergeIpDailyTurnLimit(0.001, 0.02)).toBe(1);
  });
});
