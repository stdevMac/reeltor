# Troubleshooting

## Quick Diagnostics

Run these four checks first whenever something misbehaves. The `docker compose`
commands on this page run in the install directory, the one that holds
`docker-compose.yml` and `.env`:

```sh
# 1. Container status
docker compose ps

# 2. Liveness & readiness probes
curl -i https://your-domain.example/api/health
curl -i https://your-domain.example/api/ready

# 3. Effective non-secret runtime config
curl -s https://your-domain.example/api/instance | jq .

# 4. Recent web & worker logs
docker compose logs --tail=100 web worker
```

---

## Common Issues

### `/api/ready` returns `503 Service Unavailable`

- **Stale worker heartbeat:** Check `docker compose logs worker`. Common causes
  are wrong `REDIS_URL` password, unapplied migrations, or `AUTH_SECRET`
  mismatch between `web` and `worker`.
- **Database connection error:** Verify `DATABASE_URL` matches `POSTGRES_PASSWORD`
  and Postgres finished starting (`docker compose logs postgres`).
- **Migrations pending:** Run
  `docker compose run --rm migrate`.

### Container fails at boot with `Invalid environment for the Realtor web app`

- Check for bare `KEY=` lines in `.env`. Docker `env_file` passes `KEY=` as the
  empty string `""`, which overrides built-in defaults and fails Zod validation
  (e.g. `.url()`). Delete or comment out unused optional lines.
- In `NODE_ENV=production`, `AUTH_SECRET` and `MARKETING_RETENTION_HMAC_KEY`
  must be ≥ 32 characters (not `placeholder`), `APP_URL` must be a public
  `http(s)` URL, and non-localhost `REDIS_URL` must include a password or use
  `rediss://`. If a managed platform gives you a passwordless Redis that only its
  private network can reach, set `REDIS_ALLOW_PASSWORDLESS=true`.

### Photos upload (`PUT /api/uploads/...`) fail with `403` or `413`

- **`403` on local storage:** Confirm `web` and `worker` share the exact same
  `AUTH_SECRET` (or `STORAGE_SIGNING_SECRET`) and your server clock is synced
  via NTP.
- **`403` on direct R2/S3 upload:** Either set `S3_PROXY_UPLOADS=true` (zero
  CORS needed) or add a bucket CORS rule allowing `PUT` from `APP_URL` (see
  [storage.md](storage.md)).
- **`413 Payload Too Large`:** If using Nginx in front of Realtor, raise
  `client_max_body_size 100m;` (see [reverse-proxies.md](reverse-proxies.md)).

### Videos render in `worker` but show blank / `404` in browser

- On `STORAGE_DRIVER=local`, verify **both** `web` and `worker` mount the same
  Docker volume at `/data/storage`. If only one container mounts it, files
  written by `worker` are invisible to `web`.
- If `<video>` scrubbing stalls on Safari, ensure your reverse proxy does not
  strip `Range` / `Accept-Ranges` headers on `/api/media/*`.

### Video render OOM-kills on a 2 GB VPS

- Ensure `MEDIA_CONCURRENCY=1` (the default) and add 1–2 GB of Linux swap:
  ```sh
  sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
  sudo mkswap /swapfile && sudo swapon /swapfile
  ```

### `/setup` returns `404 Not Found`

- `/setup` permanently closes as soon as the first user exists in `users`. Sign
  in at `/sign-in`, or reset your password via CLI:
  ```sh
  printf '%s' 'NewStrongPassphrase123!' | \
    docker compose exec -T worker node_modules/.bin/tsx scripts/admin-cli.ts reset-password \
      --email admin@example.com --password-stdin
  ```

### Settings changed in UI are rejected with `403` or don't take effect in `worker`

- **`403`:** `SETTINGS_LOCK_ENV=true` is set in `.env` (GitOps read-only mode).
- **Delayed propagation to `worker`:** Verify `web` and `worker` share the same
  `REDIS_URL` (invalidation publishes on `reeltor:settings:invalidated`; even if
  Redis pub/sub is interrupted, the cache refreshes automatically every 30s).
- **Decryption warnings in logs:** `AUTH_SECRET` or `APP_ENCRYPTION_KEY` was
  changed without setting `APP_ENCRYPTION_KEY_PREVIOUS`. See
  [security.md](security.md#rotating-encryption-keys-app_encryption_key).

### URL listing import fails on a WAF-protected portal

- Realtor tries direct SSRF-safe HTTP fetch + Schema.org JSON-LD first ($0).
  Portals behind aggressive bot challenges (e.g. Cloudflare managed challenges)
  either need **Paste Listing Text** (free, instant in `/app/listings/import`)
  or an optional `FIRECRAWL_API_KEY` / `SCRAPINGBEE_API_KEY`.
