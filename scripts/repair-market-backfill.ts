/**
 * One-off operator script: repair the data half of migration 0028 that was
 * SKIPPED when the schema was applied via `db:push` instead of the SQL file.
 *
 * BACKGROUND:
 *   `0028_market_fees.sql` does two things — schema (add market/fees columns,
 *   drop expensas_cents) AND data (lines 9-21: backfill expensas -> fees, set
 *   market='AR'). `drizzle-kit push` only reconciles SCHEMA from schema.ts; it
 *   never runs the hand-written UPDATE statements. So after a push:
 *     - listings.market / agent_profile.market are NULL
 *       -> getMarketProfile(null) falls back to US -> areas render as ft²,
 *          fees render with a US schema, prices/expensas mislabeled.
 *     - listings.fees is the column default '[]' (empty)
 *     - expensas_cents was DROPPED, so the original expensas amounts are gone
 *       from the live DB and can only come from a backup or manual re-entry.
 *
 * WHAT THIS SCRIPT DOES:
 *   Part A (automatic, safe): set market='AR' on every listing/agent_profile
 *     whose market IS NULL. All current data is Argentine (per the 0028
 *     comment), and new listings always set market explicitly via the form, so
 *     NULL only ever means "legacy AR row". This instantly fixes the ft²/USD
 *     rendering with no data invented.
 *   Part B (optional): re-create the expensas fee from an operator-supplied
 *     JSON map of listingId -> expensas amount in WHOLE ARS (e.g. 546000).
 *     Pass --expensas-file=<path>. Values are read from a restored pg_dump or
 *     keyed in by hand. A listing that already has an 'expensas' fee is left
 *     untouched (idempotent). Without the file, Part B is skipped and the
 *     script just REPORTS which AR listings still have empty fees so you know
 *     what to restore.
 *
 * PREREQUISITES:
 *   1. DATABASE_URL must point at the target database (dev or prod).
 *      NEVER run this script against prod without first verifying DATABASE_URL.
 *   2. tsx must be available (it is, in @reeltor/db).
 *
 * RUN (from saas/ root):
 *   set -a; source .env; set +a
 *   # dry run (no writes):
 *   pnpm -F @reeltor/db exec tsx ../../scripts/repair-market-backfill.ts
 *   # apply market fix only:
 *   pnpm -F @reeltor/db exec tsx ../../scripts/repair-market-backfill.ts --apply
 *   # apply market fix + restore expensas from a file:
 *   pnpm -F @reeltor/db exec tsx ../../scripts/repair-market-backfill.ts --apply \
 *     --expensas-file=./expensas.json
 *
 *   expensas.json shape (key = listing id, value = whole ARS / month):
 *     { "294b79ca-4fb9-4080-a1c8-703d584da316": 546000 }
 *
 * SAFETY:
 *   - Dry-run mode is on by default. Pass --apply to actually write.
 *   - Only touches market where it IS NULL, and only adds an expensas fee where
 *     one does not already exist — so it never overwrites correct data.
 *   - All changes are logged to stdout before writing.
 *
 * IDEMPOTENCY:
 *   Running twice is safe — the second run finds no NULL markets and no
 *   missing expensas fees, and exits with "Nothing to repair".
 */

import { readFileSync } from 'node:fs';
import { eq, isNull } from 'drizzle-orm';
import {
  db,
  listings,
  agentProfile,
  type ListingFee,
} from '../packages/db/src/index';

const DRY_RUN = !process.argv.includes('--apply');

function expensasFilePath(): string | null {
  const arg = process.argv.find((a) => a.startsWith('--expensas-file='));
  return arg ? arg.slice('--expensas-file='.length) : null;
}

function loadExpensas(path: string): Record<string, number> {
  const raw = readFileSync(path, 'utf8');
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const out: Record<string, number> = {};
  for (const [id, val] of Object.entries(parsed)) {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) {
      throw new Error(
        `[repair] expensas-file entry for ${id} is not a positive number: ${String(val)}`,
      );
    }
    out[id] = n;
  }
  return out;
}

async function main() {
  console.log(
    DRY_RUN
      ? '[repair-market-backfill] DRY RUN — pass --apply to write changes'
      : '[repair-market-backfill] APPLY mode — will write to DB',
  );

  // ── Part A: market NULL -> 'AR' ──────────────────────────────────────────
  const nullMarketListings = await db
    .select({ id: listings.id, slug: listings.slug })
    .from(listings)
    .where(isNull(listings.market));
  const nullMarketProfiles = await db
    .select({ userId: agentProfile.userId })
    .from(agentProfile)
    .where(isNull(agentProfile.market));

  console.log(
    `[repair] listings with NULL market: ${nullMarketListings.length}`,
  );
  for (const l of nullMarketListings) {
    console.log(`  - ${l.slug} (${l.id}) -> market='AR'`);
  }
  console.log(
    `[repair] agent_profile rows with NULL market: ${nullMarketProfiles.length} -> market='AR'`,
  );

  if (!DRY_RUN) {
    if (nullMarketListings.length > 0) {
      await db
        .update(listings)
        .set({ market: 'AR' })
        .where(isNull(listings.market));
    }
    if (nullMarketProfiles.length > 0) {
      await db
        .update(agentProfile)
        .set({ market: 'AR' })
        .where(isNull(agentProfile.market));
    }
  }

  // ── Part B: expensas restore (optional) ──────────────────────────────────
  const filePath = expensasFilePath();
  const expensasById = filePath ? loadExpensas(filePath) : {};
  if (filePath) {
    console.log(
      `[repair] loaded ${Object.keys(expensasById).length} expensas value(s) from ${filePath}`,
    );
  }

  // Re-read every listing's current fees (post Part A markets are all AR now).
  const allListings = await db
    .select({ id: listings.id, slug: listings.slug, fees: listings.fees })
    .from(listings);

  let restored = 0;
  const stillEmpty: string[] = [];
  for (const l of allListings) {
    const fees: ListingFee[] = Array.isArray(l.fees) ? l.fees : [];
    const hasExpensas = fees.some((f) => f.key === 'expensas');
    const wholeArs = expensasById[l.id];

    if (!hasExpensas && wholeArs != null) {
      const fee: ListingFee = {
        key: 'expensas',
        amountCents: Math.round(wholeArs * 100),
        currency: 'ARS',
        cadence: 'monthly',
      };
      console.log(
        `  - ${l.slug} (${l.id}) -> add expensas ARS ${wholeArs}/mo (${fee.amountCents} cents)`,
      );
      if (!DRY_RUN) {
        await db
          .update(listings)
          .set({ fees: [...fees, fee] })
          .where(eq(listings.id, l.id));
      }
      restored += 1;
    } else if (fees.length === 0) {
      stillEmpty.push(`${l.slug} (${l.id})`);
    }
  }

  if (stillEmpty.length > 0) {
    console.log(
      `[repair] ${stillEmpty.length} listing(s) still have NO fees — restore expensas from a backup or re-enter in the editor:`,
    );
    for (const s of stillEmpty) console.log(`  ! ${s}`);
  }

  const changed = nullMarketListings.length + nullMarketProfiles.length + restored;
  console.log(
    DRY_RUN
      ? `[repair-market-backfill] DRY RUN complete — ${changed} change(s) would be made. Re-run with --apply to write.`
      : changed === 0
        ? '[repair-market-backfill] Nothing to repair.'
        : `[repair-market-backfill] APPLIED — ${nullMarketListings.length} listing market(s), ${nullMarketProfiles.length} profile market(s), ${restored} expensas fee(s).`,
  );

  process.exit(0);
}

main().catch((err) => {
  console.error('[repair-market-backfill] FAILED:', err);
  process.exit(1);
});
