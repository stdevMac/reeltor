import { and, eq, gte, sql } from 'drizzle-orm';
import { db, opsAssistantMessages } from '@reeltor/db';
import { positiveNumberOr } from '@/lib/assistant/spend-cap-env';

const OPS_GLOBAL_DAILY_CAP_DEFAULT_USD = 25;

/** Global ops assistant daily spend ceiling (OPS-01). */
export function resolveOpsGlobalDailyCapUsd(): number {
  return positiveNumberOr(
    process.env.OPS_ASSISTANT_DAILY_SPEND_CAP_USD,
    OPS_GLOBAL_DAILY_CAP_DEFAULT_USD,
  );
}

/**
 * S2: per-user sub-cap under the global ops budget. Default = global / 5 so one
 * heavy user cannot exhaust the whole day for everyone else.
 */
export function resolveOpsPerUserDailyCapUsd(
  globalCap = resolveOpsGlobalDailyCapUsd(),
): number {
  return positiveNumberOr(
    process.env.OPS_ASSISTANT_PER_USER_DAILY_SPEND_CAP_USD,
    globalCap / 5,
  );
}

/**
 * OPS-01 + S2: daily USD cap for ops assistant — global AND per-user.
 * Both must pass; either ceiling returns false → 429 with existing budget copy.
 */
export async function opsDailySpendWithinCap(
  userId: string,
  estimateUsd: number,
): Promise<boolean> {
  const globalCap = resolveOpsGlobalDailyCapUsd();
  const perUserCap = resolveOpsPerUserDailyCapUsd(globalCap);
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);

  const [globalRow] = await db
    .select({
      total: sql<string>`coalesce(sum(${opsAssistantMessages.costUsd}::numeric), 0)`,
    })
    .from(opsAssistantMessages)
    .where(
      and(
        eq(opsAssistantMessages.role, 'assistant'),
        gte(opsAssistantMessages.createdAt, dayStart),
      ),
    );
  if (Number(globalRow?.total ?? 0) + estimateUsd > globalCap) return false;

  const [userRow] = await db
    .select({
      total: sql<string>`coalesce(sum(${opsAssistantMessages.costUsd}::numeric), 0)`,
    })
    .from(opsAssistantMessages)
    .where(
      and(
        eq(opsAssistantMessages.userId, userId),
        eq(opsAssistantMessages.role, 'assistant'),
        gte(opsAssistantMessages.createdAt, dayStart),
      ),
    );
  if (Number(userRow?.total ?? 0) + estimateUsd > perUserCap) return false;

  return true;
}
