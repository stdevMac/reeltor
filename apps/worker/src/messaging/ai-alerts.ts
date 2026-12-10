/**
 * T1 (cluster C): Sentry alert conditions for the AI conversation path.
 * Three failure modes the existing logs were blind to:
 *  1. FakeLlmClient running in prod (the silent 100%-escalation outage).
 *  2. Malformed LLM output surviving strict structured output.
 *  3. Sustained escalation-rate breach (the "AI answers nothing" regression).
 * All emit Sentry events with stable messages so Sentry alert rules can match.
 */
import { Sentry } from '../instrumentation.js';

export function alertFakeLlmActiveInProd(): void {
  Sentry.captureMessage(
    'FakeLlmClient active in production — every buyer message escalates',
    'fatal',
  );
}

export function alertMalformedLlmOutput(model: string): void {
  Sentry.captureMessage(
    `LLM returned malformed output despite strict schema (model=${model})`,
    'error',
  );
}

export interface EscalationRateMonitorOptions {
  windowSize?: number;
  minSamples?: number;
  threshold?: number;
  alertIntervalMs?: number;
  capture?: (msg: string) => void;
  now?: () => number;
}

/** In-process sliding window over AI decisions; alerts on sustained breach. */
export class EscalationRateMonitor {
  private readonly outcomes: boolean[] = [];
  private lastAlertAt = -Infinity;

  constructor(private readonly opts: EscalationRateMonitorOptions = {}) {}

  record(escalated: boolean): void {
    const windowSize = this.opts.windowSize ?? 50;
    this.outcomes.push(escalated);
    if (this.outcomes.length > windowSize) this.outcomes.shift();
    if (this.outcomes.length < (this.opts.minSamples ?? 20)) return;
    const rate = this.outcomes.filter(Boolean).length / this.outcomes.length;
    if (rate < (this.opts.threshold ?? 0.7)) return;
    const now = (this.opts.now ?? Date.now)();
    if (now - this.lastAlertAt < (this.opts.alertIntervalMs ?? 3_600_000)) return;
    this.lastAlertAt = now;
    const msg = `AI escalation rate ${Math.round(rate * 100)}% over last ${this.outcomes.length} decisions`;
    (this.opts.capture ?? ((m) => Sentry.captureMessage(m, 'error')))(msg);
  }
}
