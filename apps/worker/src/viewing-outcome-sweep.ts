import { eq, sql } from 'drizzle-orm';
import {
  agentProfile,
  db,
  insertOutbox,
  listings,
  users,
  viewings,
  type JobOutboxTransaction,
} from '@reeltor/db';

/** Wait this long after a viewing ends before asking how it went. */
const SETTLE_MS = 30 * 60 * 1000;
/** Bound one sweep so a backlog cannot flood the outbox in a single tick. */
const BATCH = 50;

export interface DueViewing {
  id: string;
  userId: string;
  buyerName: string | null;
  startAt: Date;
  listingLabel: string | null;
  personalE164: string | null;
  timezone: string | null;
  locale: string | null;
}

/**
 * Claim confirmed viewings that ended before `cutoff` and have neither an
 * outcome nor a prompt. The UPDATE ... RETURNING is the claim: stamping
 * outcome_prompted_at in the same statement means two workers cannot both
 * prompt, and a crash after the claim costs one lost prompt, not a duplicate.
 */
export async function claimDueViewings(
  tx: JobOutboxTransaction,
  cutoff: Date,
): Promise<DueViewing[]> {
  // Raw sql`` skips column codecs: postgres.js rejects a bare Date parameter and
  // hands timestamps back as strings, so convert explicitly in both directions.
  const rows = await tx.execute(sql`
    WITH due AS (
      SELECT id FROM viewings
      WHERE status = 'confirmed'
        AND outcome IS NULL
        AND outcome_prompted_at IS NULL
        AND end_at < ${cutoff.toISOString()}::timestamptz
      ORDER BY end_at
      LIMIT ${BATCH}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE viewings v
    SET outcome_prompted_at = now(), updated_at = now()
    FROM due
    WHERE v.id = due.id
    RETURNING
      v.id,
      v.user_id       AS "userId",
      v.buyer_name    AS "buyerName",
      v.start_at      AS "startAt",
      v.listing_id    AS "listingId"
  `);
  const claimed = rows as unknown as {
    id: string;
    userId: string;
    buyerName: string | null;
    startAt: Date | string;
    listingId: string | null;
  }[];
  const out: DueViewing[] = [];
  for (const c of claimed) {
    const [profile] = await tx
      .select({
        personalE164: agentProfile.personalWhatsappE164,
        timezone: agentProfile.timezone,
      })
      .from(agentProfile)
      .where(eq(agentProfile.userId, c.userId))
      .limit(1);
    const [owner] = await tx
      .select({ locale: users.locale })
      .from(users)
      .where(eq(users.id, c.userId))
      .limit(1);
    const [listing] = c.listingId
      ? await tx
          .select({ label: listings.addressPublicPart })
          .from(listings)
          .where(eq(listings.id, c.listingId))
          .limit(1)
      : [{ label: null as string | null }];
    out.push({
      id: c.id,
      userId: c.userId,
      buyerName: c.buyerName,
      startAt: new Date(c.startAt),
      listingLabel: listing?.label ?? null,
      personalE164: profile?.personalE164 ?? null,
      timezone: profile?.timezone ?? null,
      locale: owner?.locale ?? null,
    });
  }
  return out;
}

export async function runViewingOutcomeSweep(deps: {
  now: Date;
  claimDueViewings?: (
    tx: JobOutboxTransaction,
    cutoff: Date,
  ) => Promise<DueViewing[]>;
}): Promise<number> {
  const claim = deps.claimDueViewings ?? claimDueViewings;
  const cutoff = new Date(deps.now.getTime() - SETTLE_MS);
  return db.transaction(async (tx) => {
    const due = await claim(tx as JobOutboxTransaction, cutoff);
    let prompted = 0;
    for (const v of due) {
      // No personal number means the wa-runner subscriber would drop the send,
      // so writing the outbox row would only burn a retry budget. The agenda's
      // outcome control still covers these agents.
      if (!v.personalE164) continue;
      await insertOutbox(tx, {
        topic: 'viewing-notification',
        dedupeKey: `viewing-outcome-prompt_${v.id}`,
        payload: {
          notification: {
            kind: 'agent_outcome_prompt',
            userId: v.userId,
            viewingId: v.id,
            buyerName: v.buyerName,
            startAtIso: v.startAt.toISOString(),
            listingLabel: v.listingLabel,
            agentPersonalJid: `${v.personalE164.replace(/[^0-9]/g, '')}@s.whatsapp.net`,
            agentTimezone: v.timezone,
            locale: v.locale,
          },
        },
      });
      prompted++;
    }
    return prompted;
  });
}
