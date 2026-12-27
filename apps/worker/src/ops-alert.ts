import * as Sentry from '@sentry/node';
import { sendWorkerEmail } from './email-sender.js';

/**
 * Operator-facing alerting. Distinct from customer email: these go to
 * ADMIN_EMAILS and never to an agent.
 *
 * Dedupe is Redis SET NX EX so a rule that stays true for hours produces one
 * message per window instead of one per sweep. Every send is best-effort: an
 * alerting failure must never take the worker down.
 */

export type OpsAlertRule =
  | 'worker_heartbeat_stale'
  | 'wa_runner_heartbeat_stale'
  | 'queue_wedged'
  | 'backup_stale'
  | 'video_failure_spike'
  | 'credit_anomaly'
  | 'whatsapp_inbound_stall'
  | 'import_failure_spike';

export type OpsAlertSeverity = 'warning' | 'critical';

export interface OpsAlertArgs {
  rule: OpsAlertRule;
  severity: OpsAlertSeverity;
  /** The specific thing that is wrong, e.g. a queue name or a user id. */
  subject: string;
  detail: string;
}

export interface OpsAlertDeps {
  redis: {
    set(
      key: string,
      value: string,
      ex: 'EX',
      ttl: number,
      nx: 'NX',
    ): Promise<unknown>;
    del?(key: string): Promise<unknown>;
  };
  /** Test seam: posts to Resend directly. Production leaves it unset so the
   *  alert uses the configured transport (UI/env SMTP, Resend or log). */
  fetchImpl?: typeof fetch;
  recipients: string[];
  apiKey?: string;
  from?: string;
  releaseSha?: string;
  /** Dedupe window. One alert per rule+subject per window. */
  dedupeTtlSeconds?: number;
}

export type OpsAlertResult =
  | { sent: true }
  | {
      sent: false;
      reason: 'deduped' | 'no_recipients' | 'no_api_key' | 'send_failed';
    };

const DEFAULT_DEDUPE_TTL_S = 6 * 60 * 60;

export function opsAlertDedupeKey(rule: OpsAlertRule, subject: string): string {
  return `reeltor:ops-alert:${rule}:${subject}`;
}

export function buildOpsAlertEmail(input: {
  rule: OpsAlertRule;
  severity: OpsAlertSeverity;
  subject: string;
  detail: string;
  releaseSha?: string;
}): { subject: string; text: string } {
  const tag = input.severity === 'critical' ? 'CRITICAL' : 'WARNING';
  const productName = process.env.PRODUCT_NAME?.trim() || 'Realtor';
  const lines = [
    `Rule: ${input.rule}`,
    `Subject: ${input.subject}`,
    `Severity: ${input.severity}`,
    '',
    input.detail,
    '',
    `Release: ${input.releaseSha ?? 'unknown'}`,
    `Time: ${new Date().toISOString()}`,
  ];
  return {
    subject: `[${productName} ${tag}] ${input.rule}: ${input.subject}`,
    text: lines.join('\n'),
  };
}

export function opsAlertRecipients(): string[] {
  return (process.env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean);
}

export async function opsAlert(
  args: OpsAlertArgs,
  deps: OpsAlertDeps,
): Promise<OpsAlertResult> {
  Sentry.captureMessage(`[ops] ${args.rule}: ${args.subject}`, {
    level: args.severity === 'critical' ? 'error' : 'warning',
    tags: { area: 'ops-alert', rule: args.rule },
    extra: { detail: args.detail },
  });

  if (deps.recipients.length === 0) {
    return { sent: false, reason: 'no_recipients' };
  }
  const emailProvider = process.env.EMAIL_PROVIDER?.toLowerCase();
  if (
    deps.fetchImpl &&
    !deps.apiKey &&
    emailProvider !== 'log' &&
    emailProvider !== 'smtp'
  ) {
    return { sent: false, reason: 'no_api_key' };
  }

  const key = opsAlertDedupeKey(args.rule, args.subject);
  const ttl = deps.dedupeTtlSeconds ?? DEFAULT_DEDUPE_TTL_S;
  let claimed: unknown = 'OK';
  try {
    claimed = await deps.redis.set(key, '1', 'EX', ttl, 'NX');
  } catch {
    claimed = 'OK';
  }
  if (claimed !== 'OK') return { sent: false, reason: 'deduped' };

  const mail = buildOpsAlertEmail({
    ...args,
    releaseSha: deps.releaseSha ?? process.env.RELEASE_SHA,
  });

  // A failed send must not consume the dedupe window, or one SMTP blip mutes
  // the rule for hours.
  const releaseClaim = async () => {
    try {
      await deps.redis.del?.(key);
    } catch {
      // Best-effort: the TTL still frees it.
    }
  };

  try {
    const res = await sendWorkerEmail(
      {
        to: deps.recipients,
        from: deps.from,
        subject: mail.subject,
        text: mail.text,
        idempotencyKey: `${key}:${Math.floor(Date.now() / (ttl * 1000))}`,
      },
      {
        fetchImpl: deps.fetchImpl,
        apiKey: deps.apiKey,
        from: deps.from,
        provider: deps.apiKey ? 'resend' : emailProvider,
      },
    );
    if (!res.sent) {
      await releaseClaim();
      return { sent: false, reason: 'send_failed' };
    }
    return { sent: true };
  } catch {
    await releaseClaim();
    return { sent: false, reason: 'send_failed' };
  }
}
