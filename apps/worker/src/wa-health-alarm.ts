/**
 * WhatsApp outage alarm, to BOTH the agent and the operator.
 *
 * The product is sold as unattended 24/7 coverage, so the one failure it must
 * never be quiet about is its own. Two states are alarming:
 *   - 'disconnected': the session carries a disconnect reason. Buyers are
 *     hitting a number nobody answers.
 *   - 'stalled': paired, no disconnect reason, and zero inbound for
 *     WA_STALL_HOURS on a number that HAS received messages before. That is the
 *     Kapso auto-paused-webhook signature; a brand new number with no history is
 *     not an outage and must not be alarmed.
 *
 * The agent is emailed, NOT messaged: the agent-message channel rides the same
 * wa-runner that just went down. The operator goes through the shared ops-alert
 * transport so an outage that hits many tenants collapses into one deduped
 * message instead of a mailbox full of them.
 *
 * Idempotent per (user, agent-local day) on the agent_digest_sends ledger from
 * migration 0118, so a five-minute sweep alarms once a day, not 288 times.
 */
import {
  agentDigestSends,
  agentProfile,
  db,
  users,
  loadWhatsappPairings,
  loadWhatsappServer,
  whatsappSessions,
  liveAppUrl,
} from '@reeltor/db';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { wroteInAppSql } from '@reeltor/db/message-kind';
import { getMessages, isLocale, type Locale } from '@reeltor/i18n';
import { appLink, sendComposedEmail } from '@reeltor/storage-notify/notify';
import { opsAlert, opsAlertRecipients } from './ops-alert.js';
import { zonedParts } from './daily-briefing.js';

/** Silence this long on a previously busy number is an outage, not a quiet day. */
export const WA_STALL_HOURS = 24;
export const WA_ALARM_BATCH = 500;
const ALARM_KIND = 'wa_offline';
/**
 * Disconnects nobody needs waking up for. Verified against the real writers:
 * provider-mutation writes 'manual_disconnect', and seed writes 'never_paired'.
 * Every OTHER reason comes from wa-runner's onDisconnected and is a genuine outage.
 */
const INTENTIONAL_DISCONNECTS = new Set([
  'manual_disconnect',
  'never_paired',
]);

export type WaHealthState = 'ok' | 'disconnected' | 'stalled' | 'ignored';

export interface WaHealthRow {
  userId: string;
  email: string;
  locale: string | null;
  timezone: string | null;
  workJid: string | null;
  lastConnectedAt: Date | null;
  lastDisconnectReason: string | null;
  lastInboundAt: Date | null;
  /** True when the number has EVER received an inbound message. */
  hadInboundBefore: boolean;
}

export function classifyWaHealth(row: WaHealthRow, now: Date): WaHealthState {
  if (row.lastDisconnectReason && INTENTIONAL_DISCONNECTS.has(row.lastDisconnectReason)) {
    return 'ignored';
  }
  // The real pairing predicate (packages/db/src/whatsapp-pairing.ts). A number that was
  // never paired is an onboarding gap, not an outage.
  if (!row.workJid || !row.lastConnectedAt) return 'ignored';
  if (row.lastDisconnectReason) return 'disconnected';
  if (!row.hadInboundBefore) return 'ok';
  const stallMs = WA_STALL_HOURS * 60 * 60 * 1000;
  const last = row.lastInboundAt?.getTime() ?? 0;
  return now.getTime() - last > stallMs ? 'stalled' : 'ok';
}

function normalizeLocale(locale: string | null | undefined): Locale {
  return isLocale(locale) ? locale : 'en';
}

export function formatWaAlarmEmail(args: {
  locale: string | null;
  state: 'disconnected' | 'stalled';
  appUrl: string;
}): { subject: string; bodyHtml: string } {
  const m = getMessages(normalizeLocale(args.locale)).waAlarm;
  const url = appLink(args.appUrl, args.locale, '/app/whatsapp');
  const subject = args.state === 'disconnected' ? m.subjectDisconnected : m.subjectStalled;
  const body = args.state === 'disconnected' ? m.bodyDisconnected : m.bodyStalled;
  const bodyHtml = `
      <h1 style="margin:0 0 12px;">${subject}</h1>
      <p style="color:#444">${body}</p>
      <p style="color:#444">${m.reassure}</p>
      <p>
        <a href="${url}" style="display:inline-block;background:#FFAA1A;color:#1F1300;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:600;">${m.action}</a>
      </p>
      <p style="color:#999;font-size:12px;">${m.actionHint}: ${url}</p>
    `;
  return { subject, bodyHtml };
}

export interface WaHealthAlarmDeps {
  now(): Date;
  listSessions(): Promise<WaHealthRow[]>;
  /** agent_digest_sends claim, kind 'wa_offline'. false = already alarmed today. */
  claimAlarm(userId: string, dayKey: string): Promise<boolean>;
  releaseAlarm(userId: string, dayKey: string): Promise<void>;
  sendEmail(args: {
    to: string;
    userId: string;
    locale: string | null;
    subject: string;
    bodyHtml: string;
  }): Promise<{ sent: boolean }>;
  alertOperator(args: { userId: string; state: WaHealthState }): Promise<void>;
  appUrl: string;
}

export async function runWaHealthAlarm(
  deps: WaHealthAlarmDeps,
): Promise<{ alarmed: number; healthy: number; skipped: number }> {
  const now = deps.now();
  let alarmed = 0;
  let healthy = 0;
  let skipped = 0;

  for (const row of await deps.listSessions()) {
    try {
      const state = classifyWaHealth(row, now);
      if (state === 'ignored') continue;
      if (state === 'ok') {
        healthy++;
        continue;
      }
      // The operator alert is deduped by rule+subject inside opsAlert, so it is
      // safe to fire before the per-agent day claim. Doing it first means the
      // operator learns about the outage even if the agent email fails.
      await deps.alertOperator({ userId: row.userId, state }).catch((err) =>
        console.error('[wa-alarm] operator alert failed for', row.userId, err),
      );

      const dayKey = zonedParts(now, row.timezone ?? 'UTC').dateStr;
      if (!(await deps.claimAlarm(row.userId, dayKey))) {
        skipped++;
        continue;
      }
      const mail = formatWaAlarmEmail({
        locale: row.locale,
        state: state as 'disconnected' | 'stalled',
        appUrl: deps.appUrl,
      });
      const res = await deps.sendEmail({
        to: row.email,
        userId: row.userId,
        locale: row.locale,
        subject: mail.subject,
        bodyHtml: mail.bodyHtml,
      });
      if (!res.sent) {
        await deps.releaseAlarm(row.userId, dayKey).catch((err) =>
          console.error('[wa-alarm] release failed for', row.userId, err),
        );
        skipped++;
        continue;
      }
      alarmed++;
    } catch (err) {
      console.error('[wa-alarm] failed for', row.userId, err);
    }
  }
  return { alarmed, healthy, skipped };
}

export async function listSessions(): Promise<WaHealthRow[]> {
  // Explicit table names: drizzle's ${col} expands to bare "user_id" and would
  // collide inside the subquery.
  // By the number that got the message: a teammate may hold the thread.
  const inboundAt = sql<Date | null>`(
    SELECT max(m.created_at) FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    WHERE COALESCE(m.ai_meta->>'receivedBy', c.user_id::text) = whatsapp_sessions.user_id::text
      AND c.channel = 'whatsapp'
      AND ${wroteInAppSql('m')}
  )`;
  const rows = await db
    .select({
      userId: whatsappSessions.userId,
      email: users.email,
      locale: users.locale,
      timezone: agentProfile.timezone,
      workJid: whatsappSessions.workJid,
      lastConnectedAt: whatsappSessions.lastConnectedAt,
      lastDisconnectReason: whatsappSessions.lastDisconnectReason,
      lastInboundAt: inboundAt,
    })
    .from(whatsappSessions)
    .innerJoin(users, eq(users.id, whatsappSessions.userId))
    .leftJoin(agentProfile, eq(agentProfile.userId, whatsappSessions.userId))
    // Never alarm a number that was never paired.
    .where(and(isNotNull(whatsappSessions.workJid), isNotNull(whatsappSessions.lastConnectedAt)))
    .limit(WA_ALARM_BATCH);

  // Only what the pages show too: not a row of the transport used before, and
  // nothing while WhatsApp is switched off.
  const server = await loadWhatsappServer();
  const pairings = await loadWhatsappPairings(
    server.waTransport === 'disabled' ? [] : rows.map((r) => r.userId),
    { server },
  );
  const current = rows.filter((r) => pairings.get(r.userId)?.session);

  return current.map((r) => ({
    userId: r.userId,
    email: r.email,
    locale: r.locale ?? null,
    timezone: r.timezone ?? null,
    workJid: r.workJid,
    lastConnectedAt: r.lastConnectedAt,
    // A Meta number that works can still carry the reason of a failed start.
    lastDisconnectReason: pairings.get(r.userId)!.usable
      ? null
      : r.lastDisconnectReason,
    lastInboundAt: r.lastInboundAt ? new Date(r.lastInboundAt) : null,
    hadInboundBefore: r.lastInboundAt != null,
  }));
}

export function makeDefaultWaHealthAlarmDeps(
  redis: Parameters<typeof opsAlert>[1]['redis'],
): WaHealthAlarmDeps {
  return {
    now: () => new Date(),
    listSessions,
    claimAlarm: async (userId, dayKey) => {
      const rows = await db
        .insert(agentDigestSends)
        .values({ userId, kind: ALARM_KIND, periodKey: dayKey })
        .onConflictDoNothing({
          target: [agentDigestSends.userId, agentDigestSends.kind, agentDigestSends.periodKey],
        })
        .returning({ id: agentDigestSends.id });
      return rows.length > 0;
    },
    releaseAlarm: async (userId, dayKey) => {
      await db
        .delete(agentDigestSends)
        .where(
          and(
            eq(agentDigestSends.userId, userId),
            eq(agentDigestSends.kind, ALARM_KIND),
            eq(agentDigestSends.periodKey, dayKey),
          ),
        );
    },
    sendEmail: async (args) => sendComposedEmail({ ...args, promotional: false }),
    alertOperator: async ({ userId, state }) => {
      await opsAlert(
        {
          rule: 'whatsapp_inbound_stall',
          severity: state === 'disconnected' ? 'critical' : 'warning',
          subject: userId,
          detail:
            state === 'disconnected'
              ? 'whatsapp session carries a disconnect reason; buyers are unanswered'
              : `no inbound whatsapp message for over ${WA_STALL_HOURS}h on a previously active number`,
        },
        {
          redis,
          recipients: opsAlertRecipients(),
        },
      );
    },
    appUrl: liveAppUrl(),
  };
}
