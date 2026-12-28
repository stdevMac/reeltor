#!/bin/sh
# Realtor verified restore job. Runs inside postgres:16-alpine as the `restore`
# service of deploy/docker-compose.yml (profile: restore):
#
#   docker compose stop web worker            # (and minio, if enabled)
#   docker compose --profile restore run --rm restore latest --yes
#   docker compose up -d
#
# Usage: restore.sh <set> --yes [--skip-storage]
#   <set>           latest (newest daily set), daily/<stamp>, weekly/<YYYY-Www>,
#                   monthly/<YYYY-mm>, or a bare <stamp> from daily/
#   --yes           required: the database and /data/storage are REPLACED
#   --skip-storage  restore the database only
#
# Safety guarantees:
#   1. Verifies SHA256SUMS before touching Postgres or volumes.
#   2. Refuses to run while other clients are connected to the target database.
#   3. Restores pg_dump into a temporary database (<db>_restore) first.
#   4. Unpacks storage.tar.gz (and minio.tar.gz if present) into a same-volume
#      staging directory (.reeltor-restore-staging).
#   5. Only after steps 3 and 4 succeed: atomically renames <db> ->
#      <db>_pre_restore and <db>_restore -> <db>, swaps /data/storage contents
#      with chown to APP_UID (1000 = node), swaps MinIO contents keeping their
#      recorded owners, and drops <db>_pre_restore.
set -eu

BACKUP_ROOT=${BACKUP_ROOT:-/backups}
STORAGE_DST=${STORAGE_DST:-/data/storage}
MINIO_DST=${MINIO_DST:-/data/minio}
# Both reeltor-web and reeltor-worker run as the Alpine `node` user (uid 1000).
APP_UID=${APP_UID:-1000}

log() {
	printf '%s restore: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

die() {
	log "ERROR: $*" >&2
	exit 1
}

usage() {
	sed -n '9,13p' "$0" | sed 's/^# \{0,1\}//' >&2
	exit 64
}

target=""
confirmed=0
skip_storage=0
for arg in "$@"; do
	case $arg in
	--yes) confirmed=1 ;;
	--skip-storage) skip_storage=1 ;;
	-h | --help) usage ;;
	-*) die "unknown option $arg" ;;
	*)
		[ -z "$target" ] || die "only one backup set may be specified"
		target=$arg
		;;
	esac
done
[ -n "$target" ] || usage
[ "$confirmed" -eq 1 ] || die "restore REPLACES the database and storage volume; re-run with --yes"
: "${PGDATABASE:?PGDATABASE is not set}"

newest_in() {
	[ -d "$1" ] || return 0
	find "$1" -mindepth 1 -maxdepth 1 -type d ! -name '.*' -exec basename {} \; | sort -r | head -n 1
}

case $target in
latest)
	name=$(newest_in "$BACKUP_ROOT/daily")
	[ -n "$name" ] || die "no backup sets found in $BACKUP_ROOT/daily"
	set_dir="$BACKUP_ROOT/daily/$name"
	;;
daily/* | weekly/* | monthly/*)
	set_dir="$BACKUP_ROOT/$target"
	;;
*/* | .*)
	die "set names must look like latest, daily/<stamp>, weekly/<YYYY-Www>, or monthly/<YYYY-mm>"
	;;
*)
	set_dir="$BACKUP_ROOT/daily/$target"
	;;
esac
case $set_dir in
*/../* | */..) die "set names must not contain .." ;;
esac
[ -d "$set_dir" ] || die "no backup set at $set_dir"
[ -f "$set_dir/db.dump" ] || die "$set_dir has no db.dump"

log "verifying ${set_dir#"$BACKUP_ROOT"/}"
(cd "$set_dir" && sha256sum -c -s SHA256SUMS) || die "checksum mismatch in $set_dir; aborting"
if [ -f "$set_dir/MANIFEST" ]; then
	sed 's/^/  /' "$set_dir/MANIFEST"
	incomplete=$(sed -n 's/^archives_failed=//p' "$set_dir/MANIFEST")
	if [ -n "$incomplete" ]; then
		log "WARNING: this set missed archives: $incomplete; those volumes will be left unchanged"
	fi
fi

tmpdb="${PGDATABASE}_restore"
olddb="${PGDATABASE}_pre_restore"
STAGING_NAME=.reeltor-restore-staging

other_connections() {
	psql -X -At -d postgres -v ON_ERROR_STOP=1 -v dbname="$1" <<'SQL'
SELECT count(*) FROM pg_stat_activity
WHERE datname = :'dbname' AND pid <> pg_backend_pid();
SQL
}

others=$(other_connections "$PGDATABASE")
if [ "${others:-0}" -ne 0 ]; then
	die "$others active connection(s) to '$PGDATABASE'; run 'docker compose stop web worker' first (plus 'evolution' if you use the whatsapp-qr profile, and 'minio' if you use the minio profile)"
fi

leftover=$(psql -X -At -d postgres -v ON_ERROR_STOP=1 -v olddb="$olddb" <<'SQL'
SELECT count(*) FROM pg_database WHERE datname = :'olddb';
SQL
)
if [ "${leftover:-0}" -ne 0 ]; then
	die "database '$olddb' remains from an interrupted restore; inspect and drop it (DROP DATABASE \"$olddb\") before retrying"
fi

restore_storage=0
restore_minio=0
if [ "$skip_storage" -eq 1 ]; then
	log "skipping storage volume (--skip-storage)"
else
	if [ -f "$set_dir/storage.tar.gz" ]; then
		restore_storage=1
	else
		log "set has no storage.tar.gz; storage volume left unchanged"
	fi
	[ ! -f "$set_dir/minio.tar.gz" ] || restore_minio=1
fi

swapped=0
abort_cleanup() {
	status=$?
	[ "$swapped" -eq 0 ] || exit "$status"
	psql -X -q -d postgres -v ON_ERROR_STOP=1 -v tmpdb="$tmpdb" >/dev/null 2>&1 <<'SQL' || true
DROP DATABASE IF EXISTS :"tmpdb" WITH (FORCE);
SQL
	for dest in "$STORAGE_DST" "$MINIO_DST"; do
		[ ! -d "$dest/$STAGING_NAME" ] || rm -rf "${dest:?}/$STAGING_NAME"
	done
	exit "$status"
}
trap abort_cleanup EXIT

log "restoring database into '$tmpdb'"
psql -X -q -d postgres -v ON_ERROR_STOP=1 -v tmpdb="$tmpdb" <<'SQL'
DROP DATABASE IF EXISTS :"tmpdb" WITH (FORCE);
CREATE DATABASE :"tmpdb";
SQL
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$tmpdb" "$set_dir/db.dump" ||
	die "pg_restore failed; live database and storage were not modified"

# The dump holds the report of the backup before it, and the set may be old:
# report the newest complete set on this disk, or none.
newest_complete_set() {
	for manifest in "$BACKUP_ROOT"/daily/*/MANIFEST "$BACKUP_ROOT"/weekly/*/MANIFEST "$BACKUP_ROOT"/monthly/*/MANIFEST; do
		[ -f "$manifest" ] && ! grep -q '^archives_failed=' "$manifest" || continue
		sed -n 's/^created=\(....\)\(..\)\(..\)T\(..\)\(..\)\(..\)Z$/\1-\2-\3T\4:\5:\6Z/p' "$manifest"
	done | sort | tail -n 1
}

report_newest_set() {
	[ "$(psql -X -At -d "$tmpdb" -c "SELECT to_regclass('public.instance_settings') IS NOT NULL")" = t ] || return 0
	made_at=$(newest_complete_set)
	heartbeat=""
	[ -z "$made_at" ] || heartbeat="{\"at\":\"$made_at\",\"offsite\":false}"
	psql -X -q -d "$tmpdb" -v ON_ERROR_STOP=1 -v heartbeat="$heartbeat" <<'SQL'
DELETE FROM public.instance_settings WHERE key = 'system.backup_heartbeat';
INSERT INTO public.instance_settings (key, value_encrypted, is_secret, updated_at)
SELECT 'system.backup_heartbeat', :'heartbeat', false, now() WHERE :'heartbeat' <> '';
SQL
}
report_newest_set || log "WARNING: could not update the backup time shown on the admin Ops page"

stage_volume() {
	archive=$1
	dest=$2
	[ -d "$dest" ] || die "$dest is not mounted; live database and storage were not modified"
	rm -rf "${dest:?}/$STAGING_NAME"
	mkdir "$dest/$STAGING_NAME"
	tar -C "$dest/$STAGING_NAME" -xzf "$archive" --numeric-owner ||
		die "unpacking $archive failed; live database and storage were not modified"
}

swap_volume() {
	dest=$1
	find "$dest" -mindepth 1 -maxdepth 1 ! -name "$STAGING_NAME" -exec rm -rf {} + || return 1
	find "$dest/$STAGING_NAME" -mindepth 1 -maxdepth 1 -exec mv {} "$dest"/ \; || return 1
	# The archive's own top directory was unpacked onto the staging directory.
	top_owner=$(stat -c %u:%g "$dest/$STAGING_NAME") || return 1
	top_mode=$(stat -c %a "$dest/$STAGING_NAME") || return 1
	rmdir "$dest/$STAGING_NAME" || return 1
	chown "$top_owner" "$dest" || return 1
	chmod "$top_mode" "$dest"
}

own_by_app() {
	chown -R "$APP_UID:$APP_UID" "$1" || return 1
	chmod 0750 "$1"
}

if [ "$restore_storage" -eq 1 ]; then
	log "staging storage volume"
	stage_volume "$set_dir/storage.tar.gz" "$STORAGE_DST"
fi
if [ "$restore_minio" -eq 1 ]; then
	log "staging MinIO volume"
	stage_volume "$set_dir/minio.tar.gz" "$MINIO_DST"
fi

others=$(other_connections "$PGDATABASE")
if [ "${others:-0}" -ne 0 ]; then
	die "$others connection(s) to '$PGDATABASE' opened during restore; live database and storage were not modified"
fi

log "swapping restored database into '$PGDATABASE'"
psql -X -q -d postgres -v ON_ERROR_STOP=1 -v dbname="$PGDATABASE" -v tmpdb="$tmpdb" -v olddb="$olddb" <<'SQL' ||
BEGIN;
ALTER DATABASE :"dbname" RENAME TO :"olddb";
ALTER DATABASE :"tmpdb" RENAME TO :"dbname";
COMMIT;
SQL
	die "renaming restored database failed; live database and storage were not modified"
swapped=1

swap_failed() {
	die "swapping $1 failed after database swap; previous database preserved as '$olddb'. Fix the cause, drop '$olddb' if unneeded, and re-run restore."
}
if [ "$restore_storage" -eq 1 ]; then
	log "swapping storage volume"
	{ swap_volume "$STORAGE_DST" && own_by_app "$STORAGE_DST"; } || swap_failed "$STORAGE_DST"
fi
if [ "$restore_minio" -eq 1 ]; then
	# MinIO runs without file-access capabilities, so its files must keep the
	# owner recorded in the archive.
	log "swapping MinIO volume"
	swap_volume "$MINIO_DST" || swap_failed "$MINIO_DST"
fi

log "dropping previous database '$olddb'"
psql -X -q -d postgres -v ON_ERROR_STOP=1 -v olddb="$olddb" <<'SQL' ||
DROP DATABASE :"olddb" WITH (FORCE);
SQL
	log "WARNING: could not drop '$olddb'; restore succeeded, drop it manually before the next restore"

log "restore complete. Restart the stack with: docker compose up -d"
