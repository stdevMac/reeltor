# Storage (Local Disk & S3 / R2 / MinIO)

Realtor stores listing photos, enhanced images, rendered MP4 videos, marketing
posters, and voice/messaging attachments behind a unified driver in
`packages/storage-notify/src/storage.ts`.

## Mode 1: Local Disk Storage (Default — $0.00, Zero Accounts)

```env
STORAGE_DRIVER=local
STORAGE_DIR=/data/storage
```

- Mount the **same** Docker volume (`storage_data:/data/storage`) on both
  `reeltor-web` and `reeltor-worker` so photos uploaded to `web` are readable by
  `worker`, and videos rendered by `worker` are served by `web`.
- **Browser uploads (`PUT /api/uploads/[token]`):** Authenticated agents request
  a short-lived HMAC-signed upload URL (`POST /api/upload-url`), backed by a
  `workspace_upload_intents` row enforcing `Content-Type` and max byte size.
  Uploads write atomically via `.tmp` + `rename`.
- **Browser playback (`GET/HEAD /api/media/[...key]`):** Serves files with full
  HTTP `Range` (`206 Partial Content`) support so Safari and Chrome `<video>`
  scrubbing works seamlessly, plus `ETag`, `X-Content-Type-Options: nosniff`,
  and `Content-Security-Policy: default-src 'none'; sandbox`.
- **Private prefixes:** Keys under `wa-media/`, `voice-samples/`, and
  `users/*/marketing/` require a valid HMAC signature and return `403` without
  one.

## Mode 2: S3-Compatible Storage (MinIO, R2, B2, AWS S3, Hetzner)

Switch to S3 when running multiple web replicas, ephemeral PaaS disks (Render,
Railway), or when offloading video bandwidth to a CDN:

```env
STORAGE_DRIVER=s3
S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
S3_BUCKET=reeltor-media
S3_REGION=auto
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
# Optional: direct public CDN/R2 base URL for fast reads
S3_PUBLIC_BASE_URL=https://media.example.com
# Set true for MinIO or Garage path-style URLs
S3_FORCE_PATH_STYLE=false
```

Legacy `R2_*` variable names (`R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`,
`R2_SECRET_ACCESS_KEY`, `R2_PUBLIC_BASE_URL`) remain accepted as aliases.

### Private MinIO / Internal S3 Proxy (`S3_PROXY_UPLOADS=true`)

When your S3/MinIO endpoint is private (for example `http://minio:9000` on
Render/Railway or inside a Docker network):

```env
STORAGE_DRIVER=s3
S3_ENDPOINT=http://minio:9000
S3_BUCKET=reeltor
S3_REGION=us-east-1
S3_ACCESS_KEY_ID=reeltor
S3_SECRET_ACCESS_KEY=<strong-secret>
S3_FORCE_PATH_STYLE=true
S3_PROXY_UPLOADS=true
```

- `S3_PROXY_UPLOADS` automatically defaults to `true` for internal hosts
  (`minio`, `*.internal`, `localhost`).
- Browser uploads stream through `PUT /api/uploads/[token]` directly into your
  private bucket, and reads stream through `GET /api/media/[...key]`. You need
  **zero public bucket domain** and **zero CORS configuration**.

> **MinIO images:** the MinIO project withdrew its public Docker images
> (`minio/minio`, `minio/mc`). To use the bundled `minio` Compose profile on a
> new host, set `MINIO_IMAGE` and `MINIO_MC_IMAGE` to builds you trust. Any other
> S3-compatible server works too, and local disk storage needs none of this.

### Direct Browser Uploads to Public R2 / S3 (`S3_PROXY_UPLOADS=false`)

When using a public bucket (e.g. Cloudflare R2 with `S3_PUBLIC_BASE_URL`),
configure bucket CORS to allow `PUT` and `GET` from your `APP_URL` origin:

```json
[
  {
    "AllowedOrigins": ["https://listings.example.com"],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": ["Content-Type", "Content-Length"],
    "MaxAgeSeconds": 3600
  }
]
```

You can test storage connectivity live anytime from **Settings → Integrations &
Keys → Storage → Test Connection**.
