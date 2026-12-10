import { sql } from 'drizzle-orm';
import { db } from '@reeltor/db';
import { notifyFirstLead } from '@reeltor/storage-notify/notify';

type LeadEmailLocale = 'en' | 'es-AR' | 'pt-BR';

export function pickLeadLocale(raw: string | null | undefined): LeadEmailLocale {
  if (raw === 'es-AR' || raw === 'pt-BR' || raw === 'en') return raw;
  return 'en';
}

/**
 * First-lead celebration gate. Runs AFTER a lead has been created.
 * Atomically claims the once-per-user firing slot:
 *
 *   UPDATE users SET first_lead_celebrated_at = now()
 *   WHERE id = $1 AND first_lead_celebrated_at IS NULL
 *   RETURNING email
 *
 * — if a row comes back, this caller is the lucky one that flipped the
 * flag from NULL → now() and is responsible for sending the email + setting
 * up the dashboard toast. Concurrent inserts lose the UPDATE race and get
 * zero rows back, so we never double-fire.
 *
 * Sample/demo-listing guard: looks up `listings.is_sample` / `is_demo` if the
 * columns exist.
 *
 * The DB read/UPDATE work is best-effort; any failure here MUST NOT break
 * the caller, so the whole block is wrapped in try/catch.
 */
export async function maybeCelebrateFirstLead(opts: {
  userId: string;
  listingId: string | null;
  buyerName: string | null;
  locale: string;
}): Promise<void> {
  try {
    if (opts.listingId) {
      const listingCheck = await db.execute<{ is_sample: boolean | null; is_demo: boolean | null }>(sql`
        SELECT
        CASE
          WHEN EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name = 'listings' AND column_name = 'is_sample'
          ) THEN COALESCE((SELECT is_sample FROM listings WHERE id = ${opts.listingId}), false)
          ELSE false
        END AS is_sample,
        CASE
          WHEN EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name = 'listings' AND column_name = 'is_demo'
          ) THEN COALESCE((SELECT is_demo FROM listings WHERE id = ${opts.listingId}), false)
          ELSE false
        END AS is_demo
      `);
      const isSample = listingCheck[0]?.is_sample === true;
      const isDemo = listingCheck[0]?.is_demo === true;
      if (isSample || isDemo) return;
    }

    const claimed = await db.execute<{ email: string }>(sql`
      UPDATE users
        SET first_lead_celebrated_at = now()
        WHERE id = ${opts.userId}
          AND first_lead_celebrated_at IS NULL
        RETURNING email
    `);
    const winner = claimed[0];
    if (!winner) return;

    const someone =
      opts.locale === 'es-AR'
        ? 'Alguien'
        : opts.locale === 'pt-BR'
          ? 'Alguém'
          : 'Someone';
    await notifyFirstLead({
      to: winner.email,
      buyerName: opts.buyerName ?? someone,
      locale: opts.locale,
    });
  } catch (err) {
    console.error('[first-lead-celebration] gate failed', err);
  }
}
