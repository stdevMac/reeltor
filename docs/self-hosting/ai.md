# AI Providers & Local Models

AI is **100% optional** in Realtor. Without any API key or local model URL,
every core workflow still works via an **honest no-model fallback**:

- **Listing web chat** answers factual property details (price, beds, baths,
  area, address, description) and displays a viewing booking / agent contact
  card clearly stating no AI model is connected.
- **Social marketing studio** generates posters using localized template copy.
- **Photo classification** skips cleanly without failing uploads.
- **Owner reports** send hard performance metrics without AI prose.

When you want AI buyer qualification, smart listing extraction, vision photo
tagging, or voice-note transcription, Realtor talks to **any OpenAI-compatible
endpoint** via `packages/conversation/src/llm-client.ts`.

## Configuration Matrix

Configure in **Settings → Integrations & Keys → AI / LLM** or via `.env`:

| Provider | Cost | `LLM_BASE_URL` | `LLM_API_KEY` | Suggested `LLM_MODEL` |
| --- | --- | --- | --- | --- |
| **Ollama (local)** | $0 | `http://ollama:11434/v1` (or `http://host.docker.internal:11434/v1`) | *(leave empty)* | `llama3.1:8b` or `qwen2.5:7b` |
| **Google Gemini AI Studio** | Free tier / low cost | `https://generativelanguage.googleapis.com/v1beta/openai` | `AIza...` | `gemini-2.5-flash` |
| **Groq** | Free tier / low cost | `https://api.groq.com/openai/v1` | `gsk_...` | `llama-3.3-70b-versatile` |
| **OpenRouter** | Pay-as-you-go | `https://openrouter.ai/api/v1` | `sk-or-v1-...` | `google/gemini-2.5-flash` |
| **OpenAI** | Pay-as-you-go | `https://api.openai.com/v1` | `sk-...` | `gpt-4.1-mini` |
| **vLLM / LiteLLM** | Self-hosted | `http://litellm:4000/v1` | *(optional)* | Your served model ID |

### Structured Output Compatibility (`LLM_JSON_MODE`)

Default is `LLM_JSON_MODE=auto`: Realtor sends strict `json_schema` first and
automatically falls back to `json_object` and plain JSON extraction if a local
or third-party model rejects strict schemas. Override with `json_object` or
`none` for older local models.

### Optional Per-Role Model Overrides

- `LLM_VISION_MODEL`: Model used for automatic room tagging / photo
  classification (defaults to `LLM_MODEL`).
- `LLM_IMAGE_MODEL`: Generative image model enabling AI photo touch-up presets
  (`declutter`, `sky_replace`, `virtual_stage`) alongside the built-in `$0`
  Sharp `auto_enhance`.

## Audio & Voice-Note Transcription (STT)

Inbound buyer voice notes and agent voice samples use standard OpenAI
`/v1/audio/transcriptions` (`packages/conversation/src/transcribe.ts`):

| Provider | `STT_BASE_URL` | `STT_API_KEY` | `STT_MODEL` |
| --- | --- | --- | --- |
| **Speaches / Faster-Whisper (local)** | `http://speaches:8000/v1` | *(empty)* | `Systran/faster-whisper-small` |
| **Groq Whisper (free tier)** | `https://api.groq.com/openai/v1` | `gsk_...` | `whisper-large-v3-turbo` |
| **OpenAI Whisper** | `https://api.openai.com/v1` | `sk-...` | `whisper-1` |

## Testing & Spending Guardrails

- Click **Test Connection** in **Settings → Integrations & Keys → AI / LLM** to
  verify reachability, auth, and model availability before going live.
- Use `WA_BUYER_DAILY_CAP` (default `40`), `OWNER_REPORT_RUN_BUDGET_USD`, and
  brokerage `usage_counters` caps to bound external API spend.
