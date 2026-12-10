# Deploy Realtor on Railway

Deploy Realtor on Railway with **zero external accounts** using private
networking (`*.railway.internal`) and `S3_PROXY_UPLOADS=true` (so uploads and
media stream cleanly through `reeltor-web` with zero public bucket CORS setup).

## Services in the Railway Project

1. **PostgreSQL 16** (Railway managed Postgres plugin)
2. **Redis 7** (Railway managed Redis plugin)
3. **Storage — pick either:**
   - **Railway Bucket** (S3-compatible), OR
   - **Private MinIO service** (`minio/minio:RELEASE.2025-02-28T09-55-16Z`) with a
     persistent volume mounted at `/data` and start command:
     `sh -c 'mkdir -p /data/reeltor && exec minio server /data --address :9000'`
4. **`reeltor-web`** (`ghcr.io/stdevmac/reeltor-web:1.0.0` or build via `railway.json`):
   - Public domain enabled on port `3000`
   - Healthcheck path: `/api/health`
   - Pre-deploy command: `node --experimental-strip-types /app/db/src/migrate.ts up`
5. **`reeltor-worker`** (`ghcr.io/stdevmac/reeltor-worker:1.0.0` or `apps/worker/Dockerfile`):
   - No public domain needed

## Shared Environment Variables

Set these on both `reeltor-web` and `reeltor-worker`:

```dotenv
NODE_ENV=production
APP_URL=https://${{reeltor-web.RAILWAY_PUBLIC_DOMAIN}}
AUTH_TRUST_HOST=true
DATABASE_URL=${{Postgres.DATABASE_URL}}
REDIS_URL=${{Redis.REDIS_URL}}
AUTH_SECRET=<generate 48-byte base64 secret>
MARKETING_RETENTION_HMAC_KEY=<generate 48-byte base64 secret>
REGISTRATION_MODE=invite

# S3 / private MinIO (no public bucket domain or CORS needed)
STORAGE_DRIVER=s3
S3_ENDPOINT=http://${{minio.RAILWAY_PRIVATE_DOMAIN}}:9000
S3_BUCKET=reeltor
S3_REGION=us-east-1
S3_ACCESS_KEY_ID=${{minio.MINIO_ROOT_USER}}
S3_SECRET_ACCESS_KEY=${{minio.MINIO_ROOT_PASSWORD}}
S3_FORCE_PATH_STYLE=true
S3_PROXY_UPLOADS=true

# $0 defaults
EMAIL_PROVIDER=log
CAPTCHA_PROVIDER=none
VIDEO_ENGINE=slideshow
TTS_PROVIDER=none
WA_TRANSPORT=disabled
```

## First Login

Once deployed, open `https://<your-railway-domain>/setup` to complete the
4-step First-Run Setup Wizard and configure optional AI, Email, Telegram, or
WhatsApp integrations inside `/app/settings/integrations`.
