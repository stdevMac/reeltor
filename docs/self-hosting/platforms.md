# Managed Platforms (Render, Railway, Coolify, Dokploy & Cloud-Init)

If you prefer not to manage a raw Linux VPS, Realtor ships ready-to-use
deployment templates for major PaaS and self-hosted control panels. All of them
deploy the same two container images (`reeltor-web` and `reeltor-worker`) with
zero build-time secrets.

## Storage Strategy by Platform

| Platform | Recommended Storage | Why |
| --- | --- | --- |
| **Render** | Private MinIO (`pserv`) + `S3_PROXY_UPLOADS=true` (or R2/S3) | Render services cannot share a single local disk across `web` and `worker`. |
| **Railway** | Railway Bucket or private MinIO + `S3_PROXY_UPLOADS=true` | Separate `web` and `worker` containers share objects cleanly over internal networking with zero public CORS setup. |
| **Coolify** | Local shared Docker volume (`/data/storage`) or S3/R2 | Single-host Compose mounts one shared volume on both `web` and `worker`. |
| **Dokploy** | Local shared Docker volume (`/data/storage`) or S3/R2 | Same as Coolify. |
| **Cloud-Init VPS** | Local shared Docker volume (`/data/storage`) + Caddy | Full default stack via `deploy/install.sh --yes`. |

---

## Render

The repository root includes a Render Blueprint (`render.yaml`) that provisions:

1. Managed **PostgreSQL 16** database
2. Managed **Key Value** (Redis-compatible) instance
3. Private **MinIO** (`pserv`) with a persistent disk (`S3_FORCE_PATH_STYLE=true`,
   `S3_PROXY_UPLOADS=true`) — zero external S3 account required
4. **`reeltor-web`** web service with `preDeployCommand` running
   `node --experimental-strip-types /app/db/src/migrate.ts up`
5. **`reeltor-worker`** background worker (`MEDIA_CONCURRENCY=1`)

Steps:

1. In Render Dashboard → **New → Blueprint**, connect your fork/repo containing
   `render.yaml`.
2. Render auto-generates `AUTH_SECRET`, `MARKETING_RETENTION_HMAC_KEY`, and
   MinIO credentials. Set `APP_URL` to your assigned `https://<service>.onrender.com`
   (or custom domain).
3. Open `${APP_URL}/setup` to create your admin account.

---

## Railway

Template files live under `deploy/platforms/railway/`:

1. Create a new Railway project from the repository or template.
2. Attach **PostgreSQL** and **Redis** plugins, plus a **Railway Bucket** (or
   internal MinIO service).
3. Configure `DATABASE_URL`, `REDIS_URL`, `AUTH_SECRET`, `APP_URL`, and
   `STORAGE_DRIVER=s3` with `S3_PROXY_UPLOADS=true` on both `web` and `worker`.
4. Set `web`'s release/start pre-step to run
   `node --experimental-strip-types /app/db/src/migrate.ts up` (matches
   `deploy/platforms/railway/railway.json`).

---

## Coolify

Compose template lives at `deploy/platforms/coolify/docker-compose.yml`:

1. Create a **Docker Compose** resource in Coolify pointing at that file.
2. Coolify generates `SERVICE_PASSWORD_*` / `AUTH_SECRET` values automatically
   and terminates HTTPS via Traefik/Caddy.
3. Both `web` and `worker` mount the shared `reeltor-storage:/data/storage` volume,
   so `STORAGE_DRIVER=local` works out of the box.

---

## Dokploy

Compose template lives under `deploy/platforms/dokploy/`:

1. Create a **Compose** service in Dokploy and import the template.
2. Bind your domain to the `web` service on port `3000` with HTTPS enabled and
   set `APP_URL=https://your-domain.example`.
3. Deploy and visit `/setup`.

---

## Cloud-Init VPS (Hetzner, DigitalOcean, Linode, Vultr)

Paste `deploy/platforms/cloud-init/user-data.yaml` into your cloud provider's
**User Data** field when launching an Ubuntu 24.04 server (2 GB RAM / 2 vCPU,
~$4–6/month). It installs Docker Engine, configures UFW (`22`, `80`, `443`), and
runs `deploy/install.sh --yes` automatically.
