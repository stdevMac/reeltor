/**
 * Weekly "handled without you" digest.
 *
 * Every agent-local Monday at WEEKLY_DIGEST_HOUR we DM the agent's PERSONAL
 * WhatsApp the four numbers that prove the AI worked: enquiries, share resolved
 * without them, replies sent outside their hours, viewings booked. The numbers
 * come from @reeltor/db's value-proof loaders, the SAME ones the dashboard
 * reads, so the digest and the app can never disagree.
 *
 * SILENCE RULE: a week with nothing in it sends NOTHING and does not burn the
 * once-per-week marker.
 */
import {
  DEFAULT_BUSINESS_HOURS,
  agentProfile,
  db,
  agentDigestSends,
  loadHandledWithoutYou,
  parseBusinessHours,
  resolvedWithoutYouPct,
  users,
  type HandledWithoutYou,
} from '@reeltor/db';
import { and, eq, isNotNull } from 'drizzle-orm';
import { getMessages, isLocale, type Locale } from '@reeltor/i18n';
import { publishAgentMessage, type RedisPublisher } from '@reeltor/scheduling';
import { zonedParts } from './daily-briefing.js';

/** Agent-local hour for the Monday digest. */
export const WEEKLY_DIGEST_HOUR = 9;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const DIGEST_KIND = 'weekly';

function normalizeLocale(locale: string | null | undefined): Locale {
  return isLocale(locale) ? locale : 'en';
}

/** The agent-local Monday (YYYY-MM-DD) of the week containing `now`. */
export function localWeekStart(now: Date, tz: string): string {
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' })
    .format(now)
    .toLowerCase();
  const order = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const back = Math.max(0, order.indexOf(weekday));
  return zonedParts(new Date(now.getTime() - back * 24 * 60 * 60 * 1000), tz).dateStr;
}

/** The silence rule: nothing happened, so say nothing. */
export function hasWeeklyContent(s: HandledWithoutYou): boolean {
  return (
    s.enquiries > 0 || s.answeredOffHours > 0 || s.viewingsBooked > 0
  );
}

export function formatWeeklyDigest(args: {
  locale: string | null;
  stats: HandledWithoutYou;
}): string {
  const m = getMessages(normalizeLocale(args.locale)).agentDigest;
  const s = args.stats;
  const lines = [m.weeklyHeader, ''];
  if (s.enquiries > 0) {
    lines.push(m.weeklyEnquiries.replace('{count}', String(s.enquiries)));
    lines.push(m.weeklyResolved.replace('{percent}', String(resolvedWithoutYouPct(s))));
  }
  if (s.answeredOffHours > 0) {
    lines.push(m.weeklyOffHours.replace('{count}', String(s.answeredOffHours)));
  }
  if (s.viewingsBooked > 0) {
    lines.push(m.weeklyViewings.replace('{count}', String(s.viewingsBooked)));
  }
  const brand = process.env.PRODUCT_NAME?.trim() || 'Realtor';
  lines.push('', m.weeklyFooter.replaceAll('{brand}', brand));
  return lines.join('\n');
}

export interface WeeklyDigestAgent {
  userId: string;
  locale: string | null;
  timezone: string;
  personalWhatsappE164: string;
}

export interface WeeklyDigestDeps {
  now(): Date;
  digestHour?: number;
  listAgents(): Promise<WeeklyDigestAgent[]>;
  getStats(userId: string, window: { since: Date; until: Date; timezone: string }): Promise<HandledWithoutYou>;
  claimDigestSend(userId: string, periodKey: string): Promise<boolean>;
  releaseDigestSend(userId: string, periodKey: string): Promise<void>;
  publishAgentMessage(userId: string, text: string): Promise<number>;
}

export async function runWeeklyDigest(
  deps: WeeklyDigestDeps,
): Promise<{ sent: number; skipped: number }> {
  const now = deps.now();
  const hour = deps.digestHour ?? WEEKLY_DIGEST_HOUR;
  let sent = 0;
  let skipped = 0;

  for (const agent of await deps.listAgents()) {
    try {
      const parts = zonedParts(now, agent.timezone);
      if (parts.hour !== hour) continue;
      const weekStart = localWeekStart(now, agent.timezone);
      if (weekStart !== parts.dateStr) continue; // only on the local Monday

      const stats = await deps.getStats(agent.userId, {
        since: new Date(now.getTime() - WEEK_MS),
        until: now,
        timezone: agent.timezone,
      });
      if (!hasWeeklyContent(stats)) {
        skipped++;
        continue;
      }
      if (!(await deps.claimDigestSend(agent.userId, weekStart))) {
        skipped++;
        continue;
      }
      const receivers = await deps.publishAgentMessage(
        agent.userId,
        formatWeeklyDigest({ locale: agent.locale, stats }),
      );
      if (receivers === 0) {
        // agent:message:* has no durable backlog: a publish nobody received is
        // a lost digest, so release the marker for the next tick.
        try {
          await deps.releaseDigestSend(agent.userId, weekStart);
        } catch (err) {
          console.error('[weekly-digest] rollback failed for', agent.userId, err);
        }
        skipped++;
        continue;
      }
      sent++;
    } catch (err) {
      console.error('[weekly-digest] failed for', agent.userId, err);
    }
  }
  return { sent, skipped };
}

async function listAgents(): Promise<WeeklyDigestAgent[]> {
  const rows = await db
    .select({
      userId: agentProfile.userId,
      timezone: agentProfile.timezone,
      personalWhatsappE164: agentProfile.personalWhatsappE164,
      locale: users.locale,
    })
    .from(agentProfile)
    .innerJoin(users, eq(users.id, agentProfile.userId))
    .where(
      and(isNotNull(agentProfile.personalWhatsappE164), isNotNull(agentProfile.timezone)),
    );
  return rows.flatMap((r) =>
    r.timezone && r.personalWhatsappE164
      ? [{ userId: r.userId, timezone: r.timezone, personalWhatsappE164: r.personalWhatsappE164, locale: r.locale ?? null }]
      : [],
  );
}

export function makeDefaultWeeklyDigestDeps(redis: RedisPublisher): WeeklyDigestDeps {
  return {
    now: () => new Date(),
    listAgents,
    getStats: async (userId, window) => {
      const [profile] = await db
        .select({ businessHours: agentProfile.businessHours })
        .from(agentProfile)
        .where(eq(agentProfile.userId, userId))
        .limit(1);
      return loadHandledWithoutYou(userId, {
        since: window.since,
        until: window.until,
        timezone: window.timezone,
        businessHours: parseBusinessHours(profile?.businessHours) ?? DEFAULT_BUSINESS_HOURS,
      });
    },
    claimDigestSend: async (userId, periodKey) => {
      const rows = await db
        .insert(agentDigestSends)
        .values({ userId, kind: DIGEST_KIND, periodKey })
        .onConflictDoNothing({
          target: [agentDigestSends.userId, agentDigestSends.kind, agentDigestSends.periodKey],
        })
        .returning({ id: agentDigestSends.id });
      return rows.length > 0;
    },
    releaseDigestSend: async (userId, periodKey) => {
      await db
        .delete(agentDigestSends)
        .where(
          and(
            eq(agentDigestSends.userId, userId),
            eq(agentDigestSends.kind, DIGEST_KIND),
            eq(agentDigestSends.periodKey, periodKey),
          ),
        );
    },
    publishAgentMessage: (userId, text) => publishAgentMessage(redis, userId, text),
  };
}
