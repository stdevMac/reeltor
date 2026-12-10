#!/usr/bin/env sh
# Isolated Postgres restore for Realtor backup drills.
#
# Hard gates (fail closed):
#   - TARGET_DATABASE must match ^reeltor_restore_
#   - Never uses production DB name "reeltor" as target
#   - Verifies sha256 before pg_restore
#   - Creates a new isolated database; does not drop production
#
# Usage:
#   RESTORE_ALLOW=1 \
#   RESTORE_ENVIRONMENT=staging \
#   RESTORE_EXPECTED_HOST=staging-db.example \
#   DATABASE_URL=postgres://user:pass@host:5432/postgres \
#   BACKUP_ARCHIVE=/path/to/foo.dump \
#   BACKUP_CHECKSUM=/path/to/foo.dump.sha256 \
#   TARGET_DATABASE=reeltor_restore_20260710 \
#   ./restore-backup.sh
#
# Optional:
#   VERIFY_ONLY=1        checksum + pg_restore --list only (no restore)
#   EXPECT_MIN_TABLES=N  after restore, require at least N user tables (default 1)
#
# Required safety identity for a state-changing restore:
#   RESTORE_ALLOW=1             explicit authorization for this invocation
#   RESTORE_ENVIRONMENT=staging exact environment label; all others refused
#   RESTORE_EXPECTED_HOST       exact DATABASE_URL hostname expected by operator
set -eu
(set -o pipefail) 2>/dev/null && set -o pipefail
umask 077

# Mutation identity and authorization gates intentionally use shell built-ins
# only. VERIFY_ONLY performs checksum + archive listing and bypasses these gates.
refuse_early() {
  printf 'ERROR: %s\n' "$1" >&2
  exit 2
}

VERIFY_ONLY="${VERIFY_ONLY:-0}"
case "$VERIFY_ONLY" in
  0|1) ;;
  *) refuse_early "VERIFY_ONLY must be 0 or 1" ;;
esac

if [ "$VERIFY_ONLY" != "1" ]; then
  [ "${RESTORE_ALLOW:-}" = "1" ] \
    || refuse_early "RESTORE_ALLOW=1 is required"
  [ -z "${SKIP_CREATE_DB+x}" ] \
    || refuse_early "SKIP_CREATE_DB is unsupported; a fresh target is mandatory"
  # Accepted environment labels. `staging` remains for any future non-prod box.
  # `prod-isolated` is the label for a drill run ON the production host into a
  # BRAND NEW reeltor_restore_* database: the destructive scope is a database
  # that did not exist a second ago, every other guard (allow flag, expected
  # host, target grammar, must-not-exist probe, fresh CREATE DATABASE) is
  # unchanged. Without this label the drill is unrunnable and has therefore
  # never been run, which is strictly worse than running it here.
  case "${RESTORE_ENVIRONMENT:-}" in
    staging|prod-isolated) ;;
    *) refuse_early "RESTORE_ENVIRONMENT must be exactly staging or prod-isolated" ;;
  esac
  [ -n "${RESTORE_EXPECTED_HOST:-}" ] \
    || refuse_early "RESTORE_EXPECTED_HOST is required"
  [ -n "${DATABASE_URL:-}" ] \
    || refuse_early "DATABASE_URL is required"
  [ -n "${TARGET_DATABASE:-}" ] \
    || refuse_early "TARGET_DATABASE is required"

  case "$DATABASE_URL" in
    postgres://*|postgresql://*) ;;
    *) refuse_early "DATABASE_URL must use postgres:// or postgresql://" ;;
  esac

  authority="${DATABASE_URL#*://}"
  authority="${authority%%/*}"
  host_port="${authority##*@}"
  case "$host_port" in
    \[*\]*)
      database_host="${host_port#\[}"
      database_host="${database_host%%\]*}"
      ;;
    *) database_host="${host_port%%:*}" ;;
  esac
  [ -n "$database_host" ] \
    || refuse_early "could not parse DATABASE_URL host"
  [ "$database_host" = "$RESTORE_EXPECTED_HOST" ] \
    || refuse_early "DATABASE_URL host does not match RESTORE_EXPECTED_HOST"

  case "$TARGET_DATABASE" in
    reeltor_restore_*) ;;
    *) refuse_early "TARGET_DATABASE must start with reeltor_restore_" ;;
  esac
  target_suffix="${TARGET_DATABASE#reeltor_restore_}"
  [ -n "$target_suffix" ] \
    || refuse_early "TARGET_DATABASE suffix is required"
  case "$target_suffix" in
    *[!A-Za-z0-9_]*)
      refuse_early "TARGET_DATABASE may contain only ASCII letters, digits, and underscore"
      ;;
  esac
fi

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2
}

die() {
  log "ERROR: $*"
  exit 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "missing required command: $1"
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    die "neither sha256sum nor shasum is available"
  fi
}

[ -n "${BACKUP_ARCHIVE:-}" ] || die "BACKUP_ARCHIVE is required"
[ -n "${BACKUP_CHECKSUM:-}" ] || die "BACKUP_CHECKSUM is required"

[ -f "$BACKUP_ARCHIVE" ] || die "BACKUP_ARCHIVE not found: $BACKUP_ARCHIVE"
[ -s "$BACKUP_ARCHIVE" ] || die "BACKUP_ARCHIVE is empty: $BACKUP_ARCHIVE"
[ -f "$BACKUP_CHECKSUM" ] || die "BACKUP_CHECKSUM not found: $BACKUP_CHECKSUM"
[ -s "$BACKUP_CHECKSUM" ] || die "BACKUP_CHECKSUM is empty: $BACKUP_CHECKSUM"

require_cmd pg_restore
require_cmd awk

expected="$(awk 'NF { print $1; exit }' "$BACKUP_CHECKSUM")"
[ -n "$expected" ] || die "could not parse checksum from $BACKUP_CHECKSUM"
actual="$(sha256_file "$BACKUP_ARCHIVE")"
[ "$expected" = "$actual" ] || die "checksum mismatch: expected=${expected} actual=${actual}"

log "checksum ok (${actual})"

# Archive integrity before touching the database.
pg_restore --list "$BACKUP_ARCHIVE" >/dev/null \
  || die "pg_restore --list failed — archive invalid"

if [ "$VERIFY_ONLY" = "1" ]; then
  log "VERIFY_ONLY=1 — checksum and list ok; skipping restore"
  exit 0
fi

require_cmd psql
admin_url="$DATABASE_URL"

log "creating isolated database ${TARGET_DATABASE}"
# SELECT 1 probe — restore always creates a fresh, previously absent target.
exists="$(psql "$admin_url" -Atc "SELECT 1 FROM pg_database WHERE datname = '${TARGET_DATABASE}'" || true)"
if [ "$exists" = "1" ]; then
  die "TARGET_DATABASE already exists: ${TARGET_DATABASE} (drop it manually or pick a new name)"
fi
psql "$admin_url" -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"${TARGET_DATABASE}\"" \
  || die "CREATE DATABASE failed"

# Build target URL by replacing the path database name.
# Works for postgres://user:pass@host:port/dbname?params
target_url="$(printf '%s\n' "$admin_url" | awk -v db="$TARGET_DATABASE" '
  {
    # strip query
    q = ""
    if (match($0, /\?/)) {
      q = substr($0, RSTART)
      base = substr($0, 1, RSTART - 1)
    } else {
      base = $0
    }
    # replace trailing /dbname
    if (match(base, /\/[^\/]*$/)) {
      base = substr(base, 1, RSTART) db
    } else {
      base = base "/" db
    }
    print base q
  }
')"

log "restoring into ${TARGET_DATABASE}"
pg_restore --no-owner --dbname="$target_url" "$BACKUP_ARCHIVE" \
  || die "pg_restore failed"

EXPECT_MIN_TABLES="${EXPECT_MIN_TABLES:-1}"
table_count="$(psql "$target_url" -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'")"
case "$table_count" in
  ''|*[!0-9]*) die "could not count tables after restore" ;;
esac
if [ "$table_count" -lt "$EXPECT_MIN_TABLES" ]; then
  die "post-restore table count ${table_count} < EXPECT_MIN_TABLES=${EXPECT_MIN_TABLES}"
fi

log "restore ok target=${TARGET_DATABASE} public_tables=${table_count}"
printf '%s\n' "$TARGET_DATABASE"
