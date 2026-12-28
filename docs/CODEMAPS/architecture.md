<!-- Updated: 2026-12-27 | Token estimate: ~1100 | OSS root monorepo + 3-queue worker -->

# System Architecture

Open-source, self-hostable real-estate platform for independent agents and
brokerages: listing capture (manual, paste-text, SSRF-safe URL scrape) → local
Sharp auto-enhance (or optional AI touch-up) → local $0 FFmpeg Ken-Burns
3-aspect video with Satori overlays & CC0 music (or optional Veo/fal/TTS) →
social marketing posters → storefront → 2-way Web Chat, Telegram, or WhatsApp
buyer qualification & conflict-free viewing scheduling.

## Topology

```text
Internet ──▶ Caddy 2 (TLS :80/:443, single public ingress)
               └──▶ reeltor-web (Next.js 15 :3000)
                      ├──▶ PostgreSQL 16 (Drizzle, btree_gist, pg_trgm, AES-256-GCM instance_settings)
                      ├──▶ Redis 7 (3 BullMQ queues, rate limits, pub/sub invalidation & messaging bus)
                      ├──▶ Shared Storage (/data/storage or S3/MinIO/R2 via /api/media/* & /api/uploads/*)
                      └──▶ Optional: SMTP/Resend, Google OAuth/Calendar, OpenAI-compat LLM, ALTCHA/Turnstile
                                 │
                                 ▼
                    reeltor-worker (single image: 3 queues + 1 scheduler + embedded messaging)
                      ├── media queue (concurrency 1): FFmpeg Ken-Burns / Veo / fal, TTS, Sharp, Satori
                      ├── imports queue (concurrency 2): Rung-0 HTTP / JSON-LD / portal scrapers, photo downloads
                      ├── notifications queue (concurrency 4): emails, viewing reminders, outbound chat, sweeps
                      └── optional sidecars: Evolution API (--profile whatsapp-qr), Kokoro-FastAPI (--profile local-tts)
```

Only **2 published container images** (`reeltor-web` and `reeltor-worker`). The
one-shot `migrate` step reuses `reeltor-worker` to execute
`packages/db/src/migrate.ts up`.

## Workspaces (Root pnpm Monorepo)

| Path | Role |
| --- | --- |
| `apps/web` | Next.js 15 App Router — dynamic storefront root, `/setup` wizard, auth, dashboard, Settings & Integrations Hub, REST APIs, same-origin media/upload proxy, queue producer |
| `apps/worker` | Consolidated BullMQ worker (`media`, `imports`, `notifications`), cron scheduler, and embedded messaging runtime (`src/messaging/`) |
| `packages/db` | Drizzle schema (`schema.ts`), SQL migrations from `0001_init.sql` on + fail-closed SQL migrator (`migrate.ts`), `scrypt` password policy, AES-256-GCM `settings-store.ts`, `usage_counters`, `registration_invites` |
| `packages/storage-notify` | Unified `local` / `s3` storage (`storage.ts`), HMAC upload/media signing, unified `EmailTransport` (`log`/`smtp`/`resend`) |
| `packages/media` | FFmpeg Ken-Burns renderer (`ken-burns.ts`), `assemble.ts`, Satori video overlays & social posters, Sharp `auto_enhance`, optional Veo/fal/TTS, bundled SIL OFL fonts & CC0 music; `scripts/gen-sample-media.ts` draws the sample/demo media in `apps/web/public/samples/demo/` |
| `packages/scrapers` | SSRF-safe Rung-0 HTTP fetch, Schema.org JSON-LD scraper, paste-text parser, regional portal parsers |
| `packages/messaging` | Channel transports (`web`, `telegram`, `meta-cloud`, `evolution`) and `WebhookBusTransport` |
| `packages/conversation` | Unified `OpenAiCompatibleClient` (Ollama/Gemini/Groq/OpenRouter/OpenAI), OpenAI-compat STT, prompt builder, honest no-model fallback |
| `packages/agent` | AI agent loop, personas, playbooks, guardrails, intent routing |
| `packages/listings` | Listing domain logic, geocoding (`geo`), matching, feeds, slugs, visibility, demo views |
| `packages/scheduling` | DST-safe viewing slots (`luxon`), conflict-proof booking holds, `.ics` feeds, Google Calendar sync |
| `packages/i18n` | `next-intl` catalogs (`en`, `es-AR`, `pt-BR`) parameterized with `{brand}`; `src/amenities.ts` is the only amenity vocabulary: an agent's own word stays as written for readers of its language |

## Key Boundaries

- **web ↔ worker (queues)**: 3 BullMQ queues defined in
  `apps/worker/src/queues.ts`: `media`, `imports`, and `notifications`.
- **web ↔ worker (runtime settings)**: `packages/db/src/settings-store.ts`
  persists UI-edited keys in `instance_settings` (AES-256-GCM) and publishes
  invalidation on Redis channel `reeltor:settings:invalidated` so worker picks
  up updated keys without restart. `SETTINGS_LOCK_ENV=true` enforces env-only
  GitOps mode.
- **web ↔ storage**: Browser uploads `PUT /api/uploads/[token]` (HMAC +
  `workspace_upload_intents` + byte cap) → atomic local write or proxied S3
  upload (`S3_PROXY_UPLOADS=true`). Browser reads stream through
  `GET /api/media/[...key]` with HTTP `206` Range support or directly from
  `S3_PUBLIC_BASE_URL`.
- **web ↔ messaging**: Built-in Web Chat (`channel='web'`) writes directly to
  `conversations`/`messages` and delivers live replies via
  `GET /api/listing-chat/[sessionId]` and `POST /api/inbox/reply`. External
  webhooks (`/api/telegram/webhook`, `/api/whatsapp/webhook`,
  `/api/whatsapp/evolution/webhook`) verify signatures and publish to Redis for
  `apps/worker/src/messaging/`.
- **What a stored message means**: `packages/db/src/message-kind.ts` classifies
  every `messages` row (buyer, agent, AI, alert, first touch, viewing notice,
  hidden, not delivered), in TypeScript and SQL. Readers use it, never
  `ai_meta` directly.
- **Owners in a team**: a thread and its lead may belong to another agent than
  the listing. Compare `org_id`, not `user_id`. A visit stays on the calendar of
  the listing's agent; messages and alerts follow the thread's agent
  (`apps/web/src/lib/thread-agent.ts`, `apps/worker/src/messaging/thread-holder.ts`);
  replies leave from the number the buyer wrote to
  (`packages/db/src/thread-number.ts`). Engine work runs in the thread's
  workspace (`runInThreadWorkspace`), and writes that touch a buyer's thread,
  lead or visit take `lockBuyers` first, in the order written there.
- **Sending**: `apps/worker/src/messaging/send-through.ts` decides what a
  transport can send; a missing capability falls back or throws, never a silent
  no-op. `packages/db/src/whatsapp-pairing.ts` says whether a number works now;
  otherwise the agent's notice goes by email.
- **What still needs an answer**: only `readOpenThread` in
  `apps/worker/src/messaging/unanswered.ts` decides which buyer messages are
  open. Alerts, follow-ups, reminders and hand-backs all read it. Anything new
  that writes an outgoing message must say in `aiMeta` what it covers, or it
  counts as a person's answer to everything before it.
- **What a number from a buyer picks**: a message that offers numbers stores
  them in `aiMeta.choices`, and only `openChoice`
  (`packages/scheduling/src/open-choice.ts`) reads them, for WhatsApp, Telegram
  and the web chat. A message from a person or an automatic notice ends them.
- **Imports**: every portal parser, the generic JSON-LD parser and pasted text
  end in `normalizeListing` (`packages/scrapers/src/scrapers/`), which settles
  currency, rent period, sizes, operation and fees.
  `pasted-address.ts` finds the street of a pasted ad without a label and takes it
  out of the public title and description; `pasted-fees.ts` reads HOA, expensas,
  condomínio and the like.
- **All persistence via `@reeltor/db`**: Schema in `packages/db/src/schema.ts`
  and SQL migrations under `packages/db/migrations/` are the single source of
  truth.

## Auth & Tenancy

- **Standalone `scrypt` credentials** are always enabled (`AUTH_SECRET` alone
  activates auth). Google OAuth and email magic links register dynamically only
  when configured; Google OAuth refuses account linking unless
  `emailVerified !== null`.
- **First-run bootstrap**: `/[locale]/setup` (`GET/POST /api/setup`) is active
  only while `COUNT(users) === 0` behind `pg_advisory_xact_lock`, returning
  `404` thereafter. Also supported via `ADMIN_EMAIL`/`ADMIN_PASSWORD` env hook
  and `scripts/admin-cli.ts`.
- **Brokerage teams**: `organizations`, `org_members` (`manager`/`agent`/
  `viewer`), `org_invitations`, and `users.active_org_id` (null = solo). Optional
  soft limits live in `usage_counters` and `MAX_TEAM_MEMBERS` /
  `MAX_ACTIVE_LISTINGS` / `MAX_IMPORTS_PER_MONTH`.

## Guardrails

- **Zero-account boot**: `web` and `worker` never throw on missing AI, TTS,
  email, S3, Telegram, WhatsApp, or captcha keys.
- **Video cost guardrails**: Default `VIDEO_ENGINE=slideshow` ($0.00). Optional
  Veo enforces `VEO_DURATION_SECONDS ∈ {4, 6, 8}` (default `6`) and fast/lite
  models only (`packages/media/src/env.ts`).
- **Health probes**: `GET /api/health` is liveness; `GET /api/ready` verifies
  Postgres, Redis, and worker heartbeat (checking messaging health only when an
  external channel is enabled).
