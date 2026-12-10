# Getting Help

Realtor is open-source, community-maintained software with no commercial support
SLA. Maintainers and users answer questions publicly on a best-effort basis.

## Where to Ask

| Need | Channel |
| --- | --- |
| Installing, configuring, or self-hosting Realtor | GitHub Discussions (Q&A) |
| Feature ideas, workflow feedback, or show-and-tell | GitHub Discussions (Ideas / Show & Tell) |
| Reproducible bug in code or deployment templates | GitHub Issues (Bug Report) |
| Security vulnerability | **Never in public.** Follow [SECURITY.md](SECURITY.md) |
| Code of Conduct concern | Follow [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) |

## Before Asking

1. Check [README.md](README.md) and the self-hosting manual in
   [docs/self-hosting/](docs/self-hosting/README.md), especially
   [docs/self-hosting/troubleshooting.md](docs/self-hosting/troubleshooting.md).
2. Search existing issues and discussions to see if your question is already
   answered.
3. Verify `/api/health` and `/api/ready` responses and inspect container logs
   (`docker compose logs web worker`).

## What to Include

- Realtor version (release tag or commit SHA) and deployment method (`install.sh`
  VPS, manual Docker Compose, Render, Railway, Coolify, Dokploy, or local dev).
- What you expected to happen versus what actually happened.
- Relevant `web` and `worker` log excerpts and non-secret output from
  `GET /api/instance` and `GET /api/ready`.
- **Redact all secrets and PII** before posting: `AUTH_SECRET`, database/Redis
  passwords, API keys, webhook tokens, buyer phone numbers, and emails.
