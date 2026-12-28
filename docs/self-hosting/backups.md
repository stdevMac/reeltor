# Backups & Restore Drills

A self-hosted deployment is only as safe as its **last tested restore**. Realtor
holds durable state in three places:

1. **PostgreSQL 16** — all listings, leads, conversations, viewings, users, and
   encrypted `instance_settings`.
2. **Storage (`/data/storage` or your S3 bucket)** — listing photos, rendered
   MP4 videos, and marketing posters.
3. **Secrets (`.env`)** — specifically `AUTH_SECRET` and `APP_ENCRYPTION_KEY`
   (required to decrypt `instance_settings` rows after a restore!).

Redis holds ephemeral queues, rate-limit counters, and pub/sub messages and does
not need point-in-time backups.

---

Run the commands on this page in the install directory, the one that holds
`docker-compose.yml` and `.env` (`/opt/reeltor` or `~/reeltor` by default, or
`deploy/` in a repository checkout).

## 1. Automated Local Backups (`--profile backup`)

The bundled backup sidecar (`backup/backup.sh`) is on by default
(`COMPOSE_PROFILES=backup` in `.env`). If you removed `backup` from that line, add
it back and run:

```sh
docker compose up -d
```

What each backup run produces under `./backups/`:

- Compressed PostgreSQL custom-format dump (`pg_dump -Fc`)
- Tarball of `/data/storage` (when `STORAGE_DRIVER=local`)
- `SHA256SUMS` checksum manifest
- Health status file (`.status`) monitored for backup freshness

The time of the last successful backup also appears on the admin **Ops** page
(`/app/admin/ops`), and `ADMIN_EMAILS` get an alert when it is older than 30
hours. Without `backup` in `COMPOSE_PROFILES` there is no daily backup to watch, so
nobody is alerted.

Run an on-demand backup anytime:

```sh
docker compose --profile backup run --rm backup once
```

---

## 2. Off-Site Replication (`--profile backup-offsite`)

Never leave backups solely on the same VPS disk. Create `./rclone/rclone.conf`
next to `docker-compose.yml` with your destination remote (Backblaze B2,
Cloudflare R2, Hetzner Storage Box, AWS S3, SFTP, etc.), configure `.env`, and
enable the `backup-offsite` profile:

```env
COMPOSE_PROFILES=backup,backup-offsite
RCLONE_REMOTE=offsite:reeltor-backups
RCLONE_MODE=copy
RCLONE_INTERVAL_SECONDS=3600
```

Then start the off-site replication sidecar:

```sh
docker compose up -d
```

The Ops page shows `off-site copies working` once a backup finishes and an upload
succeeded in the 26 hours before it. Uploads that fail are in
`docker compose logs backup-offsite`.

Also store an encrypted offline copy of `.env` (`AUTH_SECRET`,
`APP_ENCRYPTION_KEY`, `MARKETING_RETENTION_HMAC_KEY`) in your password manager.

---

## 3. Restore Drill

Test restores on a staging host or local Docker instance before relying on
backups in production:

```sh
# 1. Stop web and worker so no writes race with restore
docker compose stop web worker
#    (also stop `evolution` if you use the whatsapp-qr profile, and `minio` if
#    you use the minio profile)

# 2. Run the restore profile (atomic database swap + storage volume restore).
#    Pass `latest --yes` or a specific snapshot like `daily/20260101T033000Z --yes`.
docker compose --profile restore run --rm restore \
  latest --yes

# 3. Restart web and worker and verify readiness
docker compose up -d
curl -fsS https://your-domain.example/api/ready
```

Releases up to 1.4.0 gave restored MinIO files to the wrong user, and MinIO then
could not read them. If that happened to you, restore the same set again with
`backup/restore.sh` from a newer release (see [upgrades.md](upgrades.md)); the
owners come from the backup.

After restoring:

1. Sign in as an admin and confirm listings, photos, and videos load (`200` /
   `206` on `/api/media/*`).
2. Open **Settings → Integrations & Keys** to confirm encrypted secrets decrypt
   cleanly (verifies `AUTH_SECRET` / `APP_ENCRYPTION_KEY` matches the backup).
3. Run `docker compose exec -T worker node_modules/.bin/tsx node_modules/@reeltor/db/src/migrate.ts status`
   to confirm all migrations are marked `APPLIED`.
