<!--
Thanks for contributing to Realtor!
Please read CONTRIBUTING.md first and use Conventional Commits for the PR title:
  feat(media): add vertical Ken-Burns pan preset
  fix(deploy): verify backup checksum before atomic swap
Security fixes should follow SECURITY.md rather than opening a public PR.
-->

## Summary

<!-- Explain what this change does and why. -->

Closes #

## How it was tested

<!-- Paste the exact commands you ran and their results. Include screenshots for UI changes (blur any personal data). -->

## Checklist

- [ ] **Tests & typecheck**: `pnpm lint`, `pnpm -r --workspace-concurrency=1 typecheck`, and `TZ=America/Argentina/Buenos_Aires pnpm test` pass locally.
- [ ] **i18n parity**: any new user-facing copy is added across all 3 locales (`en`, `es-AR`, `pt-BR`) and uses `{brand}` instead of hardcoded brand names.
- [ ] **Zero-account default**: core workflows still boot and run cleanly with zero external API keys configured.
- [ ] **Schema**: database changes are hand-written SQL under `packages/db/migrations/` (never `db:push` or `db:generate` in production).
- [ ] **No secrets or personal data**: zero `.env` files, API keys, scraped commercial fixtures, or hardcoded domains in the diff.
- [ ] **Docs & Licensing**: relevant `docs/` / `deploy/` guides are updated and `bash scripts/licenses/check.sh` passes.
