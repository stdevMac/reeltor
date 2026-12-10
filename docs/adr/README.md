# Architecture Decision Records

Short records of the architectural choices that shape Realtor and are expensive
to reverse. Each ADR states the context, the decision, and the concrete
trade-offs accepted.

| ADR | Decision |
| --- | --- |
| [0001](0001-clean-slate-apache-oss.md) | Clean-slate Apache-2.0 open-source monorepo with zero SaaS billing baggage and single genesis migration |
| [0002](0002-three-queue-redis-worker-topology.md) | Keep Redis 7, collapse 39 queues into 3 queues + 1 scheduler, and fold messaging into `reeltor-worker` |
| [0003](0003-local-and-s3-proxy-storage.md) | Default local disk storage plus same-origin Range media & HMAC upload proxy for local and private S3/MinIO |
| [0004](0004-provider-agnostic-ai-and-ken-burns.md) | Provider-agnostic OpenAI-compatible AI with no-model fallback and $0 local FFmpeg Ken-Burns default video |
| [0005](0005-standalone-scrypt-auth-and-encrypted-settings.md) | Standalone `scrypt` credentials auth, first-run `/setup`, and AES-256-GCM encrypted runtime settings |
| [0006](0006-free-messaging-stack.md) | Drop paid WhatsApp BSPs in favour of 2-way Web Chat, Telegram Bot, Meta Cloud API, and optional Evolution QR |

## Writing a New ADR

Create `docs/adr/NNNN-short-title.md` numbered one above the highest entry and
add a row to the table above:

```markdown
# NNNN. Decision title in the imperative

- Status: Proposed | Accepted | Superseded by NNNN
- Date: YYYY-MM-DD

## Context
## Decision
## Consequences
```
