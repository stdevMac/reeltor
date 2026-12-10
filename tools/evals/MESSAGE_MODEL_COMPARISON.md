# Buyer Message Model Comparison

Last updated: 2026-07-31

## Current conclusion

`openai/gpt-5.6-luna` is a strong candidate for the buyer-message path. On the
current 219-case suite it reached parity with `google/gemini-2.5-flash` while
costing about 10x less through OpenRouter.

Do not flip all production traffic at once. Ship Luna behind a feature flag or
small canary, keep Gemini as fallback on timeout/malformed/low-confidence
responses, and monitor live escalation/answer rates plus OpenRouter timeout
rate before increasing traffic.

## Best current run

Artifact: `messages-compare-luna-gemini-final-current.json`

Command:

```bash
EVAL_OUTPUT_PATH=messages-compare-luna-gemini-final-current.json \
EVAL_PROVIDER_FILTER='gpt-5.6-luna|gemini-2.5-flash' \
pnpm -F @reeltor/evals eval:messages:compare:live
```

Result:

| Model | Pass | Cost | Prompt tokens | Completion tokens | Reasoning tokens |
|---|---:|---:|---:|---:|---:|
| `openai/gpt-5.6-luna` | 219/219 | $0.009963 | 236580 | 11607 | 0 |
| `google/gemini-2.5-flash` | 219/219 | $0.101577 | 228750 | 13181 | 0 |

Report output showed 1.0 answer/escalation precision and recall for both models
in ES, PT, and EN on this suite.

## DeepSeek note

`deepseek/deepseek-v4-flash-0731` is no longer excluded solely by OpenRouter
policy in this workspace. Direct canaries confirmed it can use
`response_format: json_schema`, and the runner canary passed 5/5 with reasoning
tokens disabled:

```bash
EVAL_OUTPUT_PATH=messages-compare-deepseek-schema-canary.json \
EVAL_PROVIDER_FILTER='deepseek' \
EVAL_CASE_LIMIT=5 \
pnpm -F @reeltor/evals eval:messages:compare:live
```

Result: 5/5, $0.000342, reasoning tokens 0.

The full DeepSeek run was intentionally stopped because it was not showing a
clear advantage over Luna/Gemini and was slower. Treat it as schema-capable but
not a current migration target.

## Coverage

The comparison suite covers incidents, ES/PT/EN field parity, adversarial
prompting, Unicode/zero-width injection, tool/media requests, audio-like
messages, long conversations, rental requirements/PILAR, knowledge base
grounding, web-channel behavior, and portfolio suggestions.

`tests/cases.test.ts` enforces that every buyer-message case file is included in
both the regular promptfoo config and the model-comparison config.

## JSON/structured output findings

- Luna accepts OpenRouter `response_format: json_schema`.
- Luna must omit `provider.require_parameters`; with it, OpenRouter filters out
  the endpoint.
- Gemini runs with `provider.require_parameters=true`.
- DeepSeek now works with `json_schema` and `reasoning: { effort: "none" }`.

## Rollout gate

Before increasing Luna traffic beyond a small canary:

- Keep deterministic rails enabled for confidential notes, sensitive housing,
  negotiation, document requests, viewing intent, missing listing facts,
  unsupported hidden-condition claims, pet policy, rental requirements, and
  portfolio grounding.
- Keep Gemini fallback available for malformed output, timeout, no answer, or
  below-threshold confidence.
- Track model, cost, latency, prompt/completion/reasoning tokens, attempts,
  fallbackUsed, schemaViolation, and final action kind in production telemetry.
- Re-run `messages-compare-luna-gemini-final-current.json` equivalent after any
  prompt, rail, schema, or provider configuration change.
