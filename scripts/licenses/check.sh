#!/usr/bin/env bash
# Licence & compliance gate for what Realtor ships:
#   1. Canonical Apache-2.0 LICENSE SHA-256 check.
#   2. Required legal files: LICENSE, NOTICE, TRADEMARKS.md, LICENSES/{LGPL,GPL}-3.0.txt,
#      docs/licensing/THIRD_PARTY_LICENSES.md.
#   3. Root NOTICE coverage: @aws-sdk/client-s3, satori (MPL-2.0), sharp-libvips (LGPL-3.0),
#      caniuse-lite (CC-BY-4.0), SIL OFL 1.1 fonts, CC0-1.0 music tracks, and Alpine
#      worker OS package ffmpeg (GPL-3.0, distinct process boundary).
#   4. Bundled fonts: every tracked font directory carries OFL.txt or LICENSE*.
#   5. Bundled music: packages/media/assets/music/LICENSES.md declares CC0-1.0 and
#      zero non-redistributable Mixkit references remain.
#   6. Production pnpm dependencies via pnpm-licenses.mjs (zero GPL/AGPL/SSPL/BUSL,
#      zero ffmpeg-static / @ffmpeg-installer/* / @ffprobe-installer/* / stripe / kapso).
#
# Usage: scripts/licenses/check.sh [--require-installed]
set -euo pipefail

# shellcheck source=scripts/licenses/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

pnpm_args=()
for arg in "$@"; do
  case "$arg" in
    --require-installed) pnpm_args+=(--require-installed) ;;
    -h | --help)
      sed -n '2,16p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) lic_die "unknown argument: $arg" ;;
  esac
done

check_notice() {
  local notice="$LIC_ROOT/NOTICE"
  local missing=0
  local tokens=(
    "satori"
    "MPL-2.0"
    "sharp-libvips"
    "LGPL-3.0"
    "caniuse-lite"
    "Creative Commons Attribution 4.0"
    "@aws-sdk/client-s3"
    "Inter"
    "Prata"
    "Barlow Condensed"
    "Archivo Black"
    "CC0-1.0"
    "ffmpeg"
    "GPL-3.0"
  )
  local token
  for token in "${tokens[@]}"; do
    if ! grep -qF "$token" "$notice"; then
      lic_log "NOTICE is missing required attribution/section for: $token"
      missing=1
    fi
  done
  [[ $missing -eq 0 ]] || lic_die "root NOTICE is incomplete"
  lic_log "NOTICE attributions: ok"
}

check_fonts() {
  local fonts dir missing=0
  fonts="$(git -C "$LIC_ROOT" ls-files -- '*.ttf' '*.otf' '*.woff' '*.woff2' '*.ttc')" ||
    lic_die "git ls-files failed"
  while IFS= read -r dir; do
    [[ -n "$dir" ]] || continue
    if ! compgen -G "$LIC_ROOT/$dir/OFL*.txt" >/dev/null && ! compgen -G "$LIC_ROOT/$dir/LICENSE*" >/dev/null; then
      lic_log "font directory without OFL.txt/LICENSE: $dir"
      missing=1
    fi
  done <<<"$(sed -e '/^$/d' -e '/\//!s/.*/./' -e 's#/[^/]*$##' <<<"$fonts" | sort -u)"

  local expected_ofls=(
    "packages/media/fonts/OFL.txt"
    "packages/media/fonts/OFL-Prata.txt"
    "packages/media/fonts/OFL-BarlowCondensed.txt"
    "packages/media/fonts/OFL-ArchivoBlack.txt"
  )
  local ofl
  for ofl in "${expected_ofls[@]}"; do
    if [[ ! -s "$LIC_ROOT/$ofl" ]]; then
      lic_log "missing font license text: $ofl"
      missing=1
    fi
  done
  [[ $missing -eq 0 ]] || lic_die "bundled fonts are missing licence texts"
  lic_log "fonts: ok"
}

check_music() {
  local music_lic="$LIC_ROOT/packages/media/assets/music/LICENSES.md"
  [[ -s "$music_lic" ]] || lic_die "missing packages/media/assets/music/LICENSES.md"
  grep -q 'CC0' "$music_lic" || lic_die "music LICENSES.md does not declare CC0"
  if git -C "$LIC_ROOT" grep -qi 'mixkit' -- packages/ apps/ 2>/dev/null; then
    lic_die "found prohibited Mixkit reference in packages/ or apps/"
  fi
  lic_log "music assets: ok (CC0-1.0, zero Mixkit references)"
}

check_pnpm() {
  command -v node >/dev/null 2>&1 || lic_die "node is not on PATH"
  node "$LIC_DIR/pnpm-licenses.mjs" check "${pnpm_args[@]+"${pnpm_args[@]}"}" ||
    lic_die "production pnpm dependency licence check failed"
}

lic_check_canonical_apache
lic_check_required_files
check_notice
check_fonts
check_music
check_pnpm
lic_log "all licence checks passed"
