#!/bin/sh
# Realtor backup job. Runs inside postgres:16-alpine as the `backup` service
# of deploy/docker-compose.yml (profile: backup).
#
#   backup.sh daemon   take a set now if none exists, then daily at BACKUP_TIME
#   backup.sh once     take one set now, then prune
#   backup.sh health   exit 0 when the last run succeeded within
#                      BACKUP_MAX_AGE_HOURS (default 26)
#
# Every run records its outcome atomically in /backups/.status as:
#   "ok <epoch>" | "failed <epoch>" | "pending <epoch>"
# A successful run also stores its time in the database (instance_settings), so
# the admin Ops page can show it and the worker can alert when it gets old.
#
# A backup set is written to a staging directory and renamed into place only
# when complete:
#
#   /backups/daily/<YYYYmmddTHHMMSSZ>/
#     db.dump          pg_dump custom format (compressed; restore via pg_restore)
#     storage.tar.gz   shared /data/storage uploads volume (STORAGE_DRIVER=local)
#     minio.tar.gz     optional MinIO volume (only when populated)
#     MANIFEST         creation timestamp, DB name, migration head, versions
#     SHA256SUMS       checksums verified by restore.sh
#
# Retention: keeps BACKUP_KEEP_DAILY (7) daily sets, BACKUP_KEEP_WEEKLY (4)
# ISO-weekly sets, and BACKUP_KEEP_MONTHLY (6) monthly sets (hard-linked when
# supported by the filesystem).
set -eu
umask 077

BACKUP_ROOT=${BACKUP_ROOT:-/backups}
STORAGE_SRC=${STORAGE_SRC:-/data/storage}
MINIO_SRC=${MINIO_SRC:-/data/minio}
KEEP_DAILY=${BACKUP_KEEP_DAILY:-7}
KEEP_WEEKLY=${BACKUP_KEEP_WEEKLY:-4}
KEEP_MONTHLY=${BACKUP_KEEP_MONTHLY:-6}
BACKUP_TIME=${BACKUP_TIME:-03:30}
BACKUP_UID=${BACKUP_UID:-}
BACKUP_GID=${BACKUP_GID:-$BACKUP_UID}
ARCHIVE_ATTEMPTS=${BACKUP_ARCHIVE_ATTEMPTS:-3}
STATUS_FILE=$BACKUP_ROOT/.status
MAX_AGE_HOURS=${BACKUP_MAX_AGE_HOURS:-26}
OFFSITE_REMOTE=${BACKUP_RCLONE_REMOTE:-}
# Written by the backup-offsite service after every upload that succeeded.
OFFSITE_MARKER=${OFFSITE_MARKER:-/offsite/last-success}
offsite=false

log() {
	printf '%s backup: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

die() {
	log "ERROR: $*" >&2
	exit 1
}

is_uint() {
	case $1 in
	'' | *[!0-9]*) return 1 ;;
	*) return 0 ;;
	esac
}

validate_settings() {
	for pair in "BACKUP_KEEP_DAILY=$KEEP_DAILY" "BACKUP_KEEP_WEEKLY=$KEEP_WEEKLY" "BACKUP_KEEP_MONTHLY=$KEEP_MONTHLY"; do
		is_uint "${pair#*=}" || die "${pair%%=*} must be a whole number (got '${pair#*=}')"
	done
	[ "$KEEP_DAILY" -ge 1 ] || die "BACKUP_KEEP_DAILY must be at least 1"
	if [ -n "$BACKUP_UID" ]; then
		is_uint "$BACKUP_UID" || die "BACKUP_UID must be a numeric user id (got '$BACKUP_UID')"
		is_uint "$BACKUP_GID" || die "BACKUP_GID must be a numeric group id (got '$BACKUP_GID')"
	fi
	is_uint "$ARCHIVE_ATTEMPTS" && [ "$ARCHIVE_ATTEMPTS" -ge 1 ] || die "BACKUP_ARCHIVE_ATTEMPTS must be at least 1"
	case $BACKUP_TIME in
	[0-1][0-9]:[0-5][0-9] | 2[0-3]:[0-5][0-9]) ;;
	*) die "BACKUP_TIME must be HH:MM in 24-hour time (got '$BACKUP_TIME')" ;;
	esac
	: "${PGDATABASE:?PGDATABASE is not set}"
	: "${PGUSER:?PGUSER is not set}"
}

dir_has_entries() {
	[ -d "$1" ] && [ -n "$(find "$1" -mindepth 1 -maxdepth 1 2>/dev/null | head -n 1)" ]
}

keep_newest() {
	tier=$1
	keep=$2
	[ -d "$tier" ] || return 0
	find "$tier" -mindepth 1 -maxdepth 1 -exec basename {} \; | sort -r | tail -n +"$((keep + 1))" | while IFS= read -r old; do
		[ -n "$old" ] || continue
		log "pruning $(basename "$tier")/$old"
		rm -rf "${tier:?}/$old"
	done
}

promote() {
	set_dir=$1
	slot="$BACKUP_ROOT/$2/$3"
	[ -e "$slot" ] && return 0
	mkdir -p "$slot.tmp"
	for file in "$set_dir"/*; do
		[ -f "$file" ] || continue
		ln "$file" "$slot.tmp/" 2>/dev/null || cp -p "$file" "$slot.tmp/"
	done
	mv "$slot.tmp" "$slot"
	log "kept as $2/$3"
}

archive() {
	name=$1
	src=$2
	shift 2
	attempt=1
	while :; do
		if tar -C "$src" "$@" -czf "$work/$name.tar.gz" .; then
			return 0
		fi
		rm -f "$work/$name.tar.gz"
		if [ "$attempt" -ge "$ARCHIVE_ATTEMPTS" ]; then
			log "ERROR: could not archive $src after $attempt attempts" >&2
			return 1
		fi
		log "$src changed while archiving; retrying ($attempt/$ARCHIVE_ATTEMPTS)"
		attempt=$((attempt + 1))
		sleep 5
	done
}

hand_over() {
	[ -n "$BACKUP_UID" ] || return 0
	chown -R "$BACKUP_UID:$BACKUP_GID" "$BACKUP_ROOT/daily" "$BACKUP_ROOT/weekly" "$BACKUP_ROOT/monthly" ||
		log "WARNING: could not chown backup sets to $BACKUP_UID:$BACKUP_GID" >&2
}

has_schema() {
	[ "$(psql -X -At -c "SELECT to_regclass('public._migrations') IS NOT NULL" "$PGDATABASE" 2>/dev/null || true)" = "t" ]
}

read_schema_version() {
	has_schema || return 0
	psql -X -At -c 'SELECT coalesce(max(name), '\''none'\'') FROM public._migrations' "$PGDATABASE" 2>/dev/null || true
}

upload_offsite() {
	[ -n "$OFFSITE_REMOTE" ] || return 0
	if ! command -v rclone >/dev/null 2>&1; then
		log "WARNING: BACKUP_RCLONE_REMOTE is set but rclone is not installed in this container (use the backup-offsite profile instead)" >&2
		return 0
	fi
	log "uploading /backups -> $OFFSITE_REMOTE via rclone"
	if rclone copy "$BACKUP_ROOT" "$OFFSITE_REMOTE" --links; then
		offsite=true
	else
		log "WARNING: rclone upload to $OFFSITE_REMOTE failed" >&2
	fi
}

offsite_service_works() {
	[ -f "$OFFSITE_MARKER" ] || return 1
	read -r copied_at <"$OFFSITE_MARKER" || true
	is_uint "${copied_at:-}" || return 1
	[ $(($(date -u +%s) - copied_at)) -lt $((26 * 3600)) ]
}

# The key is read by readBackupHeartbeat() in packages/db/src/settings-store.ts.
report_success() {
	has_schema || return 0
	! offsite_service_works || offsite=true
	heartbeat="{\"at\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"offsite\":$offsite}"
	psql -X -q -v ON_ERROR_STOP=1 -v heartbeat="$heartbeat" "$PGDATABASE" <<'SQL' ||
INSERT INTO public.instance_settings (key, value_encrypted, is_secret, updated_at)
VALUES ('system.backup_heartbeat', :'heartbeat', false, now())
ON CONFLICT (key) DO UPDATE
SET value_encrypted = excluded.value_encrypted, updated_at = excluded.updated_at;
SQL
		log "WARNING: could not store the backup time in the database; the admin Ops page will not show this backup" >&2
}

take_backup() {
	stamp=$(date -u +%Y%m%dT%H%M%SZ)
	mkdir -p "$BACKUP_ROOT/daily" "$BACKUP_ROOT/weekly" "$BACKUP_ROOT/monthly"
	find "$BACKUP_ROOT" -mindepth 1 -maxdepth 2 -name '.partial-*' -exec rm -rf {} +
	find "$BACKUP_ROOT/weekly" "$BACKUP_ROOT/monthly" -mindepth 1 -maxdepth 1 -name '*.tmp' -exec rm -rf {} +

	work="$BACKUP_ROOT/.partial-$stamp"
	final="$BACKUP_ROOT/daily/$stamp"
	[ -e "$final" ] && die "set $final already exists"
	mkdir -p "$work"

	log "dumping database '$PGDATABASE' from ${PGHOST:-localhost}"
	pg_dump --format=custom --compress=6 --no-owner --no-privileges --file="$work/db.dump" "$PGDATABASE"
	pg_restore --list "$work/db.dump" >/dev/null || die "pg_dump output is not readable by pg_restore"

	failed=""
	[ -d "$STORAGE_SRC" ] || die "storage volume is not mounted at $STORAGE_SRC"
	log "archiving storage volume ($STORAGE_SRC)"
	archive storage "$STORAGE_SRC" || failed="storage"

	if dir_has_entries "$MINIO_SRC"; then
		log "archiving MinIO volume ($MINIO_SRC)"
		archive minio "$MINIO_SRC" --exclude=.minio.sys/tmp --exclude=.minio.sys/multipart ||
			failed="${failed:+$failed }minio"
	fi

	schema_version=$(read_schema_version)
	server_version=$(psql -X -At -c 'SHOW server_version' "$PGDATABASE" 2>/dev/null || true)
	{
		echo "format=reeltor-backup/1"
		echo "created=$stamp"
		echo "database=$PGDATABASE"
		echo "schema_version=${schema_version:-unknown}"
		echo "postgres_version=${server_version:-unknown}"
		echo "reeltor_version=${REELTOR_VERSION:-unknown}"
		[ -z "$failed" ] || echo "archives_failed=$failed"
	} >"$work/MANIFEST"
	(
		cd "$work"
		set -- db.dump
		[ ! -f storage.tar.gz ] || set -- "$@" storage.tar.gz
		[ ! -f minio.tar.gz ] || set -- "$@" minio.tar.gz
		sha256sum "$@" MANIFEST >SHA256SUMS
	)

	mv "$work" "$final"
	if [ -n "$failed" ]; then
		log "ERROR: set daily/$stamp has database dump but failed archives: $failed ($(du -sh "$final" | cut -f1))" >&2
	elif [ -z "$schema_version" ]; then
		log "set complete: daily/$stamp ($(du -sh "$final" | cut -f1)); database not migrated yet, skipping weekly/monthly promotion"
	else
		log "set complete: daily/$stamp ($(du -sh "$final" | cut -f1))"
		promote "$final" weekly "$(date -u +%G-W%V)"
		promote "$final" monthly "$(date -u +%Y-%m)"
	fi

	keep_newest "$BACKUP_ROOT/daily" "$KEEP_DAILY"
	keep_newest "$BACKUP_ROOT/weekly" "$KEEP_WEEKLY"
	keep_newest "$BACKUP_ROOT/monthly" "$KEEP_MONTHLY"
	hand_over
	upload_offsite
	[ -z "$failed" ] || exit 1
	report_success
}

seconds_until() {
	target_h=${1%%:*}
	target_m=${1#*:}
	now_h=$(date +%H)
	now_m=$(date +%M)
	now_s=$(date +%S)
	now=$((${now_h#0} * 3600 + ${now_m#0} * 60 + ${now_s#0}))
	target=$((${target_h#0} * 3600 + ${target_m#0} * 60))
	delay=$(((target - now + 86400) % 86400))
	[ "$delay" -gt 0 ] || delay=86400
	echo "$delay"
}

wait_for_schema() {
	waited=0
	limit=${SCHEMA_WAIT_SECONDS:-300}
	while :; do
		! has_schema || return 0
		if [ "$waited" -ge "$limit" ]; then
			log "database still has no _migrations table after ${limit}s; taking first backup anyway"
			return 0
		fi
		[ "$waited" -gt 0 ] || log "waiting for migrate service to apply initial schema"
		sleep 10
		waited=$((waited + 10))
	done
}

write_status() {
	mkdir -p "$BACKUP_ROOT"
	printf '%s %s\n' "$1" "$(date -u +%s)" >"$STATUS_FILE.tmp.$$"
	chmod 644 "$STATUS_FILE.tmp.$$"
	mv -f "$STATUS_FILE.tmp.$$" "$STATUS_FILE"
}

record_outcome() {
	outcome=$?
	trap - EXIT
	if [ "$outcome" -eq 0 ]; then
		write_status ok
	else
		write_status failed || true
	fi
	exit "$outcome"
}

check_health() {
	is_uint "$MAX_AGE_HOURS" && [ "$MAX_AGE_HOURS" -ge 1 ] || {
		echo "BACKUP_MAX_AGE_HOURS must be a whole number of hours (got '$MAX_AGE_HOURS')"
		return 1
	}
	if [ ! -f "$STATUS_FILE" ]; then
		echo "no backup status yet ($STATUS_FILE)"
		return 1
	fi
	read -r state at <"$STATUS_FILE" || true
	if ! is_uint "${at:-}"; then
		echo "unreadable backup status: $(cat "$STATUS_FILE")"
		return 1
	fi
	age=$(($(date -u +%s) - at))
	case $state in
	ok | pending) ;;
	failed)
		echo "last backup failed $((age / 60)) minutes ago; check: docker compose logs backup"
		return 1
		;;
	*)
		echo "unknown backup status '$state'"
		return 1
		;;
	esac
	if [ "$age" -ge $((MAX_AGE_HOURS * 3600)) ]; then
		echo "no successful backup for $((age / 3600)) hours (status $state; limit ${MAX_AGE_HOURS}h)"
		return 1
	fi
	echo "backup $state $((age / 60)) minutes ago"
}

run_once_isolated() {
	if /bin/sh "$0" once; then
		return 0
	fi
	log "ERROR: backup failed; next scheduled attempt at $BACKUP_TIME" >&2
	return 0
}

mode=${1:-once}
if [ "$mode" = health ]; then
	check_health
	exit
fi
validate_settings
case $mode in
once)
	trap record_outcome EXIT
	take_backup
	;;
daemon)
	log "daily backups at $BACKUP_TIME (TZ=${TZ:-UTC}); keeping $KEEP_DAILY daily, $KEEP_WEEKLY weekly, $KEEP_MONTHLY monthly in $BACKUP_ROOT"
	[ -f "$STATUS_FILE" ] || write_status pending
	if ! dir_has_entries "$BACKUP_ROOT/daily"; then
		wait_for_schema
		log "no backup yet; taking the first set now"
		run_once_isolated
	fi
	while :; do
		delay=$(seconds_until "$BACKUP_TIME")
		log "next backup in ${delay}s"
		sleep "$delay" &
		trap 'kill $! 2>/dev/null; exit 0' TERM INT
		wait $!
		trap - TERM INT
		run_once_isolated
	done
	;;
*)
	die "usage: backup.sh once|daemon|health"
	;;
esac
