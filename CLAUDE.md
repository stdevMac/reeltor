# CLAUDE.md / AGENTS.md

Guidance for coding agents and contributors working in the **Realtor**
open-source repository.

## Project Overview

Realtor is an Apache-2.0, self-hostable real-estate platform for independent
agents and brokerages. An agent captures listings (manually, by pasting text, or
by importing a URL), enhances photos locally with Sharp, renders 3-aspect
(`9:16`, `1:1`, `16:9`) listing videos with FFmpeg Ken-Burns + Satori overlays +
CC0 music (or optional AI video/TTS), generates social posters, publishes a
storefront, and qualifies buyers + books viewings via built-in 2-way Web Chat,
Telegram Bot, or WhatsApp.

The entire monorepo lives at the **repository root** (pnpm workspaces, Node 22).

**Read first, in this order:**

1. `docs/CODEMAPS/` — token-lean architecture maps:
   - `architecture.md` — 2-app / 10-package topology, 3-queue worker, key boundaries
   - `backend.md` — REST routes, server actions, worker jobs, messaging engine
   - `frontend.md` — locale-prefixed App Router tree, `/setup`, Settings Hub, i18n
   - `data.md` — Drizzle schema, genesis `0001_init.sql`, non-Drizzle PG objects, `instance_settings`, `usage_counters`
   - `dependencies.md` — runtime/optional providers, env vars, container topology
2. `docs/adr/` — architecture decision records (`0001`–`0006`)
3. `docs/ONBOARDING.md` — local setup and contributor workflow
4. `docs/self-hosting/configuration.md` — authoritative env & UI settings reference

## Repository Structure

```
.github/             CI, security, release workflows
apps/
├── web/             Next.js 15 App Router — storefront, /setup, dashboard, REST APIs, queue producer
└── worker/          Consolidated BullMQ worker (3 queues + 1 scheduler) + embedded messaging engine
packages/
├── db/              Drizzle schema, 0001_init.sql migration runner, scrypt password policy,
│                    encrypted instance_settings, registration_invites, usage_counters
├── storage-notify/  Local & S3/MinIO/R2 storage (HMAC uploads + Range proxy), EmailTransport (log/smtp/resend)
├── media/           FFmpeg Ken-Burns ($0 default), optional Veo/fal/TTS, Satori overlays/posters, Sharp auto-enhance, OFL fonts, CC0 music
├── scrapers/        SSRF-safe Rung-0 HTTP fetch, Schema.org JSON-LD, paste-text parser, portal parsers
├── messaging/       Channel transports (Web Chat, Telegram Bot, Meta WhatsApp Cloud API, Evolution QR)
├── conversation/    Unified OpenAiCompatibleClient (Ollama/Gemini/Groq/OpenRouter/OpenAI), STT, prompt builder, no-model fallback
├── agent/           AI agent loop, personas, playbooks, guardrails, intent routing
├── listings/        Listing domain, matching, feeds, markets, geo, public/demo views
├── scheduling/      Viewing availability, conflict-proof booking, Google Calendar & .ics feeds
└── i18n/            Locale catalogs (`en`, `es-AR`, `pt-BR`) with `{brand}` parameterization
deploy/              Production Docker Compose, Caddyfiles, install.sh, backup/restore, PaaS templates
scripts/             Admin CLI, licence gate (`scripts/licenses/`), leak guard (`check-hardcoded-domain.sh`), QA scripts
tools/
├── evals/           Offline conversation evaluation harness (outside Docker build contexts)
└── oss-export/      10-gate cleanroom single-orphan-commit release exporter
docs/                Self-hosting guides, ADRs, CODEMAPS, licensing, onboarding
```

## Commands

All commands run from the repo root:

```bash
pnpm dev                                              # Next.js web on :3000
pnpm worker                                           # Consolidated worker + scheduler + messaging
TZ=America/Argentina/Buenos_Aires pnpm test           # All workspaces (concurrency 1)
pnpm lint                                             # ESLint across workspaces
pnpm typecheck                                        # tsc --noEmit across workspaces
pnpm -F web build                                     # Production Next.js build (works with zero API keys)
pnpm -F @reeltor/db exec tsx src/migrate.ts up        # Apply hand-written SQL migrations
pnpm -F @reeltor/db exec tsx src/migrate.ts status    # Inspect migration status
pnpm exec tsx scripts/admin-cli.ts --help             # CLI admin create / reset-password / invite
bash scripts/licenses/check.sh                        # Apache-2.0, NOTICE, OFL, CC0, pnpm dep gate
bash scripts/check-hardcoded-domain.sh --release      # SaaS domain & PII leak guard
```

## Key Architecture Decisions

- **$0.00 default stack, 0 required SaaS accounts.** The app boots with only
  `DATABASE_URL`, `REDIS_URL`, and `AUTH_SECRET`. Every external integration
  (LLM, S3, SMTP/Resend, Telegram, WhatsApp, Veo/fal, TTS, Google OAuth/Calendar)
  is optional and degrades gracefully.
- **3 consolidated BullMQ queues (`media`, `imports`, `notifications`) + 1
  scheduler** in `apps/worker/src/queues.ts`, with messaging folded into
  `apps/worker/src/messaging/`. Only 2 Docker images (`reeltor-web`,
  `reeltor-worker`).
- **Hybrid encrypted runtime settings.** `packages/db/src/settings-store.ts`
  resolves `instance_settings (DB, AES-256-GCM) → process.env → safe default`
  (or env-only when `SETTINGS_LOCK_ENV=true`), invalidating caches cross-process
  via Redis pub/sub `reeltor:settings:invalidated`.
- **Same-origin storage & media proxy.** `STORAGE_DRIVER=local` (`/data/storage`)
  is default; `STORAGE_DRIVER=s3` supports any S3/R2/MinIO/B2 bucket with
  optional `S3_PROXY_UPLOADS=true`. `GET /api/media/[...key]` streams HTTP
  `206` Range requests; `PUT /api/uploads/[token]` validates HMAC + active
  upload intent + streaming byte cap.
- **No Stripe, credit ledger, or Kapso.** Optional brokerage soft limits live in
  `usage_counters` (`packages/db/src/schema.ts`) and `MAX_TEAM_MEMBERS` /
  `MAX_ACTIVE_LISTINGS` / `MAX_IMPORTS_PER_MONTH`.
- **Video guardrails.** Default `VIDEO_ENGINE=slideshow` (FFmpeg Ken-Burns,
  $0.00). Optional Veo enforces `VEO_DURATION_SECONDS ∈ {4, 6, 8}` (default 6)
  and fast/lite models only (`packages/media/src/env.ts`). Overlays are always
  composited post-generation via Satori/Sharp.
- **Asset resolution.** Use `packages/media/src/asset-paths.ts` for runtime font
  and music lookups (safe inside Next standalone builds).
- **Health probes.** `/api/health` is liveness; `/api/ready` checks Postgres,
  Redis, and worker heartbeat (messaging health checked only when enabled).

## Migrations & Database Policy

- Schema starts at the single genesis migration `packages/db/migrations/0001_init.sql`.
- Add future changes as numbered hand-written SQL files (`0002_*.sql`, ...).
  **Never** run `pnpm db:generate` or `pnpm db:push` against production —
  Drizzle cannot express `btree_gist`, `pg_trgm`, the `viewings_no_overlap`
  `EXCLUDE` constraint, or the workspace-scope triggers and would silently drop
  them.

## Editing & Compliance Guidelines

- Never add GPL/AGPL/SSPL/BUSL npm dependencies (`ffmpeg-static`,
  `@ffmpeg-installer/*`, `@kapso/whatsapp-cloud-api`, `stripe`, etc.).
- Never hardcode commercial domains, personal emails, local home paths, or
  unparameterized brand names; use `{brand}` in `packages/i18n` across all three
  locales (`en`, `es-AR`, `pt-BR`).
- Never commit `.env`, `.env.local`, API keys, or private keys.
- Run `bash scripts/licenses/check.sh` and
  `bash scripts/check-hardcoded-domain.sh --release` before finishing PRs.
- Refresh `docs/CODEMAPS/` whenever you add a route, table, queue, or package.
