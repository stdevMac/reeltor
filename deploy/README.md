# Self-Hosting Realtor (`deploy/`)

This directory is the complete self-host bundle for running Realtor on any
Linux server (2 GB RAM VPS, ~$4–6/month) or locally with Docker Compose v2.

Only **2 application images** are used:

| Image | Role |
|---|---|
| `ghcr.io/stdevmac/reeltor-web` | Next.js 15 standalone storefront, dashboard, APIs, `/api/media/*`, `/api/uploads/*` |
| `ghcr.io/stdevmac/reeltor-worker` | Consolidated BullMQ worker (FFmpeg Ken-Burns/AI video, scrapers, cron, messaging) + one-shot `migrate` / `demo:seed` / `admin-cli` |

PostgreSQL 16 and Redis 7 (64 MB cap, password-authenticated) run on an
`internal: true` Docker network with zero host ports exposed. Caddy 2 is the
sole public ingress on `:80` and `:443`.

## Quick Start

### Production VPS (auto-HTTPS via Let's Encrypt)

```bash
curl -fsSL https://github.com/stdevMac/reeltor/releases/latest/download/install.sh -o install.sh
less install.sh
bash install.sh --domain listings.example.com --admin-email you@example.com
```

### Local Trial (zero external accounts)

From a git checkout:

```bash
./deploy/install.sh --domain localhost --admin-email admin@localhost --demo --build --yes
```

`install.sh` generates strong secrets into `chmod 600 deploy/.env`, starts the
stack, applies the SQL migrations via the one-shot `migrate` container, verifies
`/api/health` and `/api/ready`, removes the generated `ADMIN_PASSWORD` from
`.env` after first boot, and prints your one-time sign-in credentials.

## Optional Compose Profiles

Enable profiles via `COMPOSE_PROFILES` in `.env` or `--profile <name>` in
`install.sh`:

| Profile | Service | Purpose |
|---|---|---|
| `backup` *(default)* | `backup` | Daily `pg_dump -Fc` + `/data/storage` tarball in `./backups` with 7d/4w/6m retention & `.status` healthcheck |
| `backup-offsite` | `backup-offsite` | Scheduled `rclone` sync from `./backups` to any off-site remote (`./rclone/rclone.conf`) |
| `restore` | `restore` | Verified atomic restore of Postgres + `/data/storage` |
| `minio` | `minio`, `minio-init` | Local S3-compatible object storage with automatic private bucket creation. Needs `MINIO_IMAGE` and `MINIO_MC_IMAGE`, because MinIO no longer publishes public images |
| `whatsapp-qr` | `evolution` | Optional Apache-2.0 Evolution API sidecar for QR-code WhatsApp sessions |
| `local-tts` | `kokoro-tts` | Optional Apache-2.0 Kokoro-FastAPI CPU TTS (`TTS_PROVIDER=openai`, `TTS_BASE_URL=http://kokoro-tts:8880/v1`) |

## Backups & Restore

Take a manual backup immediately:

```bash
docker compose --profile backup run --rm backup once
```

Restore a backup set (verifies `SHA256SUMS`, restores to a temp DB, stages
storage, and swaps atomically):

```bash
docker compose stop web worker   # plus `evolution` (whatsapp-qr) and `minio`, if enabled
docker compose --profile restore run --rm restore latest --yes
docker compose up -d
```

## Upgrades

Re-run `./install.sh --version X.Y.Z` (or `./deploy/install.sh --build` from a
git checkout). When an existing Postgres volume is detected, `install.sh` takes
a pre-upgrade backup before starting the new images and running migrations.

Your `.env` is kept. Only the settings you pass as flags change (`--domain`,
`--admin-email`, `--acme-email`, `--http-port`, `--https-port`, `--profile`), and
the previous file is saved next to it as `.env.bak-<time>`, which holds the same
secrets. `--force` also generates any core secret that is missing, except
`POSTGRES_PASSWORD` when a database already exists: copy that one back yourself.

## Admin CLI

Reset a password or mint an invite code without restarting containers:

```bash
# Reset an admin password (reads password from stdin)
printf '%s\n' 'your-new-strong-passphrase' | \
  docker compose exec -T worker node_modules/.bin/tsx scripts/admin-cli.ts \
  reset-password --email admin@example.com --password-stdin

# Create a registration invite code
docker compose exec -T worker node_modules/.bin/tsx scripts/admin-cli.ts \
  invite --email teammate@example.com
```

## Cloudflare Proxy (`EDGE=cloudflare`)

Set `EDGE=cloudflare` in `.env` and configure Cloudflare SSL/TLS mode to
**Full (strict)**. Caddy uses `Caddyfile.cloudflare` with the checked-in
`cloudflare-cidrs.caddy` ranges so `CF-Connecting-IP` is only trusted from
Cloudflare edge peers.

## 1-Click Cloud & PaaS Platforms

See [`platforms/README.md`](platforms/README.md) for Render (`render.yaml`),
Railway, Coolify, Dokploy, and Hetzner / DigitalOcean `cloud-init`.
