# 0001. Adopt a Clean-Slate Apache-2.0 Open-Source Monorepo

- Status: Accepted
- Date: 2026-11-27

## Context

Realtor originally operated as a multi-tenant hosted SaaS nested under `saas/`
with Stripe subscriptions, a 3,100-LOC append-only credit ledger, 16 SaaS-only
database tables, 140 incremental SQL migrations, commercial BSP dependencies
(Kapso), non-redistributable Mixkit audio files, and unused GPLv3 FFmpeg npm
packages (`ffmpeg-static`, `@ffmpeg-installer/ffmpeg`).

Releasing that tree as-is would force every self-hoster to provision 9 external
accounts, carry dead billing code, and fail open-source licence compliance.

## Decision

We adopt **Apache-2.0** (`LICENSE`) with explicit trademark separation
(`TRADEMARKS.md`), full third-party attributions (`NOTICE`, `LICENSES/`), and a
clean-slate repository layout:

1. **Hoist the monorepo to the repository root** (`apps/web`, `apps/worker`,
   `packages/*`) and delete Stripe, subscriptions, credit ledger, referrals,
   SaaS pricing/marketing pages, and internal AWS-Lite deploy tooling.
2. **Squash 140 legacy migrations into a single `0001_init.sql` genesis
   schema** while preserving all hand-written PostgreSQL constraints and
   triggers (`btree_gist`, `pg_trgm`, `viewings_no_overlap`, workspace-scope
   and mutation-fence triggers). Future changes use numbered SQL migrations
   (`0002_*.sql`, ...).
3. **Replace the credit ledger with `usage_counters`** (~100 LOC) so self-hosted
   brokerages can optionally enforce daily/monthly soft quotas on their own API
   keys without paywall complexity.
4. **Enforce compliance automatically** via `scripts/licenses/check.sh` (zero
   GPL/AGPL/SSPL/BUSL npm dependencies, SIL OFL font texts, CC0 synthesized
   music) and a 10-gate cleanroom exporter (`tools/oss-export/export.sh`) that
   ships a single orphan `Initial public release` commit with zero private
   history.

## Consequences

- **Easier:** Zero external accounts required to boot; clear Apache-2.0
  licensing suitable for commercial self-hosting and forks; fast fresh-DB
  bootstraps; clean separation between open-source app and any separate
  marketing site.
- **Harder:** Existing pre-revamp SaaS databases are not migrated in place;
  operators upgrading from legacy private deployments start fresh or migrate
  domain rows explicitly.
- **Accepted:** Alpine Linux's `/usr/bin/ffmpeg` OS binary remains in
  `reeltor-worker` and is invoked strictly over a process boundary (`execFile`),
  documented in `NOTICE` and `LICENSES/GPL-3.0.txt`.
