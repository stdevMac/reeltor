# Deploy Realtor on Railway

Deploy Realtor on Railway using private
networking (`*.railway.internal`) and `S3_PROXY_UPLOADS=true` (so uploads and
media stream cleanly through `reeltor-web` with zero public bucket CORS setup).

## Services in the Railway Project

1. **PostgreSQL 16** (Railway managed Postgres plugin)
2. **Redis 7** (Railway managed Redis plugin)
3. **Railway Bucket** (S3-compatible storage; it can stay private)
4. **`reeltor-web`** (`ghcr.io/stdevmac/reeltor-web:<version>` or build via `railway.json`):
   - Public domain enabled on port `3000`
   - Healthcheck path: `/api/health`
   - Pre-deploy command: `node --experimental-strip-types /app/db/src/migrate.ts up`
5. **`reeltor-worker`** (`ghcr.io/stdevmac/reeltor-worker:<version>` or `apps/worker/Dockerfile`):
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

# Railway Bucket credentials (no public bucket domain or CORS needed)
STORAGE_DRIVER=s3
S3_ENDPOINT=<bucket endpoint>
S3_BUCKET=<bucket name>
S3_REGION=<bucket region>
S3_ACCESS_KEY_ID=<bucket access key id>
S3_SECRET_ACCESS_KEY=<bucket secret access key>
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
