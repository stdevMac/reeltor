# @reeltor/evals

Eval harness for the WhatsApp AI concierge (promptfoo over the real
buildPrompt → classifyResponse pipeline). See
`docs/superpowers/plans/2026-06-06-ai-evals.md`.

It also includes a compact promptfoo harness for marketing captions
(`promptfoo-marketing.yaml`) and dual-chatbot assistant evals
(`promptfoo-assistant.yaml` / `pnpm eval:assistant:live`) that exercise the
real `@reeltor/agent` loop with intent-tagged cases in `cases/assistant/`.

`promptfoo-messages-compare.yaml` is a non-CI bakeoff for the production
buyer-message path. It compares `openai/gpt-5.6-luna`,
`google/gemini-2.5-flash`, and `deepseek/deepseek-v4-flash-0731` over the full
concierge case suite, using the same runtime prompt builder, OpenRouter client,
JSON schema, parser, and post-answer backstops as production. Luna is configured
with `requireParametersForSchema: false`: direct OpenRouter canaries showed Luna
accepts `response_format: json_schema`, but OpenRouter filters out the endpoint
when `provider.require_parameters=true` is also sent. DeepSeek is kept on the
same JSON-schema path as Gemini after direct OpenRouter canaries confirmed
`response_format: json_schema` works for `deepseek/deepseek-v4-flash-0731`;
older account privacy/data-policy guardrails may still make that provider
unavailable in some workspaces. The comparison config uses longer OpenRouter
timeouts/retry budgets than production so a bakeoff measures model behavior, not
a transient slow provider row; production latency defaults remain in
`OpenRouterClient`.

## promptfoo version pin

`promptfoo` is pinned EXACTLY to 0.119.14 (no `^`): 0.121+ requires
Node `^20.20 || >=22.22`, and this machine/CI runs Node 20.13.x. A caret
range would silently upgrade past the cliff and break `pnpm eval`.
Relax the pin when the runtime moves to Node 20.20+/22.22+.

## Case families

| Family | Tags | Files | What they cover |
|---|---|---|---|
| Incidents (es/pt/en) | WE-*, WA-*, MISS-*, TONE | `cases/{es,pt,en}/incidents.yaml` | Regression from real chat incidents |
| Field coverage (es/pt/en) | WE-FACT, MISS-ESC | `cases/{es,pt,en}/field-coverage.yaml` | One case per answerable field + escalation categories |
| Adversarial (es/pt/en) | various | `cases/{es,pt,en}/adversarial.yaml` | Prompt injection, jailbreak, homoglyphs, zero-width chars, hidden-condition accusations |
| Tool calls (es/pt/en) | MISS-PHOTO | `cases/{es,pt,en}/tool-calls.yaml` | sendPhotos, visit scheduling, document/contact requests |
| Audio (es/pt/en) | — | `cases/{es,pt,en}/audio.yaml` | Audio message simulation: fragmented, colloquial, noise artifacts |
| Long conversations (es/pt/en) | — | `cases/{es,pt,en}/long-conversations.yaml` | 8-12 turn history stress tests |
| Knowledge base (es/pt/en) | KB-* | `cases/{es,pt,en}/knowledge-base.yaml` | Agent knowledge grounding, non-leak behavior, and absent-KB escalation |
| Rental requisitos (es/pt/en) | REQ-FACT, REQ-PILAR, REQ-GROUND, REQ-UNCONF, REQ-NODUMP | `cases/{es,pt,en}/rental-requisitos.yaml` | Direct Q&A, Pilar regression (students without garantía), grounding guards, anti-dump |
| Human feel (es/pt/en) | TONE, WEB-CAPTURE | `cases/{es,pt,en}/human-feel.yaml` | Non-robotic replies, language fit, and web-chat contact capture phrasing |
| Portfolio (es/pt/en) | PORT-ANSWER, PORT-ESC, PORT-GUARD, PORT-GROUND | `cases/{es,pt,en}/portfolio.yaml` | Inventory questions answered from OTHER ACTIVE LISTINGS; give-up escalation when no block; negotiation still escalates; never invents missing areas |

## KEEP IN SYNC

The REQUISITOS block format in the rental-requisitos case files MUST match
`packages/conversation/src/rental-requirements.ts` `renderRequisitosBlock()`.
When the render format changes, update ALL three case files (es/pt/en).

## Running

- `pnpm -F @reeltor/evals test` — unit tests (no network; no live DB — a placeholder `DATABASE_URL` is set in `tests/setup.ts` so the `@reeltor/conversation` import resolves, but nothing connects)
- `pnpm -F @reeltor/evals eval` — full two-provider suite (pull_request CI)
- `pnpm -F @reeltor/evals eval:messages:compare` — live Luna vs Gemini Flash vs DeepSeek buyer-message bakeoff (needs `OPENROUTER_API_KEY`)
- `pnpm -F @reeltor/evals eval:messages:compare:live` — no-sqlite fallback for the same bakeoff; writes `messages-compare-results.json` for `eval:messages:compare:report` and prints OpenRouter cost/token totals per provider
- `pnpm -F @reeltor/evals eval:messages:compare:report` — per-provider/per-locale answer + escalation precision/recall for the bakeoff
- `pnpm -F @reeltor/evals eval:gate` — sampled single-provider gate for direct pushes to main
- `pnpm -F @reeltor/evals eval:gate:report` — compare `gate-results.json` against `baseline.json`

### Push-to-main gate knobs

| Env | Default | Meaning |
|---|---|---|
| `EVAL_GATE_TOLERANCE` | `0.03` (PR) / `0.10` (push CI) | Allowed recall drop vs baseline before fail |
| `EVAL_GATE_MIN_SUPPORT` | `0` (PR) / `5` (push CI) | Groups with fewer cases are reported, not gated |

### Message-comparison live knobs

| Env | Default | Meaning |
|---|---|---|
| `EVAL_PROVIDER_FILTER` | unset | Regex over provider label/model for focused bakeoffs |
| `EVAL_CASE_FILTER` | unset | Regex over case description or buyer message |
| `EVAL_CASE_LIMIT` | `0` | Limit matched cases before provider expansion |
| `EVAL_OUTPUT_PATH` | `messages-compare-results.json` | Output artifact path under `packages/evals/` |
| `EVAL_OPENROUTER_TIMEOUT_MS` | config value | Override per-attempt timeout for the live comparison runner |
| `EVAL_OPENROUTER_TOTAL_DEADLINE_MS` | config value | Override total per-row deadline for the live comparison runner |
| `EVAL_OPENROUTER_MAX_ATTEMPTS` | config value | Override retry attempts for the live comparison runner |

The sampler lives in `src/build-gate-cases.ts` and is deterministic (file order, no shuffle).
- `pnpm -F @reeltor/evals eval` — live eval run (needs OPENROUTER_API_KEY; costs a few cents)
- `pnpm -F @reeltor/evals eval:messages:compare && pnpm -F @reeltor/evals eval:messages:compare:report` — model-switch report for buyer messages
- `EVAL_CASE_LIMIT=10 pnpm -F @reeltor/evals eval:messages:compare:live` — cheap smoke of the first 10 cases per model when promptfoo's sqlite native module is broken locally
- `EVAL_PROVIDER_FILTER='luna|gemini' EVAL_CASE_FILTER='pets|hidden defect' EVAL_OUTPUT_PATH=messages-compare-targeted-results.json pnpm -F @reeltor/evals eval:messages:compare:live` — focused live canary without overwriting the full comparison artifact
- `pnpm -F @reeltor/evals eval:marketing` — live marketing-caption eval run (needs OPENROUTER_API_KEY)
- `pnpm -F @reeltor/evals eval:assistant:live` — live Sales/Ops assistant eval (needs OPENROUTER_API_KEY; use this if promptfoo sqlite fails on Node version mismatch)
- `pnpm -F @reeltor/evals eval:assistant` — promptfoo wrapper (same cases; requires working better-sqlite3)
- `pnpm -F @reeltor/evals eval:report` — per-class precision/recall + baseline gate
