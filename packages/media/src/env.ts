import { z } from 'zod';

/**
 * Coerce empty or whitespace-only env strings (e.g. Docker Compose `${VAR:-}`)
 * to `undefined` so Zod `.default(...)` applies cleanly instead of overriding
 * defaults with `""`.
 */
const emptyOrWhitespaceToUndefined = (val: unknown): unknown =>
  typeof val === 'string' && val.trim() === '' ? undefined : val;

const optStr = (defaultVal: string) =>
  z.preprocess(emptyOrWhitespaceToUndefined, z.string().default(defaultVal));

const optInt = (defaultVal: number, min?: number, max?: number) => {
  let num = z.coerce.number().int();
  if (min !== undefined) num = num.min(min);
  if (max !== undefined) num = num.max(max);
  return z.preprocess(emptyOrWhitespaceToUndefined, num.default(defaultVal));
};

const schema = z.object({
  VIDEO_ENGINE: z.preprocess(
    emptyOrWhitespaceToUndefined,
    z.enum(['slideshow', 'openrouter', 'fal', 'google_veo']).default('slideshow'),
  ),
  KEN_BURNS_CLIP_SECONDS: optInt(5, 2, 10),
  VEO_MODEL: optStr('veo-3.1-fast-generate-preview'),
  VEO_DURATION_SECONDS: optInt(6),
  VEO_API_KEY: optStr(''),
  GEMINI_API_KEY: optStr(''),
  GOOGLE_AI_API_KEY: optStr(''),
  VIDEO_BASE_URL: optStr(''),
  VIDEO_API_KEY: optStr(''),
  OPENROUTER_API_KEY: optStr(''),
  OPENROUTER_VIDEO_MODEL: optStr('google/veo-3.1-fast'),
  OPENROUTER_IMAGE_MODEL: optStr(''),
  LLM_IMAGE_MODEL: optStr(''),
  FAL_KEY: optStr(''),
  FAL_API_KEY: optStr(''),
  FAL_VIDEO_MODEL: optStr('fal-ai/wan/v2.2-a14b/image-to-video'),
  TTS_PROVIDER: z.preprocess(
    emptyOrWhitespaceToUndefined,
    z.enum(['none', 'openai', 'elevenlabs']).default('none'),
  ),
  TTS_BASE_URL: optStr('https://api.openai.com/v1'),
  TTS_API_KEY: optStr(''),
  TTS_MODEL: optStr('tts-1'),
  TTS_VOICE: optStr('alloy'),
  ELEVENLABS_API_KEY: optStr(''),
  ELEVENLABS_VOICE_ID: optStr('FGY2WhTYpPnrIDTdsKH5'),
  ELEVENLABS_VOICE_ID_EN: optStr(''),
  ELEVENLABS_VOICE_ID_ES: optStr(''),
  ELEVENLABS_VOICE_ID_PT: optStr(''),
  APP_URL: optStr('http://localhost:3000'),
});

const parsed = schema.parse(process.env);

export const ALLOWED_VIDEO_MODELS = [
  'google/veo-3.1-fast',
  'google/veo-3.1-lite',
];
export const ALLOWED_VEO_MODELS = [
  'veo-3.1-fast-generate-preview',
  'veo-3.1-lite-generate-preview',
];

export function assertVeoGuardrails(cfg: {
  OPENROUTER_VIDEO_MODEL: string;
  VEO_DURATION_SECONDS: number;
  VEO_MODEL: string;
}): void {
  if (!ALLOWED_VIDEO_MODELS.includes(cfg.OPENROUTER_VIDEO_MODEL)) {
    throw new Error(
      `OPENROUTER_VIDEO_MODEL must be one of ${ALLOWED_VIDEO_MODELS.join(
        ', ',
      )}, got ${cfg.OPENROUTER_VIDEO_MODEL}`,
    );
  }
  if (![4, 6, 8].includes(cfg.VEO_DURATION_SECONDS)) {
    throw new Error(
      `VEO_DURATION_SECONDS must be 4, 6, or 8, got ${cfg.VEO_DURATION_SECONDS}`,
    );
  }
  if (!ALLOWED_VEO_MODELS.includes(cfg.VEO_MODEL)) {
    throw new Error(
      `VEO_MODEL must be one of ${ALLOWED_VEO_MODELS.join(', ')}, got ${cfg.VEO_MODEL}`,
    );
  }
}

assertVeoGuardrails(parsed);

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  for (const val of values) {
    const trimmed = val?.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

// Read on use: applyLiveAppUrl() updates it when the address is changed in Settings.
Object.defineProperty(parsed, 'APP_URL', {
  enumerable: true,
  configurable: true,
  get: () =>
    process.env.LIVE_APP_URL?.trim() || process.env.APP_URL?.trim() || 'http://localhost:3000',
});

// Zero-account open-source boot: NEVER throw on missing OPENROUTER_API_KEY,
// ELEVENLABS_API_KEY, FAL_KEY, or TTS_API_KEY. Optional paid providers fail
// cleanly only when explicitly invoked without credentials.
export const env = parsed;
export const OPENROUTER_API_KEY = parsed.OPENROUTER_API_KEY;
export const PHOTO_CLASSIFY_MODEL =
  firstNonEmpty(
    process.env.LLM_VISION_MODEL,
    process.env.PHOTO_CLASSIFY_MODEL,
    process.env.LLM_MODEL,
  ) ?? 'anthropic/claude-haiku-4-5-20251001';
