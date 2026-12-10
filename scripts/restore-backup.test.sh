#!/usr/bin/env sh
# Unit tests for restore-backup.sh — mock pg_restore/psql/sha256sum via PATH.
set -eu

ROOT="$(CDPATH= cd -- "$(dirname "$0")" && pwd)"
RESTORE_SH="${ROOT}/restore-backup.sh"
PASS=0
FAIL=0

assert_pass() {
  msg="$1"
  PASS=$((PASS + 1))
  printf '  PASS  %s\n' "$msg"
}

assert_fail_msg() {
  msg="$1"
  FAIL=$((FAIL + 1))
  printf '  FAIL  %s\n' "$msg"
}

run_restore() {
  # env vars already exported by caller
  set +e
  sh "$RESTORE_SH" >"$CASE/stdout" 2>"$CASE/stderr"
  status=$?
  set -e
  return "$status"
}

new_case() {
  name="$1"
  printf '\n== %s ==\n' "$name"
  CASE="$(mktemp -d "${TMPDIR:-/tmp}/restore-test.XXXXXX")"
  export TOOL_CALLS="${CASE}/normal-tool-calls"
  : >"$TOOL_CALLS"
  BIN="${CASE}/bin"
  mkdir -p "$BIN"
  export PATH="${BIN}:${PATH}"
  export RESTORE_ALLOW=1
  export RESTORE_ENVIRONMENT=staging
  export RESTORE_EXPECTED_HOST=db.staging.test
  export DATABASE_URL="postgres://reeltor:reeltor@db.staging.test:5432/postgres"
  ARCHIVE="${CASE}/sample.dump"
  SUM="${CASE}/sample.dump.sha256"
  printf 'FAKE_ARCHIVE_CONTENT\n' >"$ARCHIVE"
  # real checksum of archive content for happy path
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$ARCHIVE" >"$SUM"
  else
    shasum -a 256 "$ARCHIVE" >"$SUM"
  fi
  export BACKUP_ARCHIVE="$ARCHIVE"
  export BACKUP_CHECKSUM="$SUM"
  export TARGET_DATABASE="reeltor_restore_test1"
  unset SKIP_CREATE_DB
  export VERIFY_ONLY=0
  export EXPECT_MIN_TABLES=1
}

install_refusal_traps() {
  : >"${CASE}/tool-calls"
  for tool in pg_restore psql rclone; do
    tool_name="$tool"
    printf '#!/usr/bin/env sh\nprintf "%%s\\n" "%s" >>"%s"\nexit 97\n' \
      "$tool_name" "${CASE}/tool-calls" >"${BIN}/${tool_name}"
    chmod +x "${BIN}/${tool_name}"
  done
}

assert_no_tool_calls() {
  if [ ! -s "${CASE}/tool-calls" ]; then
    assert_pass "$1"
  else
    assert_fail_msg "$1 (called: $(tr '\n' ' ' <"${CASE}/tool-calls"))"
  fi
}

cleanup_case() {
  rm -rf "$CASE"
}

install_happy_tools() {
  cat >"${BIN}/pg_restore" <<'EOF'
#!/usr/bin/env sh
# --list succeeds; full restore succeeds
exit 0
EOF
  chmod +x "${BIN}/pg_restore"

cat >"${BIN}/psql" <<'EOF'
#!/usr/bin/env sh
# emulate SELECT existence (empty), CREATE DATABASE, and table count
sql=""
while [ $# -gt 0 ]; do
  case "$1" in
    -c|-Atc) shift; sql="$1" ;;
  esac
  shift || true
done
printf 'psql:%s\n' "$sql" >>"$TOOL_CALLS"
# Avoid shell case patterns with parentheses (count(*)).
if printf '%s' "$sql" | grep -q 'pg_database'; then
  # not exists → empty stdout
  exit 0
fi
if printf '%s' "$sql" | grep -q 'CREATE DATABASE'; then
  exit 0
fi
if printf '%s' "$sql" | grep -q 'information_schema.tables'; then
  printf '12\n'
  exit 0
fi
exit 0
EOF
  chmod +x "${BIN}/psql"
}

# --- tests ---

new_case "skip-create bypass refuses before tools"
install_refusal_traps
export SKIP_CREATE_DB=1
if run_restore; then
  assert_fail_msg "SKIP_CREATE_DB=1 should fail"
else
  assert_pass "skip-create bypass fails"
fi
assert_no_tool_calls "skip-create bypass reaches no external tool"
cleanup_case

new_case "missing authorization refuses before tools"
install_refusal_traps
unset RESTORE_ALLOW
if run_restore; then
  assert_fail_msg "missing RESTORE_ALLOW should fail"
else
  assert_pass "missing RESTORE_ALLOW fails"
fi
assert_no_tool_calls "missing allow reaches no external tool"
cleanup_case

new_case "wrong environment refuses before tools"
install_refusal_traps
export RESTORE_ENVIRONMENT=production
if run_restore; then
  assert_fail_msg "RESTORE_ENVIRONMENT=production should fail"
else
  assert_pass "wrong environment fails"
fi
assert_no_tool_calls "wrong environment reaches no external tool"
cleanup_case

new_case "missing expected host refuses before tools"
install_refusal_traps
unset RESTORE_EXPECTED_HOST
if run_restore; then
  assert_fail_msg "missing RESTORE_EXPECTED_HOST should fail"
else
  assert_pass "missing expected host fails"
fi
assert_no_tool_calls "missing expected host reaches no external tool"
cleanup_case

new_case "mismatched database host refuses before tools"
install_refusal_traps
export RESTORE_EXPECTED_HOST=db.other.test
if run_restore; then
  assert_fail_msg "mismatched DATABASE_URL host should fail"
else
  assert_pass "mismatched database host fails"
fi
assert_no_tool_calls "host mismatch reaches no external tool"
cleanup_case

for hostile_target in \
  'reeltor_restore_bad"quote' \
  'reeltor_restore_bad;drop' \
  'reeltor_restore_bad-name' \
  'reeltor_restore_bad name'
do
  new_case "hostile target refuses before tools"
  install_refusal_traps
  export TARGET_DATABASE="$hostile_target"
  if run_restore; then
    assert_fail_msg "hostile TARGET_DATABASE should fail: $hostile_target"
  else
    assert_pass "hostile target fails: $hostile_target"
  fi
  assert_no_tool_calls "hostile target reaches no external tool"
  cleanup_case
done

new_case "happy path isolated restore"
install_happy_tools
if run_restore; then
  assert_pass "happy path exits 0"
  if grep -q 'pg_database' "$TOOL_CALLS" && grep -q 'CREATE DATABASE' "$TOOL_CALLS"; then
    assert_pass "happy path probes nonexistence and creates a fresh target"
  else
    assert_fail_msg "happy path must probe and create a fresh target"
  fi
else
  assert_fail_msg "happy path should succeed (see $CASE/stderr)"
  cat "$CASE/stderr" >&2 || true
fi
cleanup_case

new_case "postgresql URL form matches explicit host"
export DATABASE_URL="postgresql://reeltor:reeltor@db.staging.test:5432/postgres?sslmode=require"
install_happy_tools
if run_restore; then
  assert_pass "postgresql URL form exits 0"
else
  assert_fail_msg "postgresql URL form should succeed"
fi
cleanup_case

new_case "rejects production database name"
export TARGET_DATABASE=reeltor
install_happy_tools
if run_restore; then
  assert_fail_msg "should refuse TARGET_DATABASE=reeltor"
else
  assert_pass "refuses production name reeltor"
fi
cleanup_case

new_case "rejects non reeltor_restore_ prefix"
export TARGET_DATABASE=staging_copy
install_happy_tools
if run_restore; then
  assert_fail_msg "should refuse non-prefix target"
else
  assert_pass "refuses non reeltor_restore_* target"
fi
cleanup_case

new_case "checksum mismatch fails closed"
install_happy_tools
printf '0000000000000000000000000000000000000000000000000000000000000000  sample.dump\n' >"$SUM"
if run_restore; then
  assert_fail_msg "checksum mismatch should fail"
else
  assert_pass "checksum mismatch fails"
fi
cleanup_case

new_case "corrupt archive list fails"
cat >"${BIN}/pg_restore" <<'EOF'
#!/usr/bin/env sh
echo "bad archive" >&2
exit 1
EOF
chmod +x "${BIN}/pg_restore"
cat >"${BIN}/psql" <<'EOF'
#!/usr/bin/env sh
exit 0
EOF
chmod +x "${BIN}/psql"
if run_restore; then
  assert_fail_msg "corrupt archive should fail"
else
  assert_pass "corrupt archive fails before create/restore"
fi
cleanup_case

new_case "VERIFY_ONLY does not create db"
install_happy_tools
export VERIFY_ONLY=1
unset RESTORE_ALLOW
unset RESTORE_ENVIRONMENT
unset RESTORE_EXPECTED_HOST
unset DATABASE_URL
unset TARGET_DATABASE
# poison psql create path
cat >"${BIN}/psql" <<'EOF'
#!/usr/bin/env sh
echo "psql should not run CREATE in VERIFY_ONLY" >&2
exit 99
EOF
chmod +x "${BIN}/psql"
if run_restore; then
  assert_pass "VERIFY_ONLY exits 0 without psql"
else
  assert_fail_msg "VERIFY_ONLY should succeed with checksum+list only"
fi
cleanup_case

new_case "existing target database fails closed"
install_happy_tools
cat >"${BIN}/psql" <<'EOF'
#!/usr/bin/env sh
sql=""
while [ $# -gt 0 ]; do
  case "$1" in
    -Atc|-c) shift; sql="$1" ;;
  esac
  shift || true
done
if printf '%s' "$sql" | grep -q 'pg_database'; then
  printf '1\n'
  exit 0
fi
exit 0
EOF
chmod +x "${BIN}/psql"
if run_restore; then
  assert_fail_msg "existing target should fail"
else
  assert_pass "refuses restore into existing database"
fi
cleanup_case

new_case "accepts the prod-isolated environment label"
install_happy_tools
export RESTORE_ENVIRONMENT=prod-isolated
export RESTORE_EXPECTED_HOST=postgres
export DATABASE_URL="postgres://reeltor:reeltor@postgres:5432/postgres"
if run_restore; then
  assert_pass "prod-isolated restore into a fresh reeltor_restore_* target succeeded"
else
  assert_fail_msg "prod-isolated was refused: $(cat "$CASE/stderr")"
fi
cleanup_case

new_case "still refuses an unknown environment label"
install_refusal_traps
export RESTORE_ENVIRONMENT=production
if run_restore; then
  assert_fail_msg "accepted RESTORE_ENVIRONMENT=production"
else
  grep -q "RESTORE_ENVIRONMENT" "$CASE/stderr" \
    && assert_pass "refused with the environment reason" \
    || assert_fail_msg "refused for the wrong reason"
fi
cleanup_case

new_case "prod-isolated still refuses the production database name"
install_refusal_traps
export RESTORE_ENVIRONMENT=prod-isolated
export TARGET_DATABASE=reeltor
if run_restore; then
  assert_fail_msg "accepted TARGET_DATABASE=reeltor under prod-isolated"
else
  assert_pass "target-name grammar still enforced under prod-isolated"
fi
cleanup_case

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
