# 0004. Provider-Agnostic AI with No-Model Fallback and $0 Ken-Burns Video

- Status: Accepted
- Date: 2026-11-27

## Context

In the hosted SaaS, every listing video cost $3.60–$5.04 (OpenRouter Veo clips
plus ElevenLabs voiceover), photo touch-up required paid generative image calls,
voice transcription required `GOOGLE_AI_API_KEY`, and chat failed hard without
`OPENROUTER_API_KEY`. Requiring multiple paid AI API keys makes an open-source
project inaccessible to independent agents trying it for the first time.

## Decision

Every media and AI subsystem defaults to **$0.00 local execution or an honest
no-model fallback**, with paid/external providers plugged in behind standard
interfaces:

1. **Unified OpenAI-compatible LLM & STT (`packages/conversation`)**:
   `OpenAiCompatibleClient` targets `LLM_BASE_URL` + `LLM_API_KEY` +
   `LLM_MODEL` (with per-role overrides `LLM_VISION_MODEL`, `LLM_IMAGE_MODEL`),
   automatically falling back from `json_schema` to `json_object` when
   `LLM_JSON_MODE=auto`. OpenRouter-specific headers/fields are sent only when
   targeting `openrouter.ai`. This supports Ollama, vLLM, LiteLLM, Gemini AI
   Studio free tier, Groq, OpenRouter, and OpenAI unchanged. Audio transcription
   uses standard `/v1/audio/transcriptions` (`STT_BASE_URL`, e.g. local Speaches
   or Groq Whisper).
2. **Honest no-model fallback**: Without an LLM key or local model URL, listing
   chat answers factual property details and displays a viewing/contact card
   explicitly noting no AI model is connected; social posters render with
   localized template copy; owner reports send metrics without AI prose.
3. **$0 local FFmpeg Ken-Burns default video (`VIDEO_ENGINE=slideshow`)**:
   `packages/media/src/ken-burns.ts` uses Sharp attention-aware cropping to an
   oversampled canvas (2560×1440 for `16:9`, 1440×2560 for `9:16`, 1440×1440
   for `1:1`) plus 5 choreographed FFmpeg `zoompan` motions, feeding the same
   `assemble.ts` pipeline (`xfade`, Satori overlays, 4s QR closing card, CC0
   ambient music). Paid AI video (`openrouter`, `fal`, `google_veo`) plugs into
   the same interface with Veo fast/lite + `{4,6,8}`s duration guardrails intact.
4. **$0 Sharp `auto_enhance` & open TTS (`TTS_PROVIDER=none|openai|elevenlabs`)**:
   Default `auto_enhance` runs locally in Sharp; default `TTS_PROVIDER=none`
   produces music-only videos, while `openai` supports local Kokoro-FastAPI or
   Piper (`TTS_BASE_URL`) as well as OpenAI TTS.

## Consequences

- **Easier:** Zero marginal cost per listing out of the box; complete data
  sovereignty when paired with local Ollama + Kokoro-FastAPI + Speaches; one
  click in **Settings → Integrations & Keys** upgrades to cloud models.
- **Harder:** Ken-Burns slideshow videos are CPU-bound on the worker (mitigated
  by `MEDIA_CONCURRENCY=1`).
- **Accepted:** Generative AI disclosure tags are omitted for deterministic
  `slideshow` videos and retained only when generative AI engines produce
  frames.
