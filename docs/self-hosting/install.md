# Installing Realtor

## Minimum Server Requirements

| Resource | Minimum (Solo / Small Brokerage) | Recommended (Active Video & Scraping) |
| --- | --- | --- |
| **RAM** | 2 GB (plus 1–2 GB swap) | 4 GB |
| **CPU** | 2 vCPU (`amd64` or `arm64`) | 2–4 vCPU |
| **Disk** | 20 GB SSD | 40+ GB SSD (local photos, videos, backups) |
| **OS** | Ubuntu 22.04/24.04, Debian 12, or any Linux with Docker Engine + Compose v2 | Same |
| **Network** | Public IPv4/IPv6 with ports `80` and `443` reachable | Same |

Realtor idles around **~500 MB RAM** and peaks near **~1.1 GB** during local
FFmpeg Ken-Burns video renders (`MEDIA_CONCURRENCY=1`).

## 1. DNS & Firewall

Point an `A` (and optional `AAAA`) record for your domain (for example
`listings.example.com`) at your server's IP address, and open only SSH + HTTP +
HTTPS:

```sh
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

## 2. One-Command Production Install

From a release bundle or repository checkout, inspect and run `deploy/install.sh`:

```sh
./deploy/install.sh
```

Interactive prompts ask for:

- Your public domain (e.g. `listings.example.com`) or `localhost` for a local trial
- Initial admin email (required — bootstraps the first admin user and prints a one-time password; to use the browser `/setup` wizard instead, deploy via manual Docker Compose without `ADMIN_EMAIL`)
- Whether to seed demo listings and sample leads (`--demo`)

What the installer does:

1. Generates strong random secrets (`AUTH_SECRET`, `POSTGRES_PASSWORD`,
   `REDIS_PASSWORD`, `MARKETING_RETENTION_HMAC_KEY`, one-time `ADMIN_PASSWORD`,
   plus optional profile keys for MinIO/Evolution) into a `chmod 600 .env` file.
   (`STORAGE_SIGNING_SECRET` derives automatically from `AUTH_SECRET` unless set.)
2. Pulls (or builds with `--build`) the two container images (`reeltor-web` and
   `reeltor-worker`) plus upstream `postgres:16-alpine`, `redis:7-alpine`, and
   `caddy:2-alpine`.
3. Runs the one-shot SQL migration (`packages/db/src/migrate.ts up`).
4. Boots the stack behind Caddy with automatic Let's Encrypt HTTPS.
5. Strips any one-time generated `ADMIN_PASSWORD` from `.env` after bootstrap
   and prints your login URL.

### Non-Interactive / Headless Install

```sh
./deploy/install.sh \
  --domain listings.example.com \
  --admin-email admin@example.com \
  --yes
```

Pass `--dry-run` to preview generated configuration without starting containers.

## 3. Local Trial on Your Laptop (`--demo`)

Try the full production stack locally with zero accounts and seeded demo data:

```sh
./deploy/install.sh --domain localhost --admin-email admin@localhost --demo --build
```

Caddy serves `https://localhost` using its local internal CA. Verify health:

```sh
curl -sk https://localhost/api/health
curl -sk https://localhost/api/ready
```

## 4. First-Run Setup Wizard (`/setup`)

If you boot the stack without `ADMIN_EMAIL`/`ADMIN_PASSWORD`, visiting `/`
automatically redirects to **`/setup`**.

The 4-step wizard lets you:

1. Create the initial platform administrator (`scrypt` password ≥ 12 chars).
2. Set runtime branding (`PRODUCT_NAME`, `APP_URL`) and signup policy
   (`REGISTRATION_MODE=invite|open|closed`).
3. Confirm `$0.00` built-in defaults (local storage, FFmpeg Ken-Burns videos,
   built-in 2-way Web Chat, log email).
4. Optionally connect AI, email, or messaging integrations (skippable—you can
   configure any of them later in **Settings → Integrations & Keys**).

Once the first user exists, `/setup` and `/api/setup` permanently return HTTP
`404`.

## 5. Manual Docker Compose Install

If you prefer not to use `install.sh`:

1. Copy `deploy/.env.example` into `deploy/.env` and lock down permissions:
   ```sh
   cd deploy
   cp .env.example .env && chmod 600 .env
   ```
2. Set `DOMAIN` (e.g. `listings.example.com`), `POSTGRES_PASSWORD`,
   `REDIS_PASSWORD`, `AUTH_SECRET` (`openssl rand -base64 48`), and
   `MARKETING_RETENTION_HMAC_KEY` (`openssl rand -base64 48`). Leave
   `ADMIN_EMAIL` and `ADMIN_PASSWORD` blank if you want to create the first
   admin through the browser `/setup` wizard.
3. Run migrations and start services from `deploy/`:
   ```sh
   docker compose run --rm migrate
   docker compose up -d
   ```

Next: review [configuration.md](configuration.md) and [security.md](security.md).
