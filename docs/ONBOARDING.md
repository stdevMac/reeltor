# Developer Onboarding

This guide gets you from a fresh clone of Realtor to running tests, developing
features, and shipping compliant pull requests in about 10 minutes.

## Prerequisites

- **Node.js 22 LTS** (`node -v` >= 22)
- **pnpm 9+** (`corepack enable && corepack prepare pnpm@9.6.0 --activate`)
- **Docker** with Compose plugin (for local PostgreSQL 16 and Redis 7)
- **FFmpeg** (optional, required only to render local Ken-Burns videos: `brew install ffmpeg` or `apt install ffmpeg`)
- **shellcheck** (optional, required when editing `.sh` scripts)

## 1. Boot Local Services & Database

```sh
cp .env.example .env
docker compose up -d postgres redis mailpit
pnpm install
pnpm -F @reeltor/db exec tsx src/migrate.ts up
```

`pnpm dev`, `pnpm worker`, the migration runner and the admin CLI all read the
root `.env`; variables already exported in your shell take precedence. (Plain
`docker compose up -d` also starts web and worker in containers on port 3000.)

Verify Postgres has applied `0001_init.sql`:

```sh
pnpm -F @reeltor/db exec tsx src/migrate.ts status
```

## 2. Run Web & Worker

Open two terminals:

```sh
# Terminal 1 — Next.js web app on http://localhost:3000
pnpm dev

# Terminal 2 — Consolidated BullMQ worker (media, imports, notifications + messaging)
pnpm worker
```

On first visit to `http://localhost:3000`, Realtor detects `COUNT(users) === 0`
and guides you through the 4-step **`/setup`** wizard to create your initial
admin account and choose branding/integration defaults.

Alternatively, create an admin from the CLI:

```sh
printf '%s' 'ChangeMeToAStrongPassphrase123!' | \
  pnpm exec tsx scripts/admin-cli.ts create \
    --email admin@localhost --name "Local Admin" --role admin --password-stdin
```

## 3. Repository Tour

Read these files first (under 15 minutes total):

1. [docs/CODEMAPS/architecture.md](CODEMAPS/architecture.md) — 2 apps, 10 packages, 3 queues.
2. [docs/CODEMAPS/data.md](CODEMAPS/data.md) — Drizzle schema, genesis `0001_init.sql`, `instance_settings`, `usage_counters`.
3. [docs/CODEMAPS/backend.md](CODEMAPS/backend.md) — REST routes, upload/media proxy, worker jobs.
4. [docs/CODEMAPS/frontend.md](CODEMAPS/frontend.md) — App Router pages, storefront root logic, Settings Hub.
5. [docs/adr/README.md](adr/README.md) — Why the system is shaped this way.

## 4. Key Workspace Map

| Workspace | What lives here |
| --- | --- |
| `apps/web` | Next.js 15 App Router UI, `/setup`, `/app/*` dashboard, `/api/*` REST routes |
| `apps/worker` | Consolidated BullMQ worker (`media`, `imports`, `notifications`), scheduler, and embedded messaging engine |
| `packages/db` | Drizzle schema (`src/schema.ts`), SQL migration runner (`src/migrate.ts`), `scrypt` passwords, AES-256-GCM `settings-store.ts`, `usage_counters` |
| `packages/storage-notify` | `local` and `s3` storage drivers, HMAC upload tokens, Range media streaming, `EmailTransport` (`log`/`smtp`/`resend`) |
| `packages/media` | FFmpeg Ken-Burns renderer, Satori overlays/posters, Sharp auto-enhance, optional Veo/fal/TTS, bundled OFL fonts and CC0 music |
| `packages/scrapers` | SSRF-safe Rung-0 HTTP fetch, Schema.org JSON-LD, paste-text parser, portal parsers |
| `packages/messaging` | Channel transports (`web`, `telegram`, `meta-cloud`, `evolution`) and webhook bus |
| `packages/conversation` | Unified `OpenAiCompatibleClient`, STT helper, prompt builder, no-model fallback |
| `packages/agent` | Agent tool loop, guardrails, personas, playbooks |
| `packages/listings` | Listing domain logic, geocoding, matching, feeds, slugs |
| `packages/scheduling` | DST-safe slot math (`luxon`), conflict-proof viewing bookings, `.ics` & Google Calendar |
| `packages/i18n` | `en`, `es-AR`, `pt-BR` message bundles (parameterized with `{brand}`) |

## 5. Testing & Quality Gates

Always run tests with the CI timezone (`America/Argentina/Buenos_Aires`) so
DST/scheduling tests match CI:

```sh
TZ=America/Argentina/Buenos_Aires pnpm test
pnpm lint
pnpm typecheck
pnpm -F web build
bash scripts/licenses/check.sh
bash scripts/check-hardcoded-domain.sh --release
```

To run tests for a single package during development:

```sh
pnpm -F @reeltor/db test
pnpm -F @reeltor/media test
pnpm -F web test
```

## 6. Common Gotchas

- **Database migrations:** Add numbered `.sql` files in `packages/db/migrations/`
  and mirror them in `packages/db/src/schema.ts`. Never use `db:generate` or
  `db:push` for production changes (`btree_gist` + `EXCLUDE` constraints and
  triggers are hand-written SQL).
- **Runtime settings vs. build time:** Never read deployment-specific secrets or
  URLs via client-inlined `process.env.NEXT_PUBLIC_*`. Add new settings to
  `SETTINGS_CATALOG` in `packages/db/src/settings-store.ts` so they work in both
  `.env` and the browser Integrations Hub without rebuilding images.
- **Locale parity:** Adding a UI string requires adding the key to `en`, `es-AR`,
  and `pt-BR` in `packages/i18n` and using `{brand}` instead of a hardcoded brand
  name.
