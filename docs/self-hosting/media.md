# Video Engine, Photo Touch-Up & Voiceover (TTS)

Every media workflow in Realtor runs locally at **$0.00 per listing** by
default, with optional paid AI upgrades configurable at runtime.

## 1. Video Engine (`VIDEO_ENGINE`)

| Engine | Cost / Video | Configuration | Notes |
| --- | --- | --- | --- |
| `slideshow` *(default)* | **$0.00** | `VIDEO_ENGINE=slideshow`, `KEN_BURNS_CLIP_SECONDS=5` | Local Sharp attention-aware oversampled crop (2560×1440 / 1440×2560 / 1440×1440) + 5 choreographed FFmpeg Ken-Burns `zoompan` motions + `xfade` + Satori overlays + 4s QR closing card + CC0 music. Outputs `16:9`, `9:16`, `1:1` + WhatsApp cut. |
| `openrouter` | ~$1.50–$3.00 | `VIDEO_ENGINE=openrouter`, `OPENROUTER_API_KEY`, `OPENROUTER_VIDEO_MODEL=google/veo-3.1-lite` (or `google/veo-3.1-fast`) | Cost guardrail in `packages/media/src/env.ts` blocks standard-tier pricing and enforces `VEO_DURATION_SECONDS ∈ {4, 6, 8}` (default `6`). |
| `fal` | ~$0.25–$1.25 | `VIDEO_ENGINE=fal`, `FAL_API_KEY` (alias `FAL_KEY`), `FAL_VIDEO_MODEL=fal-ai/wan/v2.2-a14b/image-to-video` | Image-to-video via fal.ai. |
| `google_veo` | Variable | `VIDEO_ENGINE=google_veo`, `GOOGLE_AI_API_KEY` (aliases `VEO_API_KEY` / `GEMINI_API_KEY`), `VEO_MODEL=veo-3.1-fast-generate-preview` | Direct Google Veo preview API (same fast/lite + `{4,6,8}`s guardrails). |

Post-generation text overlays and closing cards are always composited locally
via **Satori** + **Sharp** + **FFmpeg** so typography stays razor-sharp and
never corrupts inside generative video models.

> **Concurrency tip for 2 GB VPS:** Keep `MEDIA_CONCURRENCY=1` (the default) so
> FFmpeg encodes one listing video at a time without exhausting memory.

## 2. Background Music Tracks

Realtor ships four original CC0-1.0 loopable ambient music beds in
`packages/media/assets/music/` (`calm-01.mp3`, `elegant-01.mp3`,
`modern-01.mp3`, `upbeat-01.mp3`). To supply your own licensed tracks without
rebuilding the worker image, mount a folder and set:

```env
PIPELINE_MUSIC_DIR=/data/music
```

Place `<track-id>.mp3` files inside that directory.

## 3. Photo Touch-Up & Social Posters

- **Local Sharp `auto_enhance` ($0.00 default):** EXIF auto-rotation, dynamic
  normalisation, subtle warm colour balance, and unsharp mask. Works offline.
- **Optional generative presets (`declutter`, `sky_replace`, `virtual_stage`):**
  Enabled automatically when `LLM_IMAGE_MODEL` (and `LLM_API_KEY`) is configured.
- **Social Marketing Posters (`1:1` & `9:16`):** Rendered synchronously via
  Satori + Sharp using the four bundled SIL OFL 1.1 font families (`Inter`,
  `Prata`, `Barlow Condensed`, `Archivo Black`).

## 4. Voiceover / Text-to-Speech (`TTS_PROVIDER`)

| Provider | Cost | Configuration |
| --- | --- | --- |
| `none` *(default)* | **$0.00** | Music-only videos, text-only buyer chat. |
| `openai` (local Kokoro-FastAPI) | **$0.00** | Start `--profile local-tts`, set `TTS_PROVIDER=openai`, `TTS_BASE_URL=http://kokoro-tts:8880/v1`, `TTS_VOICE=af_heart` (supports `en`, `es`, `pt`). |
| `openai` (OpenAI API) | ~$0.003/video | `TTS_PROVIDER=openai`, `TTS_BASE_URL=https://api.openai.com/v1`, `TTS_API_KEY=sk-...`, `TTS_MODEL=tts-1`, `TTS_VOICE=alloy`. |
| `elevenlabs` | Pay-as-you-go | `TTS_PROVIDER=elevenlabs`, `ELEVENLABS_API_KEY`, optional `ELEVENLABS_VOICE_ID[_EN\|_ES\|_PT]`. |
