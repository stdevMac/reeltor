# Cleanroom OSS Export (`tools/oss-export`)

Builds a clean, single-orphan-commit public Realtor repository from any git ref
and enforces **10 fatal pre-publish gates** before committing. It **never**
pushes to any remote.

## Usage

```bash
# Dry-run: export tracked files and run all 10 gates without creating a git repo
./tools/oss-export/export.sh --target /tmp/reeltor-public-check --dry-run

# Full cleanroom export with a fresh single orphan commit on `main`
rm -rf /tmp/reeltor-public /tmp/reeltor-public.export-report
./tools/oss-export/export.sh --target /tmp/reeltor-public \
  --author "Realtor Release Bot <release@localhost>"
```

## The 10 Fatal Pre-Publish Gates

| # | Gate | What it enforces |
| --- | --- | --- |
| 1 | `1-secrets` | Runs `gitleaks` (when installed) **plus** a built-in regex scanner for private keys, AWS/GitHub/OpenAI/OpenRouter/Stripe/Resend/Google/Telegram/Slack tokens. |
| 2 | `2-forbidden-raw` | Fails on forbidden SaaS domains, personal identities, local paths, AWS account IDs, or private org references across paths, text files, commit author, and commit message. |
| 3 | `3-forbidden-base64` | Decodes printable base64 runs (≥16 chars) in text files and re-runs all forbidden string rules on decoded payloads. |
| 4 | `4-image-metadata` | Parses PNG `tEXt`/`zTXt`/`iTXt` chunks (inflating compressed chunks), WebP `EXIF`/`XMP` chunks, and SVG XML for forbidden strings. |
| 5 | `5-max-file-size` | Rejects any file exceeding `--max-file-mb` (default `10` MB). |
| 6 | `6-legal-files` | Verifies byte-identical canonical Apache-2.0 `LICENSE` (`lib/apache-2.0.txt`) plus non-empty `NOTICE`, `TRADEMARKS.md`, `LICENSES/LGPL-3.0.txt`, and `LICENSES/GPL-3.0.txt`. |
| 7 | `7-no-secret-files` | Rejects tracked `.env`, `.env.local`, `.env.*` (except `*.example`), `.envrc`, `.envs/`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`. |
| 8 | `8-clean-deps-assets` | Rejects Mixkit references, oversized scraped portal HTML fixtures, and banned packages (`ffmpeg-static`, `@ffmpeg-installer/*`, `@ffprobe-installer/*`, `@kapso/whatsapp-cloud-api`, `stripe`). |
| 9 | `9-markdown-links` | Verifies internal relative markdown links across `README.md` and `docs/**/*.md` stay inside the repo and resolve to existing files. |
| 10 | `10-orphan-commit` | Creates a fresh git repository on `main` with `git rev-list --count HEAD === 1`, clean author/committer, clean working tree, and zero remotes. |

## Reports & Exit Codes

Reports are written outside the exported tree to `<target>.export-report/` (or
`--report-dir`):

- `gates.json` — structured per-gate pass/fail results and findings
- `summary.txt` — overall status, source ref/SHA, file count, and export commit SHA

Exit codes: `0` passed/exported, `1` fatal gate failed (nothing committed), `2`
usage or configuration error.

## Owner-Only Push Step

`export.sh` explicitly rejects `--push` and `--remote`. After inspecting the
exported tree and running a cleanroom build/test verification inside `<target>`,
the repository owner pushes manually from `<target>`.
