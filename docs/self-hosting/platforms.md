# Managed Platforms (Render, Railway, Coolify, Dokploy & Cloud-Init)

If you prefer not to manage a raw Linux VPS, Realtor ships ready-to-use
deployment templates for major PaaS and self-hosted control panels. All of them
deploy the same two container images (`reeltor-web` and `reeltor-worker`) with
zero build-time secrets.

## Storage Strategy by Platform

| Platform | Recommended Storage | Why |
| --- | --- | --- |
| **Render** | Your own S3-compatible bucket (R2, B2, AWS S3) + `S3_PROXY_UPLOADS=true` | Render services cannot share a single local disk across `web` and `worker`. |
| **Railway** | Railway Bucket + `S3_PROXY_UPLOADS=true` | Separate `web` and `worker` containers share objects cleanly over internal networking with zero public CORS setup. |
| **Coolify** | Local shared Docker volume (`/data/storage`) or S3/R2 | Single-host Compose mounts one shared volume on both `web` and `worker`. |
| **Dokploy** | Local shared Docker volume (`/data/storage`) or S3/R2 | Same as Coolify. |
| **Cloud-Init VPS** | Local shared Docker volume (`/data/storage`) + Caddy | Full default stack via `deploy/install.sh --yes`. |

---

## Render

The repository root includes a Render Blueprint (`render.yaml`) that provisions:

1. Managed **PostgreSQL 16** database
2. Managed **Key Value** (Redis-compatible) instance
3. **`reeltor-web`** web service with `preDeployCommand` running
   `node --experimental-strip-types /app/db/src/migrate.ts up`
4. **`reeltor-worker`** background worker (`MEDIA_CONCURRENCY=1`)

You bring one S3-compatible bucket. It can stay fully private: uploads and media
are proxied through `reeltor-web`, so no public domain or CORS rule is needed.
Render's internal Key Value URL has no password, so the Blueprint sets
`REDIS_ALLOW_PASSWORDLESS=true`; only use that flag on a private network.

Steps:

1. In Render Dashboard → **New → Blueprint**, connect your fork/repo containing
   `render.yaml`.
2. Render auto-generates `AUTH_SECRET` and `MARKETING_RETENTION_HMAC_KEY`, then
   asks for `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION` (`auto` for R2),
   `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and `APP_URL` (your assigned
   `https://<service>.onrender.com` or custom domain).
3. Open `${APP_URL}/setup` to create your admin account.

---

## Railway

Template files live under `deploy/platforms/railway/`:

1. Create a new Railway project from the repository or template.
2. Attach **PostgreSQL** and **Redis** plugins, plus a **Railway Bucket**.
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
