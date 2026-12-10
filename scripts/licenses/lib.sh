# shellcheck shell=bash
# Shared helpers for scripts/licenses/check.sh. Source it; do not run it.

LIC_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck disable=SC2034 # used by scripts that source this file
LIC_DIR="$LIC_ROOT/scripts/licenses"
# Canonical SHA-256 of the verbatim Apache License, Version 2.0 text.
LIC_APACHE2_SHA256="cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"

lic_log() { printf 'licenses: %s\n' "$*" >&2; }
lic_die() { printf 'licenses: FAIL: %s\n' "$*" >&2; exit 1; }

lic_sha256() {
  local file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  else
    node -e '
      const fs = require("node:fs");
      const crypto = require("node:crypto");
      const data = fs.readFileSync(process.argv[1]);
      process.stdout.write(crypto.createHash("sha256").update(data).digest("hex") + "\n");
    ' "$file"
  fi
}

# lic_notice_names FILE NAME: true when NAME (an npm package name or component
# identifier) appears in FILE as a standalone token, not inside a longer name.
lic_notice_names() {
  local file="$1" name="$2" esc chars='A-Za-z0-9._~@/-'
  esc="$(printf '%s' "$name" | sed 's/[][\.*^$()+?{}|]/\\&/g')"
  grep -qE "(^|[^$chars]|://)$esc(\\.?([^$chars]|\$))" "$file"
}

lic_check_canonical_apache() {
  local license_file="$LIC_ROOT/LICENSE"
  [[ -f "$license_file" ]] || lic_die "missing root LICENSE file"
  local actual
  actual="$(lic_sha256 "$license_file")"
  if [[ "$actual" != "$LIC_APACHE2_SHA256" ]]; then
    lic_die "root LICENSE SHA-256 mismatch (got $actual, expected canonical Apache-2.0 $LIC_APACHE2_SHA256)"
  fi
  lic_log "LICENSE: canonical Apache-2.0 verified ($actual)"
}

lic_check_required_files() {
  local rel missing=0
  local required=(
    "LICENSE"
    "NOTICE"
    "TRADEMARKS.md"
    "LICENSES/LGPL-3.0.txt"
    "LICENSES/GPL-3.0.txt"
    "docs/licensing/THIRD_PARTY_LICENSES.md"
  )
  for rel in "${required[@]}"; do
    if [[ ! -s "$LIC_ROOT/$rel" ]]; then
      lic_log "missing or empty required legal file: $rel"
      missing=1
    fi
  done
  [[ $missing -eq 0 ]] || lic_die "required legal files are missing"
  lic_log "required legal files: ok"
}
