# Licence Tooling

Realtor is licensed under the Apache License, Version 2.0 (`LICENSE`), with
third-party attributions in `NOTICE` and full weak/strong copyleft reference
texts in `LICENSES/`.

| File | Purpose |
| --- | --- |
| `check.sh` | Master compliance gate: canonical Apache-2.0 `LICENSE`, required legal files, `NOTICE` coverage, bundled SIL OFL fonts, CC0 music, and production pnpm dependencies. |
| `pnpm-licenses.mjs` | Parses `pnpm-lock.yaml` v9 production closure across `apps/*` and `packages/*`, enforces zero forbidden packages, and checks installed `package.json` SPDX expressions + `NOTICE` files. |
| `pnpm-overrides.tsv` | Reviewed `allow` / `license` overrides for non-permissive production dependencies (`satori`, `@img/sharp-libvips-*`, `caniuse-lite`, `@sentry/cli*`). |
| `lib.sh` | Shared shell helpers (`lic_check_canonical_apache`, `lic_check_required_files`, `lic_notice_names`). |

## Usage

```bash
# Run all licence and compliance gates
bash scripts/licenses/check.sh

# Require node_modules/.pnpm to be installed (used in CI after pnpm install)
bash scripts/licenses/check.sh --require-installed

# Print a Markdown table of production dependencies
node scripts/licenses/pnpm-licenses.mjs report
```

## Policy

| Class | Licences | Result |
| --- | --- | --- |
| Permissive | MIT, ISC, Apache-2.0, BSD-2/3-Clause, 0BSD, CC0-1.0, Unlicense, Zlib, ... | Allowed |
| Review | MPL-2.0, LGPL-3.0, CC-BY-4.0, FSL-1.1, unknown | Allowed only with an exact `allow` row in `pnpm-overrides.tsv` and attribution in `NOTICE` |
| Forbidden | GPL, AGPL, SSPL, BUSL, CC `*-NC` / `*-ND`, Commons-Clause, UNLICENSED | Always fails |

Additionally, `ffmpeg-static`, `@ffmpeg-installer/*`, `@ffprobe-installer/*`,
`@kapso/whatsapp-cloud-api`, and `stripe` are explicitly forbidden in production
dependencies. The worker container invokes Alpine Linux's `/usr/bin/ffmpeg` OS
binary strictly across a process boundary.
