import { request } from 'undici';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isLocalBaseUrl } from '@reeltor/conversation/llm-client';
import { withRetry, RetryableError } from '@reeltor/storage-notify/retry';
import { env } from './env';
import type { ListingMeta } from './types';
import { buildScriptFor, type Lang } from './voiceover-i18n';

export type TtsProvider = 'none' | 'openai' | 'elevenlabs';

export function resolveTtsProvider(
  override?: string,
  sourceEnv: Record<string, string | undefined> = process.env,
): TtsProvider {
  const raw = (override ?? sourceEnv.TTS_PROVIDER ?? 'none').trim().toLowerCase();
  if (raw === 'openai' || raw === 'elevenlabs' || raw === 'none') {
    return raw;
  }
  return 'none';
}

export function buildScript(meta: ListingMeta, lang: Lang = 'en'): string {
  return buildScriptFor(meta, lang);
}

/**
 * Resolve the ElevenLabs voice for a language. A per-language override
 * (ELEVENLABS_VOICE_ID_{EN,ES,PT}) wins so es/pt can use a native-sounding
 * voice; otherwise fall back to the single default voice.
 */
export function voiceIdFor(lang: Lang): string {
  const override =
    lang === 'es'
      ? process.env.ELEVENLABS_VOICE_ID_ES || env.ELEVENLABS_VOICE_ID_ES
      : lang === 'pt'
        ? process.env.ELEVENLABS_VOICE_ID_PT || env.ELEVENLABS_VOICE_ID_PT
        : process.env.ELEVENLABS_VOICE_ID_EN || env.ELEVENLABS_VOICE_ID_EN;
  return override || process.env.ELEVENLABS_VOICE_ID || env.ELEVENLABS_VOICE_ID;
}

const VOICEOVER_TIMEOUT_MS = 90_000;

const LIVE_TTS_SETTING_KEYS = [
  'TTS_PROVIDER',
  'TTS_BASE_URL',
  'TTS_API_KEY',
  'TTS_VOICE',
  'ELEVENLABS_API_KEY',
] as const;

async function readLiveTtsSettings(): Promise<
  Partial<Record<(typeof LIVE_TTS_SETTING_KEYS)[number], string | undefined>>
> {
  try {
    const mod = await import('@reeltor/db');
    if (typeof mod.getSettings === 'function') {
      return await mod.getSettings(LIVE_TTS_SETTING_KEYS);
    }
  } catch {
    // DB-free unit tests fall back to process.env / env.
  }
  return {};
}

function firstNonEmpty(...vals: Array<string | undefined>): string {
  for (const v of vals) {
    const t = v?.trim();
    if (t) return t;
  }
  return '';
}

export interface GenerateVoiceoverOptions {
  provider?: TtsProvider;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  voice?: string;
  requestImpl?: typeof request;
}

function buildAudioSpeechUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  if (trimmed.endsWith('/audio/speech')) return trimmed;
  return `${trimmed}/audio/speech`;
}

/**
 * Generate a voiceover MP3 for a listing video.
 *
 * - `TTS_PROVIDER=none` (default): returns `null` (music-only video, $0.00;
 *   NEVER throws on boot or render).
 * - `TTS_PROVIDER=openai`: calls `POST ${TTS_BASE_URL}/audio/speech` — works
 *   natively with free self-hosted Kokoro-FastAPI / Piper AND OpenAI `tts-1`.
 * - `TTS_PROVIDER=elevenlabs`: optional ElevenLabs TTS when configured.
 */
export async function generateVoiceover(
  meta: ListingMeta,
  lang: Lang = 'en',
  opts: GenerateVoiceoverOptions = {},
): Promise<string | null> {
  const live = await readLiveTtsSettings();
  const provider = resolveTtsProvider(
    opts.provider ?? live.TTS_PROVIDER,
    process.env,
  );
  if (provider === 'none') {
    return null;
  }

  const req = opts.requestImpl ?? request;
  const text = buildScript(meta, lang);

  if (provider === 'openai') {
    const baseUrl =
      firstNonEmpty(
        opts.baseUrl,
        live.TTS_BASE_URL,
        process.env.TTS_BASE_URL,
        env.TTS_BASE_URL,
      ) || 'https://api.openai.com/v1';
    const apiKey = firstNonEmpty(
      opts.apiKey,
      live.TTS_API_KEY,
      process.env.TTS_API_KEY,
      env.TTS_API_KEY,
    );
    if (!apiKey && !isLocalBaseUrl(baseUrl)) {
      throw new Error(
        'TTS_API_KEY is required when TTS_PROVIDER=openai targets a remote host',
      );
    }
    const model =
      firstNonEmpty(opts.model, process.env.TTS_MODEL, env.TTS_MODEL) || 'tts-1';
    const voice =
      firstNonEmpty(opts.voice, live.TTS_VOICE, process.env.TTS_VOICE, env.TTS_VOICE) ||
      'alloy';

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'audio/mpeg',
    };
    if (apiKey) {
      headers.authorization = `Bearer ${apiKey}`;
    }

    const buf = await withRetry(async () => {
      const res = await req(buildAudioSpeechUrl(baseUrl), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          voice,
          input: text,
          response_format: 'mp3',
        }),
        signal: AbortSignal.timeout(VOICEOVER_TIMEOUT_MS),
      });
      if (res.statusCode >= 500 || res.statusCode === 429) {
        await res.body.text();
        throw new RetryableError(`openai-tts ${res.statusCode}`, res.statusCode, 0);
      }
      if (res.statusCode !== 200) {
        throw new Error(`openai-tts ${res.statusCode}: ${await res.body.text()}`);
      }
      return Buffer.from(await res.body.arrayBuffer());
    });

    const path = join(
      tmpdir(),
      `vo-${Date.now()}-${Math.random().toString(36).slice(2)}.mp3`,
    );
    await writeFile(path, buf);
    return path;
  }

  // provider === 'elevenlabs'
  const apiKey = firstNonEmpty(
    opts.apiKey,
    live.ELEVENLABS_API_KEY,
    process.env.ELEVENLABS_API_KEY,
    env.ELEVENLABS_API_KEY,
  );
  if (!apiKey || apiKey === 'missing-elevenlabs-key') {
    throw new Error('ELEVENLABS_API_KEY not configured');
  }
  const buf = await withRetry(async () => {
    const res = await req(
      `https://api.elevenlabs.io/v1/text-to-speech/${voiceIdFor(lang)}`,
      {
        method: 'POST',
        headers: {
          'xi-api-key': apiKey,
          'content-type': 'application/json',
          accept: 'audio/mpeg',
        },
        body: JSON.stringify({
          text,
          model_id: 'eleven_turbo_v2_5',
          language_code: lang,
          voice_settings: {
            stability: 0.55,
            similarity_boost: 0.75,
            style: 0.2,
          },
        }),
        signal: AbortSignal.timeout(VOICEOVER_TIMEOUT_MS),
      },
    );
    if (res.statusCode >= 500 || res.statusCode === 429) {
      await res.body.text();
      throw new RetryableError(
        `elevenlabs ${res.statusCode}`,
        res.statusCode,
        0,
      );
    }
    if (res.statusCode !== 200) {
      throw new Error(`elevenlabs ${res.statusCode}: ${await res.body.text()}`);
    }
    return Buffer.from(await res.body.arrayBuffer());
  });
  const path = join(
    tmpdir(),
    `vo-${Date.now()}-${Math.random().toString(36).slice(2)}.mp3`,
  );
  await writeFile(path, buf);
  return path;
}
