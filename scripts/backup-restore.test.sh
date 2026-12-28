#!/usr/bin/env bash
# Tests for deploy/backup/{backup,restore}.sh with the Postgres tools stubbed
# through PATH. The end-to-end drill against real containers is in e2e.yml.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/backup-test.XXXXXX")
trap 'rm -rf "$WORK"' EXIT
BIN=$WORK/bin
PASS=0
FAIL=0
mkdir -p "$BIN"

stub() {
	printf '#!/bin/sh\n%s\n' "$2" >"$BIN/$1"
	chmod +x "$BIN/$1"
}
stub pg_dump 'for a in "$@"; do case $a in --file=*) echo dump >"${a#--file=}" ;; esac; done'
stub pg_restore 'exit 0'
stub sha256sum 'exit 0'
stub chown 'echo "$*" >>"$CHOWN_LOG"'
stub stat 'case $2 in %a) echo 750 ;; *) echo 1001:1001 ;; esac'
# Answers the schema probe with "t" and keeps the SQL that is piped in.
stub psql 'case "$*" in
*to_regclass*) echo t ;;
*heartbeat=*) [ -z "${STUB_PSQL_FAIL:-}" ] || exit 1; echo "$*" >>"$PSQL_LOG"; cat >>"$PSQL_LOG" ;;
*-c*) ;;
*) cat >/dev/null; case "$*" in *-At*) echo 0 ;; esac ;;
esac'
export PATH="$BIN:$PATH" CHOWN_LOG=$WORK/chown.log PSQL_LOG=$WORK/psql.log
export PGDATABASE=reeltor PGUSER=reeltor
export BACKUP_ROOT=$WORK/backups STORAGE_SRC=$WORK/storage MINIO_SRC=$WORK/minio
export STORAGE_DST=$STORAGE_SRC MINIO_DST=$MINIO_SRC OFFSITE_MARKER=$WORK/last-success
unset BACKUP_RCLONE_REMOTE BACKUP_UID BACKUP_GID

check() {
	local msg=$1
	shift
	if "$@"; then
		PASS=$((PASS + 1))
		printf '  PASS  %s\n' "$msg"
	else
		FAIL=$((FAIL + 1))
		printf '  FAIL  %s\n' "$msg"
	fi
}
fresh() {
	printf '\n== %s ==\n' "$1"
	rm -rf "$BACKUP_ROOT" "$STORAGE_SRC" "$MINIO_SRC"
	mkdir -p "$STORAGE_SRC" "$MINIO_SRC/bucket"
	echo photo >"$STORAGE_SRC/photo"
	echo object >"$MINIO_SRC/bucket/object"
	: >"$CHOWN_LOG"
	: >"$PSQL_LOG"
}
backup() { sh "$ROOT/deploy/backup/backup.sh" once >"$WORK/out" 2>&1; }
restore() { sh "$ROOT/deploy/backup/restore.sh" "$1" --yes >"$WORK/out" 2>&1; }
logged() { grep -qF -- "$2" "$1"; }
not_logged() { ! grep -qF -- "$2" "$1"; }

fresh "a successful backup is reported to the app"
check "exits 0" backup
check "stores the heartbeat row" logged "$PSQL_LOG" "'system.backup_heartbeat'"
check "a local backup is not called off-site" logged "$PSQL_LOG" '"offsite":false'

fresh "a backup while the off-site service uploads"
date -u +%s >"$OFFSITE_MARKER"
check "exits 0" backup
check "is reported as off-site" logged "$PSQL_LOG" '"offsite":true'

fresh "a backup after off-site uploads stopped"
echo $(($(date -u +%s) - 27 * 3600)) >"$OFFSITE_MARKER"
check "exits 0" backup
rm "$OFFSITE_MARKER"
check "is not reported as off-site" logged "$PSQL_LOG" '"offsite":false'

fresh "a failed backup is not reported as a good one"
rm -rf "$STORAGE_SRC"
check "exits non-zero" eval '! backup'
check "stores nothing" test ! -s "$PSQL_LOG"

fresh "a backup is still good when the report cannot be stored"
export STUB_PSQL_FAIL=1
check "exits 0" backup
unset STUB_PSQL_FAIL
check "says so" logged "$WORK/out" "could not store the backup time"

fresh "restore keeps the MinIO owners"
backup
: >"$CHOWN_LOG"
rm "$STORAGE_SRC/photo" "$MINIO_SRC/bucket/object"
mkdir -p "$BACKUP_ROOT/daily/20990102T030405Z" "$BACKUP_ROOT/daily/20990203T030405Z" "$BACKUP_ROOT/weekly/2001-W01"
printf 'created=20990102T030405Z\n' >"$BACKUP_ROOT/daily/20990102T030405Z/MANIFEST"
printf 'created=20990203T030405Z\narchives_failed=storage\n' >"$BACKUP_ROOT/daily/20990203T030405Z/MANIFEST"
printf 'created=20010101T030405Z\n' >"$BACKUP_ROOT/weekly/2001-W01/MANIFEST"
: >"$PSQL_LOG"
taken=$(find "$BACKUP_ROOT/daily" -mindepth 1 -maxdepth 1 ! -name '2099*' -exec basename {} \;)
check "exits 0" restore "daily/$taken"
check "reports the newest complete set" logged "$PSQL_LOG" '"at":"2099-01-02T03:04:05Z"'
check "writes it before the swap" logged "$PSQL_LOG" "-d reeltor_restore"
check "uploads come back" test -f "$STORAGE_SRC/photo"
check "objects come back" test -f "$MINIO_SRC/bucket/object"
check "uploads belong to the app" logged "$CHOWN_LOG" "-R 1000:1000 $STORAGE_DST"
check "MinIO files are not given to the app" not_logged "$CHOWN_LOG" "1000:1000 $MINIO_DST"
check "MinIO volume gets the archived owner" logged "$CHOWN_LOG" "1001:1001 $MINIO_DST"

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[[ $FAIL == 0 ]]
