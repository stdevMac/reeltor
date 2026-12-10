# 0003. Use Local Disk Default Storage and Same-Origin Media/Upload Proxies

- Status: Accepted
- Date: 2026-11-27

## Context

Previously, listing photos and videos required a Cloudflare R2 account, a
publicly bound custom media domain (`R2_PUBLIC_BASE_URL`), and manually applied
bucket CORS rules before a single photo upload could work in the browser. On
PaaS platforms (Render, Railway), exposing a separate public MinIO endpoint with
HTTPS and CORS is painful and error-prone.

## Decision

We implement a unified storage abstraction in `@reeltor/storage-notify`
(`STORAGE_DRIVER=local|s3`, defaulting to `local` at `/data/storage`) backed by
two production-hardened same-origin proxy endpoints in `apps/web`:

1. **`GET/HEAD /api/media/[...key]`**: Traversal-safe streaming proxy with full
   HTTP `Range` (`206 Partial Content`) support for browser `<video>` scrubbing,
   immutable `ETag`/`Cache-Control`, `X-Content-Type-Options: nosniff`, and
   `Content-Security-Policy: default-src 'none'; sandbox`. Private key prefixes
   (`wa-media/`, `voice-samples/`, `users/*/marketing/`) require valid HMAC
   signatures.
2. **`PUT /api/uploads/[token]`**: Validates an HMAC-signed upload token paired
   with an active `workspace_upload_intents` row, enforces allowed
   `Content-Type` and streaming byte caps (aborting with `413` on overflow), and
   writes atomically via `.tmp` + `rename` (for `local`) or streams straight
   into S3/MinIO when `S3_PROXY_UPLOADS=true` (auto-enabled for private internal
   endpoints such as `http://minio:9000` or `*.railway.internal`).
3. **Generic S3 configuration with R2 aliases**: `S3_ENDPOINT`, `S3_BUCKET`,
   `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`,
   `S3_PUBLIC_BASE_URL`, `S3_FORCE_PATH_STYLE`, and `S3_PROXY_UPLOADS` (with
   `R2_*` backward-compatible aliases) support MinIO, Garage, Cloudflare R2,
   Backblaze B2, AWS S3, and Hetzner Object Storage.

## Consequences

- **Easier:** Zero external storage accounts needed on single-node VPS /
  Coolify / Dokploy installs (just mount one shared Docker volume at
  `/data/storage` on `web` and `worker`). Private MinIO on Render/Railway needs
  zero public bucket domain and zero CORS configuration.
- **Harder:** High-traffic multi-replica web deployments should switch to
  `STORAGE_DRIVER=s3` with `S3_PUBLIC_BASE_URL` (CDN/R2) so media bytes bypass
  the Node.js web server.
- **Accepted:** Server-side renderers (Satori OG cards, vision helpers) read
  buffers directly via `getObjectBuffer()` rather than looping back over HTTP.
