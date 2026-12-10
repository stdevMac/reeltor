# Upgrades & Rollbacks

Realtor publishes two pinned, multi-architecture (`linux/amd64`, `linux/arm64`)
container images (`reeltor-web` and `reeltor-worker`). Always pin a specific
release tag (e.g. `1.2.0`) rather than tracking `:latest` blindly in production.

## Standard Upgrade Procedure

1. **Read the release notes** for any new optional environment variables or
   migration notes.
2. **Take a pre-upgrade backup**:
   ```sh
   docker compose -f deploy/docker-compose.yml --profile backup run --rm backup once
   ```
3. **Update the pinned tag** in `.env` (or run `./install.sh --version X.Y.Z`
   from your install directory, which also takes an automatic pre-upgrade backup):
   ```sh
   # Pull the new images
   docker compose -f deploy/docker-compose.yml pull
   ```
4. **Apply SQL migrations** (fail-closed; exits non-zero without partial state
   if any migration fails):
   ```sh
   docker compose -f deploy/docker-compose.yml run --rm migrate
   ```
5. **Restart `web` and `worker`** and verify readiness:
   ```sh
   docker compose -f deploy/docker-compose.yml up -d
   curl -fsS https://your-domain.example/api/health
   curl -fsS https://your-domain.example/api/ready
   ```

Check migration state anytime:

```sh
docker compose -f deploy/docker-compose.yml exec -T worker \
  node_modules/.bin/tsx node_modules/@reeltor/db/src/migrate.ts status
```

## Rolling Back a Release

- **No schema change in the release:** Point the image tag in `.env` back to the
  previous version and run `docker compose -f deploy/docker-compose.yml up -d`.
- **Release included SQL migrations:** Because forward SQL migrations may add
  columns or constraints incompatible with an older image, roll back both the
  image tag **and** the database using the pre-upgrade backup from step 2 (see
  [backups.md](backups.md#3-restore-drill)).

## Zero-Rebuild Branding Preservation

Because branding (`PRODUCT_NAME`, `LOGO_URL`, `BRAND_COLOR`) and integration
keys live in PostgreSQL (`instance_settings`) and `.env`, upgrading container
images preserves every custom setting automatically—no custom Docker build is
needed.
