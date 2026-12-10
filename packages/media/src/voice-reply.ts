import { randomUUID } from 'node:crypto';
import { request as undiciRequest } from 'undici';
import { isLocalBaseUrl } from '@reeltor/conversation/llm-client';
import { putObject, publicDownload } from '@reeltor/storage-notify/r2';
import { resolveTtsProvider, voiceIdFor, type TtsProvider } from './voiceover';
import { localeToLang, type Lang } from './voiceover-i18n';

/**
 * A generated voice reply for a buyer messaging thread.
 *
 * WhatsApp/Telegram render an outbound audio message as a native voice note
 * when the bytes are Opus in an OGG container.
 *
 * Supports `TTS_PROVIDER=none|openai|elevenlabs` (default `none` -> returns
 * `null` so replies fall back cleanly to plain text).
 *
 * Fail-soft everywhere: returns `null`, never throws.
 */

/** ElevenLabs output format that yields OGG-encapsulated Opus. */
export const VOICE_REPLY_OUTPUT_FORMAT = 'opus_48000_64';

/** Hard ceiling on characters to synthesize before falling back to text. */
export const VOICE_REPLY_MAX_CHARS = 600;

export interface VoiceProfile {
  lang: Lang;
  voiceId: string;
  stability: number;
  style: number;
}

const PROFILE_TUNING: Record<Lang, { stability: number; style: number }> = {
  en: { stability: 0.5, style: 0.25 },
  es: { stability: 0.55, style: 0.2 },
  pt: { stability: 0.55, style: 0.2 },
};

export function voiceProfileFor(locale: string | null | undefined): VoiceProfile {
  const lang = localeToLang(locale);
  return { lang, voiceId: voiceIdFor(lang), ...PROFILE_TUNING[lang] };
}

export interface VoiceReplyAsset {
  url: string;
  r2Key: string;
  sizeBytes: number;
  lang: Lang;
}

export interface SynthesizeVoiceReplyOptions {
  text: string;
  /** App locale or chat locale; resolved through the language registry. */
  locale: string | null | undefined;
  userId: string;
  /** Explicit TTS provider override; defaults to `TTS_PROVIDER` (default `none`). */
  provider?: TtsProvider;
  /** Optional API key (ElevenLabs or OpenAI-compatible TTS; optional for local Kokoro/Piper). */
  apiKey?: string;
  /** Optional OpenAI-compatible TTS base URL (default `TTS_BASE_URL` or `https://api.openai.com/v1`). */
  baseUrl?: string;
  /** Optional OpenAI-compatible TTS model (default `TTS_MODEL` or `tts-1`). */
  model?: string;
  /** Optional OpenAI-compatible TTS voice (default `TTS_VOICE` or `alloy`). */
  voice?: string;
  requestImpl?: typeof undiciRequest;
  put?: (key: string, body: Buffer, contentType: string) => Promise<void>;
  urlFor?: (key: string) => Promise<string>;
}

function buildAudioSpeechUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  if (trimmed.endsWith('/audio/speech')) return trimmed;
  return `${trimmed}/audio/speech`;
}

const LIVE_VOICE_REPLY_KEYS = [
  'TTS_PROVIDER',
  'TTS_BASE_URL',
  'TTS_API_KEY',
  'TTS_VOICE',
  'ELEVENLABS_API_KEY',
  'APP_URL',
] as const;

async function readLiveVoiceReplySettings(): Promise<
  Partial<Record<(typeof LIVE_VOICE_REPLY_KEYS)[number], string | undefined>>
> {
  try {
    const mod = await import('@reeltor/db');
    if (typeof mod.getSettings === 'function') {
      return await mod.getSettings(LIVE_VOICE_REPLY_KEYS);
    }
  } catch {
    // DB-free unit tests fall back to process.env.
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

function absolutizePublicMediaUrl(url: string, appUrl: string): string {
  if (!url.startsWith('/')) return url;
  const origin = appUrl.trim().replace(/\/+$/, '');
  if (origin.startsWith('https://')) {
    return `${origin}${url}`;
  }
  return url;
}

export async function synthesizeVoiceReply(
  opts: SynthesizeVoiceReplyOptions,
): Promise<VoiceReplyAsset | null> {
  const text = opts.text.trim();
  if (text.length === 0 || text.length > VOICE_REPLY_MAX_CHARS) {
    return null;
  }

  const live = await readLiveVoiceReplySettings();

  // Respect explicit provider, live DB/env TTS_PROVIDER. When neither is set
  // and the caller passed a legacy ElevenLabs `apiKey`, stay back-compatible;
  // otherwise default to `none` (text-only, $0).
  const configuredProvider = firstNonEmpty(
    live.TTS_PROVIDER,
    process.env.TTS_PROVIDER,
  );
  const provider: TtsProvider = opts.provider
    ? opts.provider
    : configuredProvider && configuredProvider !== 'none'
      ? resolveTtsProvider(configuredProvider)
      : opts.apiKey
        ? 'elevenlabs'
        : resolveTtsProvider(configuredProvider || 'none');

  if (provider === 'none') {
    return null;
  }

  const req = opts.requestImpl ?? undiciRequest;
  const put = opts.put ?? putObject;
  const urlFor = opts.urlFor ?? ((key: string) => publicDownload(key));
  const profile = voiceProfileFor(opts.locale);

  try {
    let bytes: Buffer;
    if (provider === 'openai') {
      const baseUrl =
        firstNonEmpty(
          opts.baseUrl,
          live.TTS_BASE_URL,
          process.env.TTS_BASE_URL,
        ) || 'https://api.openai.com/v1';
      const apiKey = firstNonEmpty(
        opts.apiKey,
        live.TTS_API_KEY,
        process.env.TTS_API_KEY,
      );
      if (!apiKey && !isLocalBaseUrl(baseUrl)) {
        return null;
      }
      const model = firstNonEmpty(opts.model, process.env.TTS_MODEL) || 'tts-1';
      const voice =
        firstNonEmpty(opts.voice, live.TTS_VOICE, process.env.TTS_VOICE) ||
        'alloy';
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'audio/ogg',
      };
      if (apiKey) {
        headers.authorization = `Bearer ${apiKey}`;
      }
      const res = await req(buildAudioSpeechUrl(baseUrl), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          voice,
          input: text,
          response_format: 'opus',
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (res.statusCode !== 200) {
        await res.body.text();
        return null;
      }
      bytes = Buffer.from(await res.body.arrayBuffer());
    } else {
      const apiKey = firstNonEmpty(
        opts.apiKey,
        live.ELEVENLABS_API_KEY,
        process.env.ELEVENLABS_API_KEY,
      );
      if (!apiKey) return null;
      const res = await req(
        `https://api.elevenlabs.io/v1/text-to-speech/${profile.voiceId}` +
          `?output_format=${VOICE_REPLY_OUTPUT_FORMAT}`,
        {
          method: 'POST',
          headers: {
            'xi-api-key': apiKey,
            'content-type': 'application/json',
            accept: 'audio/ogg',
          },
          body: JSON.stringify({
            text,
            model_id: 'eleven_turbo_v2_5',
            language_code: profile.lang,
            voice_settings: {
              stability: profile.stability,
              similarity_boost: 0.75,
              style: profile.style,
            },
          }),
          signal: AbortSignal.timeout(30_000),
        },
      );
      if (res.statusCode !== 200) {
        await res.body.text();
        return null;
      }
      bytes = Buffer.from(await res.body.arrayBuffer());
    }

    if (bytes.length === 0) return null;
    const r2Key = `wa-voice/${opts.userId}/${randomUUID()}.ogg`;
    await put(r2Key, bytes, 'audio/ogg');
    const rawUrl = await urlFor(r2Key);
    if (!rawUrl) return null;
    const appUrl = firstNonEmpty(live.APP_URL, process.env.APP_URL);
    const url = absolutizePublicMediaUrl(rawUrl, appUrl);
    return { url, r2Key, sizeBytes: bytes.length, lang: profile.lang };
  } catch {
    return null;
  }
}
