# Realtor

[![CI](https://github.com/stdevMac/reeltor/actions/workflows/ci.yml/badge.svg)](https://github.com/stdevMac/reeltor/actions/workflows/ci.yml)
[![CodeQL](https://github.com/stdevMac/reeltor/actions/workflows/codeql.yml/badge.svg)](https://github.com/stdevMac/reeltor/actions/workflows/codeql.yml)
[![Release](https://img.shields.io/github/v/release/stdevMac/reeltor?sort=semver)](https://github.com/stdevMac/reeltor/releases/latest)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](package.json)
[![Default Cost $0](https://img.shields.io/badge/default%20stack-%240.00-10B981.svg)](#features-000-default-stack)

**Realtor** is an open-source, self-hostable real-estate operating platform for
independent agents and brokerages. Capture listings by hand, paste text, or
import from property URLs; auto-enhance photos; render vertical, square, and
landscape listing videos locally with FFmpeg Ken-Burns motion, Satori overlays,
and CC0 music; generate branded social posters; publish a fast agent
storefront; qualify buyers via built-in 2-way Web Chat, Telegram, or WhatsApp;
and book conflict-free property viewings.

It boots with **zero third-party accounts** and **zero per-listing AI costs**
by default on a single **$4–6/month 2 GB VPS** (~500 MB idle RAM), while letting
you plug in any OpenAI-compatible LLM (Ollama, Gemini free tier, Groq,
OpenRouter, OpenAI), AI video/TTS providers, S3 storage, or SMTP/Resend email
directly from the browser settings UI.

> **Live Demo, Managed Hosting & Done-For-You Setup:** Try the platform now on
> the **[public live demo](https://demo.tryrealtor.app/)** (no signup required,
> reset nightly). Want Realtor live on your domain without managing a server?
> Request **[Done-For-You Setup or Managed Hosting](https://tryrealtor.app/deploy/)**,
> or visit the **[project site](https://tryrealtor.app/)**.

---

## Screenshots

Captured from a live local `--demo` deployment (click any screenshot to view full resolution):

<table>
<tr>
<td width="50%" valign="top"><a href="docs/screenshots/storefront.webp"><img src="docs/screenshots/storefront.webp" alt="Agent public storefront showing active listings, map, and viewing booking CTA"></a><br><sub><b>Public Storefront.</b> Served directly at <code>/</code> when one primary agent is published, with SEO metadata, map, and instant booking.</sub></td>
<td width="50%" valign="top"><a href="docs/screenshots/dashboard.webp"><img src="docs/screenshots/dashboard.webp" alt="Agent dashboard with listings overview, leads CRM, and upcoming viewings"></a><br><sub><b>Agent Dashboard.</b> Listings, lead pipeline, viewing calendar, and brokerage workspace controls.</sub></td>
</tr>
<tr>
<td width="50%" valign="top"><a href="docs/screenshots/video-studio.webp"><img src="docs/screenshots/video-studio.webp" alt="Listing video studio rendering 9:16, 1:1, and 16:9 Ken-Burns videos with overlays and CC0 music"></a><br><sub><b>Video &amp; Marketing Studio.</b> 3-aspect FFmpeg Ken-Burns videos, Satori overlays, closing QR cards, and social posters at $0.00.</sub></td>
<td width="50%" valign="top"><a href="docs/screenshots/inbox.webp"><img src="docs/screenshots/inbox.webp" alt="Unified buyer inbox with 2-way web chat, Telegram, and WhatsApp conversations"></a><br><sub><b>Unified Buyer Inbox.</b> Live 2-way Web Chat out of the box, plus optional Telegram Bot and WhatsApp transports.</sub></td>
</tr>
</table>

---

## Features ($0.00 Default Stack)

Every core workflow works out of the box with **$0.00 variable cost** and **0
required SaaS accounts**. Paid or local AI providers are strictly optional
upgrades configurable in **Settings → Integrations & Keys**:

| Area | $0.00 Built-In Default | Optional Upgrades |
| --- | --- | --- |
| **Authentication & Admin** | Native email + password (`scrypt`), 4-step `/setup` wizard, invite codes (`REGISTRATION_MODE=invite\|open\|closed`), CLI admin tool | Google OAuth, Email Magic Links |
| **Listing Capture & Import** | Manual entry, Schema.org JSON-LD + direct SSRF-safe HTTP URL scraper, **Paste Listing Text** regex/structured parser | LLM-assisted extraction, Firecrawl / ScrapingBee / optional Chromium |
| **Photo Enhancement** | Local Sharp `auto_enhance` (EXIF orient, contrast, warm tone, unsharp mask) | Generative AI presets (`declutter`, `sky_replace`, `virtual_stage`) via `LLM_IMAGE_MODEL` |
| **Listing Videos** | Local **FFmpeg Ken-Burns** (`VIDEO_ENGINE=slideshow`) in `9:16`, `1:1`, `16:9` + WhatsApp cut, Satori overlays, QR closing card, CC0 music | OpenRouter (`google/veo-3.1-lite`, `google/veo-3.1-fast`), fal.ai Wan/Kling, Google Veo |
| **Voiceover & TTS** | Music-only (`TTS_PROVIDER=none`) | Local Kokoro-FastAPI / Piper (`--profile local-tts`), OpenAI TTS, ElevenLabs |
| **Social Marketing Posters** | Synchronous Satori + Sharp `1:1` and `9:16` branded posters with localized template copy | AI caption/hashtag generation via `LLM_BASE_URL` |
| **Buyer Messaging** | Built-in **2-way Web Chat** on every listing page (zero external accounts) | **Telegram Bot** (free, works on `localhost` via polling), **Meta WhatsApp Cloud API** (1,000 free service replies/mo), optional Evolution API QR sidecar (`--profile whatsapp-qr`) |
| **AI Buyer Assistant & STT** | Honest no-model fallback (answers factual listing details + shows viewing/contact card) | Local **Ollama** / vLLM / LiteLLM, Gemini AI Studio free tier, Groq free tier, OpenRouter, OpenAI; local Speaches / Groq Whisper STT |
| **Viewings & Calendar** | DST-safe availability windows, conflict-proof Postgres `EXCLUDE` booking holds, live `.ics` calendar feed | 2-way Google Calendar OAuth sync |
| **Storage & Media** | Local disk (`/data/storage`) + same-origin Range-capable `/api/media/*` & HMAC-signed `/api/uploads/*` proxy | Any S3-compatible bucket (MinIO, Cloudflare R2, Backblaze B2, AWS S3, Hetzner Object Storage) |
| **Email & Spam Shield** | Structured stdout `log` transport + honeypot + rate limits + self-hosted **ALTCHA** PoW | Any SMTP server (`nodemailer`), Resend API, Cloudflare Turnstile |
| **Brokerage Teams & i18n** | Multi-member organizations, RBAC (`manager`/`agent`/`viewer`), optional monthly quotas, `en` / `es-AR` / `pt-BR` locales, runtime white-labeling | `SETTINGS_LOCK_ENV=true` for GitOps deployments |

---

## Architecture

Only **2 container images** (`reeltor-web` and `reeltor-worker`) backed by
PostgreSQL 16 and Redis 7, behind Caddy for automatic HTTPS:

```mermaid
flowchart LR
    Internet["Buyers & Agents"] --> Caddy["Caddy 2 (Auto-HTTPS / Local CA)\nSingle Public Ingress :80 :443"]
    Caddy --> Web["reeltor-web (Next.js 15 :3000)\nStorefront · /setup · Dashboard\n/api/media/* · /api/uploads/* · Webhooks"]
    Web --> PG[("PostgreSQL 16\nbtree_gist + pg_trgm\nAES-256-GCM instance_settings")]
    Web --> Redis[("Redis 7\n3 Queues · Rate Limits · Pub/Sub")]
    Web <--> Vol[("Shared Storage\n/data/storage (VPS)\nor S3 / R2 / MinIO (PaaS)")]
    Redis --> Worker["reeltor-worker\nmedia · imports · notifications\nFFmpeg Ken-Burns · Scrapers · Messaging"]
    Worker --> PG
    Worker <--> Vol
    Worker -. "optional" .-> Evo["Evolution API sidecar\n(--profile whatsapp-qr)"]
    Worker -. "optional" .-> Kokoro["Kokoro-FastAPI TTS\n(--profile local-tts)"]
    Backup["Backup sidecar\n(--profile backup)"] -.-> PG
    Backup -.-> Vol
```

See [docs/CODEMAPS/architecture.md](docs/CODEMAPS/architecture.md) and
[docs/adr/](docs/adr/README.md) for the architectural decisions behind this
topology.

---

## Quick Start

### 1. Install on a Linux VPS (Recommended, < 2 minutes)

Requirements: a Linux server (2 GB RAM / 2 vCPU recommended) with Docker Engine
and the Docker Compose plugin, and a domain pointing at its IP.

Download, inspect, and run the release installer:

```sh
curl -fsSLO https://github.com/stdevMac/reeltor/releases/latest/download/install.sh && less install.sh && bash install.sh
```

(Or from a cloned checkout, run `./deploy/install.sh`.)

The installer verifies release checksums (and cosign signatures when installed),
generates cryptographically strong secrets into a `0600` `.env`, configures
Caddy automatic HTTPS, runs database migrations, starts the stack, and prints
your one-time admin login. Full installer reference:
[docs/self-hosting/install.md](docs/self-hosting/install.md).

### 2. Local Trial with Demo Data (`localhost`, zero accounts)

Try the full production container stack locally on your laptop with seeded demo
listings, agents, and leads:

```sh
./deploy/install.sh --domain localhost --admin-email admin@localhost --demo --build
```

Then open `https://localhost` and sign in with `admin@localhost` and the
one-time password printed by `install.sh`.

### Where Things Live

| Path | Surface |
| --- | --- |
| `/` | Public agent storefront (or multi-agent directory when multiple agents are published) |
| `/setup` | 4-step browser First-Run Setup Wizard (only open when 0 users exist; returns `404` thereafter) |
| `/app` | Agent dashboard — listings, hot leads, viewing calendar, and brokerage controls |
| `/app/inbox` | Unified buyer inbox (built-in 2-way Web Chat, Telegram Bot, and WhatsApp) |
| `/app/videos` | Listing video & marketing studio (`9:16`, `1:1`, `16:9` Ken-Burns renders + posters) |
| `/app/settings/integrations` | Encrypted runtime settings hub (AI, storage, email, messaging, white-label branding) |
| `/api/health` | Liveness probe (`200 OK`) |
| `/api/ready` | Readiness probe (PostgreSQL, Redis, worker heartbeat, and enabled messaging transports) |
| `/api/instance` | Effective non-secret runtime configuration and capability flags |

### 3. One-Click PaaS & Cloud Deploys

| Platform | Deploy Method | Guide |
| --- | --- | --- |
| **Render** | Blueprint `render.yaml` at repo root (Postgres + Key Value + private MinIO + web + worker) | [docs/self-hosting/platforms.md](docs/self-hosting/platforms.md#render) |
| **Railway** | Template under `deploy/platforms/railway/` with `S3_PROXY_UPLOADS=true` | [docs/self-hosting/platforms.md](docs/self-hosting/platforms.md#railway) |
| **Coolify** | Compose stack under `deploy/platforms/coolify/` with shared storage volume | [docs/self-hosting/platforms.md](docs/self-hosting/platforms.md#coolify) |
| **Dokploy** | Compose stack under `deploy/platforms/dokploy/` | [docs/self-hosting/platforms.md](docs/self-hosting/platforms.md#dokploy) |
| **Hetzner / DigitalOcean / Linode** | Cloud-init bootstrap under `deploy/platforms/cloud-init/user-data.yaml` | [docs/self-hosting/platforms.md](docs/self-hosting/platforms.md#cloud-init-vps) |

---

## Configuration

Realtor requires only **3 bootstrap variables** (`DATABASE_URL`, `REDIS_URL`,
`AUTH_SECRET`) to start. Every other integration—AI models, S3 storage, SMTP /
Resend email, Telegram Bot, WhatsApp Cloud API, Evolution API, Google Calendar,
and white-label branding—can be configured either in `.env` or live in the
browser at **Settings → Integrations & Keys** (encrypted at rest in PostgreSQL
with AES-256-GCM and hot-reloaded across `web` and `worker` via Redis pub/sub).

Read the self-hosting operator manual in [docs/self-hosting/](docs/self-hosting/README.md):

- [Install & Quick Start](docs/self-hosting/install.md)
- [Configuration Reference](docs/self-hosting/configuration.md)
- [Admin, Auth & Registration Modes](docs/self-hosting/admin.md)
- [Storage (Local Disk & S3 / R2 / MinIO)](docs/self-hosting/storage.md)
- [Email (Log, SMTP, Resend)](docs/self-hosting/email.md)
- [AI Providers & Local Models (Ollama, Gemini, Groq, OpenRouter)](docs/self-hosting/ai.md)
- [Video Engine, Photo Touch-Up & TTS](docs/self-hosting/media.md)
- [Messaging (Web Chat, Telegram, Meta Cloud API, Evolution QR)](docs/self-hosting/messaging.md)
- [Backups & Restore Drills](docs/self-hosting/backups.md)
- [Upgrades & Rollbacks](docs/self-hosting/upgrades.md)
- [Reverse Proxies (Caddy, Cloudflare, Nginx)](docs/self-hosting/reverse-proxies.md)
- [Security Hardening](docs/self-hosting/security.md)
- [Managed Platforms (Render, Railway, Coolify, Dokploy)](docs/self-hosting/platforms.md)
- [Troubleshooting](docs/self-hosting/troubleshooting.md)

A running instance exposes its effective non-secret runtime configuration at
`GET /api/instance`, liveness at `GET /api/health`, and worker readiness at
`GET /api/ready`.

---

## Local Development

Requirements: Node.js `>= 22`, `pnpm >= 9`, Docker (for PostgreSQL 16 + Redis 7),
and local `ffmpeg` (optional, for video rendering).

```sh
# 1. Start local Postgres 16 + Redis 7 (and optional Mailpit).
#    `docker compose up -d` without names also runs web + worker in containers.
cp .env.example .env
docker compose up -d postgres redis mailpit

# 2. Install workspace dependencies and apply the SQL migrations
pnpm install
pnpm -F @reeltor/db exec tsx src/migrate.ts up

# 3. Start web (:3000) and worker in separate terminals
pnpm dev
pnpm worker
```

Common verification commands:

```sh
pnpm lint                                               # ESLint across workspaces
pnpm typecheck                                          # TypeScript checks
TZ=America/Argentina/Buenos_Aires pnpm test             # Full Vitest suite
pnpm -F web build                                       # Production Next.js build
bash scripts/licenses/check.sh                          # Apache-2.0 & dependency licence gate
bash scripts/check-hardcoded-domain.sh --release        # Leak & brand hygiene check
```

Start with [docs/ONBOARDING.md](docs/ONBOARDING.md), [AGENTS.md](AGENTS.md), and
[docs/CODEMAPS/architecture.md](docs/CODEMAPS/architecture.md) to orient in the
monorepo.

---

## License & Trademarks

Realtor is open-source software licensed under the **[Apache License, Version
2.0](LICENSE)**.

- Third-party attributions, source pointers for weak-copyleft components
  (`satori` MPL-2.0, `@img/sharp-libvips-*` LGPL-3.0-or-later, `caniuse-lite`
  CC-BY-4.0), SIL OFL 1.1 fonts, CC0-1.0 music tracks, and the Alpine worker
  `ffmpeg` OS binary notice are documented in [NOTICE](NOTICE) and
  [docs/licensing/THIRD_PARTY_LICENSES.md](docs/licensing/THIRD_PARTY_LICENSES.md).
- Verbatim copyleft reference texts live in [LICENSES/](LICENSES/).
- **"Realtor"** and its bundled icons/wordmarks are project trademarks not
  granted by the Apache-2.0 code licence; self-hosting and runtime
  white-labeling (`PRODUCT_NAME`, `LOGO_URL`) are explicitly encouraged. See
  [TRADEMARKS.md](TRADEMARKS.md).

---

## Status

Realtor is open-source, community-maintained software under Apache-2.0, offered
as-is with no commercial SLA. Release artifacts, multi-arch GHCR images, and
migrations are tested in CI on every tagged release.

---

## Security & Contributing

- **Security vulnerabilities:** Please report privately—never in a public
  issue. See [SECURITY.md](SECURITY.md).
- **Support & Questions:** See [SUPPORT.md](SUPPORT.md).
- **Contributing:** Pull requests, bug reports, locale improvements, and
  provider adapters are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and our
  [Code of Conduct](CODE_OF_CONDUCT.md).
