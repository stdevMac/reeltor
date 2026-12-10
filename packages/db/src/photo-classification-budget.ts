import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from './client';
import { photoClassificationUsage } from './schema';

/**
 * Default monthly ceiling on AI photo classifications per workspace (safety
 * guardrail against runaway vision loops). Overridable via
 * PHOTO_CLASSIFICATION_MONTHLY_CAP env var.
 */
export const DEFAULT_PHOTO_CLASSIFICATION_MONTHLY_CAP = 3000;

export function classificationCapForWorkspace(): number {
  const raw = process.env.PHOTO_CLASSIFICATION_MONTHLY_CAP;
  if (raw && /^\d+$/.test(raw)) {
    const parsed = Number(raw);
    if (parsed > 0) return parsed;
  }
  return DEFAULT_PHOTO_CLASSIFICATION_MONTHLY_CAP;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface ReserveClassificationsInput {
  userId: string;
  orgId: string | null;
  count: number;
  cap: number;
}

export interface ReserveClassificationsResult {
  granted: number;
  used: number;
  cap: number;
}

export async function reserveClassifications(
  tx: Tx,
  input: ReserveClassificationsInput,
): Promise<ReserveClassificationsResult> {
  const count = Math.max(0, Math.trunc(input.count));
  const scopeMatch = input.orgId
    ? eq(photoClassificationUsage.orgId, input.orgId)
    : and(
        eq(photoClassificationUsage.userId, input.userId),
        isNull(photoClassificationUsage.orgId),
      );

  const [existing] = await tx
    .select({ used: photoClassificationUsage.used })
    .from(photoClassificationUsage)
    .where(
      and(
        scopeMatch,
        sql`${photoClassificationUsage.periodMonth} = date_trunc('month', now())::date`,
      ),
    )
    .for('update')
    .limit(1);

  const priorUsed = existing?.used ?? 0;
  const granted = Math.max(0, Math.min(count, input.cap - priorUsed));
  if (granted === 0) {
    return { granted: 0, used: priorUsed, cap: input.cap };
  }

  const conflictTarget = input.orgId
    ? sql`(org_id, period_month) WHERE org_id IS NOT NULL`
    : sql`(user_id, period_month) WHERE org_id IS NULL`;

  const rows = await tx.execute(sql`
    INSERT INTO photo_classification_usage (user_id, org_id, period_month, used)
    VALUES (
      ${input.userId}::uuid,
      ${input.orgId}::uuid,
      date_trunc('month', now())::date,
      ${granted}
    )
    ON CONFLICT ${conflictTarget}
    DO UPDATE SET
      used = photo_classification_usage.used + ${granted},
      updated_at = now()
    RETURNING used
  `);
  const used = Number(
    (rows as unknown as { rows?: Array<{ used: number }> }).rows?.[0]?.used ??
      (rows as unknown as Array<{ used: number }>)[0]?.used ??
      priorUsed + granted,
  );
  return { granted, used, cap: input.cap };
}
