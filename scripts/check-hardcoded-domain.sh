#!/usr/bin/env bash
# Hardcoded SaaS domain, personal identity, and legacy leak guard.
#
# Scans tracked repository files (excluding this script itself and the
# tools/oss-export/ blocklist/test definitions) for prohibited SaaS domains,
# personal identifiers, AWS account IDs, and private repo references.
#
# Usage:
#   scripts/check-hardcoded-domain.sh [--release]
#
# Without --release, reports findings and exits 1 on matches.
# With --release, enforces strict release mode (also fails on founder.webp
# binary assets tracked in git).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RELEASE_MODE=0

for arg in "$@"; do
  case "$arg" in
    --release) RELEASE_MODE=1 ;;
    -h | --help)
      sed -n '2,14p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      printf 'check-hardcoded-domain: unknown argument: %s\n' "$arg" >&2
      exit 2
      ;;
  esac
done

PATTERNS=(
  'tryrealtor\.app'
  'info@tryrealtor\.app'
  'opsprint\.ai'
  '303974373080'
  'Marcos Maceo'
  '/Users/maceo'
  'founder\.webp'
  'cal\.com/opsprint'
  'blockvantage/reeltor-reachout'
)

EXCLUDES=(
  ':!scripts/check-hardcoded-domain.sh'
  ':!tools/oss-export/*'
  ':!pnpm-lock.yaml'
)

hits=0

for pat in "${PATTERNS[@]}"; do
  if [[ "$pat" == 'tryrealtor\.app' ]]; then
    # Surgical exemption: allow https://tryrealtor.app and https://demo.tryrealtor.app
    # links ONLY in README.md. All other files, emails (info@tryrealtor.app), http://,
    # and other subdomains remain strictly blocked.
    matches="$(git -C "$ROOT" grep -nI -E "$pat" -- . "${EXCLUDES[@]}" ':!README.md' 2>/dev/null || true)"
    readme_matches="$(git -C "$ROOT" grep -nI -E "$pat" -- README.md 2>/dev/null \
      | sed -E 's#https://(demo\.)?tryrealtor\.app(/[^[:space:])"'\''<>]*)?##g' \
      | grep -E "$pat" || true)"
    if [[ -n "$readme_matches" ]]; then
      matches="${matches:+${matches}$'\n'}${readme_matches}"
    fi
  else
    matches="$(git -C "$ROOT" grep -nI -E "$pat" -- . "${EXCLUDES[@]}" 2>/dev/null || true)"
  fi
  if [[ -n "$matches" ]]; then
    printf 'FAIL [%s]:\n%s\n\n' "$pat" "$matches" >&2
    hits=$((hits + 1))
  fi
done

if [[ $RELEASE_MODE -eq 1 ]]; then
  bad_paths="$(git -C "$ROOT" ls-files | grep -E '(^|/)founder\.webp$' || true)"
  if [[ -n "$bad_paths" ]]; then
    printf 'FAIL [tracked binary asset]:\n%s\n\n' "$bad_paths" >&2
    hits=$((hits + 1))
  fi
fi

if [[ $hits -gt 0 ]]; then
  printf 'check-hardcoded-domain: FAIL (%d rule(s) triggered)\n' "$hits" >&2
  exit 1
fi

printf 'check-hardcoded-domain: ok (0 leaks found%s)\n' "$([[ $RELEASE_MODE -eq 1 ]] && printf ', --release')"
