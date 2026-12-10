#!/usr/bin/env bash
# Build a clean single-orphan-commit public Realtor repository from a git ref.
#
# Usage:
#   tools/oss-export/export.sh --target <outdir> [options]
#   tools/oss-export/export.sh [<ref>] <outdir> [options]
#
# Steps:
#   1. git archive <ref> into <outdir> (tracked files only, isolated git config)
#   2. Run fatal pre-publish gates 1..9 (tools/oss-export/lib/gates.mjs)
#   3. Unless --dry-run / --no-commit: create a fresh git repo on branch `main`
#      with a single orphan commit (`Initial public release`) and enforce
#      Gate 10 (`git rev-list --count HEAD === 1`, clean tree, zero remotes).
#
# NEVER pushes to any remote. Exit codes: 0 ok, 1 gate failed, 2 usage/config.
set -euo pipefail

unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY \
  GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_PREFIX GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL \
  GIT_AUTHOR_DATE GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL GIT_COMMITTER_DATE

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
GATES_JS="$SCRIPT_DIR/lib/gates.mjs"

usage() {
  cat <<'EOF'
usage: tools/oss-export/export.sh --target <outdir> [options]
       tools/oss-export/export.sh [<ref>] <outdir> [options]

options:
  --target DIR             new or empty output directory OUTSIDE the repository
  --ref REF                commit-ish to export (default: HEAD)
  --repo DIR               source git repository (default: current directory)
  --author "Name <email>"  author & committer for the single orphan commit
                           (default: "Realtor Release Bot <release@localhost>")
  --message MSG            commit message (default: "Initial public release")
  --max-file-mb N          max file size limit in MB (default: 10)
  --forbidden FILE         optional extra forbidden-strings rules file
  --report-dir DIR         report directory (default: <target>.export-report)
  --dry-run, --no-commit   archive and run all gates without creating a git repo
  -h, --help               show this help
EOF
}

die() {
  local code=$1
  shift
  printf 'oss-export: %s\n' "$*" >&2
  exit "$code"
}

say() { printf '==> %s\n' "$*"; }

REF="HEAD"
OUTDIR=""
REPO_DIR="$PWD"
AUTHOR="Realtor Release Bot <release@localhost>"
MESSAGE="Initial public release"
MAX_FILE_MB="10"
FORBIDDEN_FILE=""
REPORT_DIR=""
DRY_RUN=0
POSITIONALS=()

need_value() {
  [[ $# -ge 2 && -n "$2" ]] || die 2 "$1 needs a value"
}

while [[ $# -gt 0 ]]; do
  arg="$1"
  case "$arg" in
    --*=*)
      flag="${arg%%=*}"
      val="${arg#*=}"
      shift
      set -- "$flag" "$val" "$@"
      continue
      ;;
  esac
  case "$arg" in
    -h | --help) usage; exit 0 ;;
    --target) need_value "$@"; OUTDIR="$2"; shift 2 ;;
    --ref) need_value "$@"; REF="$2"; shift 2 ;;
    --repo) need_value "$@"; REPO_DIR="$2"; shift 2 ;;
    --author) need_value "$@"; AUTHOR="$2"; shift 2 ;;
    --message) need_value "$@"; MESSAGE="$2"; shift 2 ;;
    --max-file-mb) need_value "$@"; MAX_FILE_MB="$2"; shift 2 ;;
    --forbidden) need_value "$@"; FORBIDDEN_FILE="$2"; shift 2 ;;
    --report-dir) need_value "$@"; REPORT_DIR="$2"; shift 2 ;;
    --dry-run | --no-commit) DRY_RUN=1; shift ;;
    --push | --remote) die 2 "$arg is forbidden: export.sh never pushes to any remote" ;;
    -*) die 2 "unknown option: $arg (see --help)" ;;
    *) POSITIONALS+=("$arg"); shift ;;
  esac
done

if [[ -z "$OUTDIR" ]]; then
  case "${#POSITIONALS[@]}" in
    1) OUTDIR="${POSITIONALS[0]}" ;;
    2) REF="${POSITIONALS[0]}"; OUTDIR="${POSITIONALS[1]}" ;;
    *) usage >&2; die 2 "expected --target <outdir> or [<ref>] <outdir>" ;;
  esac
elif [[ "${#POSITIONALS[@]}" -gt 0 ]]; then
  die 2 "unexpected positional arguments with --target"
fi

# Validate author format "Name <email>"
if ! printf '%s' "$AUTHOR" | grep -Eq '^[^<>]+[[:space:]]<[^[:space:]@<>]+@[^[:space:]@<>]+>$'; then
  die 2 "--author must have the form \"Name <email>\""
fi
AUTHOR_NAME="$(printf '%s' "$AUTHOR" | sed 's/[[:space:]]*<[^>]*>$//')"
AUTHOR_EMAIL="$(printf '%s' "$AUTHOR" | sed 's/^.*<\([^>]*\)>$/\1/')"

case "$MAX_FILE_MB" in
  '' | *[!0-9.]*) die 2 "--max-file-mb must be a number" ;;
esac

command -v git >/dev/null 2>&1 || die 2 "git is required"
command -v node >/dev/null 2>&1 || die 2 "node is required"
command -v tar >/dev/null 2>&1 || die 2 "tar is required"

REPO="$(git -C "$REPO_DIR" rev-parse --show-toplevel 2>/dev/null)" || die 2 "not a git repository: $REPO_DIR"
REPO="$(cd "$REPO" && pwd -P)"
COMMON_DIR="$(cd "$REPO" && cd "$(git rev-parse --git-common-dir)" && pwd -P)"
MAIN_ROOT="$(dirname "$COMMON_DIR")"
COMMIT="$(git -C "$REPO" rev-parse --verify --quiet "${REF}^{commit}")" || die 2 "unknown ref: $REF"

if [[ -e "$OUTDIR" ]]; then
  [[ -d "$OUTDIR" ]] || die 2 "target exists and is not a directory: $OUTDIR"
  if [[ -n "$(ls -A "$OUTDIR")" ]]; then
    die 2 "target directory is not empty: $OUTDIR (use a fresh directory)"
  fi
else
  mkdir -p "$OUTDIR"
fi
OUT="$(cd "$OUTDIR" && pwd -P)"

case "$OUT/" in
  "$REPO/"* | "$MAIN_ROOT/"*) die 2 "target must be outside the repository ($OUT)" ;;
esac
case "$REPO/" in
  "$OUT/"*) die 2 "target must not contain the repository ($OUT)" ;;
esac

[[ -n "$REPORT_DIR" ]] || REPORT_DIR="${OUT}.export-report"
mkdir -p "$REPORT_DIR"
REPORT_DIR="$(cd "$REPORT_DIR" && pwd -P)"
case "$REPORT_DIR/" in
  "$OUT/"* | "$REPO/"* | "$MAIN_ROOT/"*) die 2 "--report-dir must be outside target and repository" ;;
esac

say "repo    $REPO"
say "ref     $REF ($COMMIT)"
say "target  $OUT"
say "reports $REPORT_DIR"
say "author  $AUTHOR"

# Step 1: Export tracked content via git archive (isolated from global config)
GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_ATTR_NOSYSTEM=1 \
  git -C "$REPO" -c core.attributesFile=/dev/null -c core.autocrlf=false -c core.eol=lf \
  archive --format=tar "$COMMIT" | tar -xf - -C "$OUT"

FILE_COUNT="$(find "$OUT" ! -type d | wc -l | tr -d ' ')"
say "archived $FILE_COUNT tracked paths from $REF"

# Step 2: Run fatal pre-publish gates 1..9
say "running fatal pre-publish gates (1..9)"
GATE_ARGS=(
  --root "$OUT"
  --report-dir "$REPORT_DIR"
  --max-file-mb "$MAX_FILE_MB"
  --author "$AUTHOR"
  --message "$MESSAGE"
)
if [[ -n "$FORBIDDEN_FILE" ]]; then
  [[ -f "$FORBIDDEN_FILE" ]] || die 2 "forbidden rules file not found: $FORBIDDEN_FILE"
  GATE_ARGS+=(--forbidden "$FORBIDDEN_FILE")
fi

set +e
node "$GATES_JS" "${GATE_ARGS[@]}"
GATE_RC=$?
set -e

if [[ $GATE_RC -ne 0 ]]; then
  {
    echo "result: FAILED (gate exit $GATE_RC); nothing committed"
    echo "ref: $REF $COMMIT"
    echo "target: $OUT"
  } >"$REPORT_DIR/summary.txt"
  die "$GATE_RC" "one or more fatal gates failed; nothing committed. Inspect $OUT and $REPORT_DIR/gates.json"
fi

if [[ $DRY_RUN -eq 1 ]]; then
  echo "  [PASS] gate 10-orphan-commit (dry-run validated author & message; no git repo created)"
  {
    echo "result: PASS (--dry-run; no repository created)"
    echo "ref: $REF $COMMIT"
    echo "target: $OUT"
    echo "files: $FILE_COUNT"
  } >"$REPORT_DIR/summary.txt"
  say "all 10 gates passed (--dry-run)"
  exit 0
fi

# Step 3: Gate 10 — fresh single orphan commit on branch main, zero remotes
gitx() {
  GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 git --literal-pathspecs -C "$OUT" \
    -c core.excludesFile=/dev/null -c core.hooksPath=/dev/null -c commit.gpgSign=false \
    -c core.autocrlf=false -c core.safecrlf=false "$@"
}

GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 git init -q --template= "$OUT"
gitx symbolic-ref HEAD refs/heads/main
(cd "$OUT" && find . -path ./.git -prune -o ! -type d -print0) |
  gitx add --pathspec-from-file=- --pathspec-file-nul

STAGED="$(gitx ls-files | wc -l | tr -d ' ')"
[[ "$STAGED" == "$FILE_COUNT" ]] || die 1 "staged $STAGED paths but tree has $FILE_COUNT; refusing to commit"

GIT_AUTHOR_NAME="$AUTHOR_NAME" GIT_AUTHOR_EMAIL="$AUTHOR_EMAIL" \
  GIT_COMMITTER_NAME="$AUTHOR_NAME" GIT_COMMITTER_EMAIL="$AUTHOR_EMAIL" \
  gitx commit -q --no-verify --no-gpg-sign -m "$MESSAGE"

COUNT="$(gitx rev-list --count HEAD)"
[[ "$COUNT" == "1" ]] || die 1 "gate 10 failed: expected 1 orphan commit, got $COUNT"
[[ -z "$(gitx remote)" ]] || die 1 "gate 10 failed: export repository unexpectedly has a remote"
[[ -z "$(gitx status --porcelain=v1 --ignored --untracked-files=all)" ]] || die 1 "gate 10 failed: working tree is not clean after commit"

HEAD_SHA="$(gitx rev-parse HEAD)"
echo "  [PASS] gate 10-orphan-commit ($HEAD_SHA, 1 commit, 0 remotes)"
{
  echo "result: EXPORTED"
  echo "ref: $REF $COMMIT"
  echo "target: $OUT"
  echo "commit: $HEAD_SHA"
  echo "files: $STAGED"
} >"$REPORT_DIR/summary.txt"

say "exported $STAGED files as a single orphan commit ($HEAD_SHA) on branch main"
say "nothing pushed — pushing to a public remote is an owner-only manual step"
