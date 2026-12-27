# Contributing to Realtor

Thank you for contributing to Realtor! Whether you are fixing a bug, adding a
new property portal scraper, improving a translation, or tightening security,
this guide explains how to work cleanly in the monorepo.

## Getting Started

1. Read [docs/ONBOARDING.md](docs/ONBOARDING.md) and
   [docs/CODEMAPS/architecture.md](docs/CODEMAPS/architecture.md) to understand
   the 2-app / 10-package layout.
2. Copy `.env.example` to `.env`, start local Postgres 16 + Redis 7 via
   `docker compose up -d postgres redis mailpit`, and run:
   ```sh
   pnpm install
   pnpm -F @reeltor/db exec tsx src/migrate.ts up
   ```
3. Run tests before making changes:
   ```sh
   TZ=America/Argentina/Buenos_Aires pnpm test
   ```

## Repository Conventions

- **Apache-2.0 cleanliness:** Every production npm dependency must be compatible
  with Apache-2.0. GPL/AGPL/SSPL/BUSL npm dependencies (including
  `ffmpeg-static` and `@ffmpeg-installer/*`) are forbidden. Run
  `bash scripts/licenses/check.sh` whenever you change dependencies, fonts, or
  media assets.
- **Hand-written SQL migrations:** Never run `pnpm db:generate` or use
  `db:push` for production changes. Add numbered SQL migrations under
  `packages/db/migrations/` (starting after `0001_init.sql`) and update
  `packages/db/src/schema.ts` in lockstep. Keep non-Drizzle PostgreSQL objects
  (`btree_gist`, `pg_trgm`, `viewings_no_overlap`, workspace triggers) intact.
- **$0.00 default stack:** New features must never require a paid SaaS account
  or API key to boot or run core workflows. Optional integrations degrade
  cleanly when unconfigured and should be exposed via `packages/db/src/settings-store.ts`.
- **No hardcoded domains or brand strings:** Use runtime instance configuration
  (`GET /api/instance` / `PRODUCT_NAME`) and `packages/i18n` placeholders
  (`{brand}`). Keep all three locales (`en`, `es-AR`, `pt-BR`) at full key
  parity. Run `bash scripts/check-hardcoded-domain.sh --release`.
- **Zero-rebuild container images:** Do not introduce build-time
  `NEXT_PUBLIC_*` variables that bake deployment-specific URLs or secrets into
  the Next.js bundle. Read configuration at runtime via `instance_settings` /
  `process.env`.
- **Keep codemaps current:** When adding routes, tables, queues, or packages,
  update the relevant file under `docs/CODEMAPS/`.

## Pull Request Checklist

Before opening a pull request, verify locally:

```sh
pnpm lint
pnpm typecheck
TZ=America/Argentina/Buenos_Aires pnpm test
pnpm -F web build
bash scripts/licenses/check.sh
bash scripts/check-hardcoded-domain.sh --release
```

If you modified shell scripts, also run:

```sh
shellcheck -S warning scripts/licenses/*.sh scripts/check-hardcoded-domain.sh tools/oss-export/export.sh
```

## Licensing of Contributions

By submitting a pull request, you agree that your contributions are licensed
under the **Apache License, Version 2.0** ([LICENSE](LICENSE)), as set out in
Section 5 of the Apache-2.0 licence.

## Code of Conduct

All contributors and community members are expected to uphold our
[Code of Conduct](CODE_OF_CONDUCT.md).
