/**
 * Audio transcription via standard OpenAI `/v1/audio/transcriptions` multipart
 * upload, fail-soft.
 *
 * Works natively with:
 *   - Local Speaches / Faster-Whisper (`STT_BASE_URL=http://speaches:8000/v1`, zero API key)
 *   - Free-tier Groq (`STT_BASE_URL=https://api.groq.com/openai/v1`, `STT_MODEL=whisper-large-v3-turbo`)
 *   - OpenAI Whisper (`STT_BASE_URL=https://api.openai.com/v1`, `STT_MODEL=whisper-1`)
 *
 * Every error path returns `null` — never throws — so callers degrade
 * gracefully when STT is unconfigured or unavailable.
 */

import { isLocalBaseUrl } from './llm-client';

export interface TranscribeOptions {
  /** Audio URL to fetch before uploading to the transcription endpoint. */
  url?: string;
  /** Pre-loaded audio bytes (skips URL download when provided). */
  buffer?: Buffer;
  mimeType: string | null;
  /** OpenAI-compatible STT base URL (default: STT_BASE_URL or Groq OpenAI endpoint). */
  baseUrl?: string;
  /** API key for the STT server (default: STT_API_KEY; optional for local servers). */
  apiKey?: string;
  /** Model id (default: STT_MODEL or 'whisper-large-v3-turbo'). */
  model?: string;
  /** Optional ISO-639-1 language hint (e.g. 'es', 'pt', 'en'). */
  language?: string;
  fetchImpl?: typeof fetch;
  /** Optional auth header value for downloading `url` (legacy Kapso/Meta media fetch). */
  kapsoApiKey?: string;
  /** Optional Authorization header for downloading `url`. */
  downloadAuthHeader?: string;
  /** Max audio bytes to transcribe; defaults to DEFAULT_MAX_TRANSCRIBE_BYTES (16 MB). */
  maxBytes?: number;
  /** Request timeout in ms; defaults to 30_000. */
  timeoutMs?: number;
}

/**
 * Default cap on buyer-controlled audio bytes before multipart upload.
 */
export const DEFAULT_MAX_TRANSCRIBE_BYTES = 16 * 1024 * 1024;

export const DEFAULT_STT_BASE_URL = 'https://api.groq.com/openai/v1';
export const DEFAULT_STT_MODEL = 'whisper-large-v3-turbo';

export interface TranscribeResult {
  text: string;
  /** Detected language when returned by the STT server, else `'auto'`. */
  lang: string;
}

export function isSttConfigured(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const apiKey = (env.STT_API_KEY ?? '').trim();
  if (apiKey.length > 0) return true;
  const baseUrl = (env.STT_BASE_URL ?? '').trim();
  return baseUrl.length > 0 && isLocalBaseUrl(baseUrl);
}

const LIVE_STT_SETTING_KEYS = ['STT_BASE_URL', 'STT_API_KEY', 'STT_MODEL'] as const;

async function readLiveSttSettings(): Promise<Partial<Record<(typeof LIVE_STT_SETTING_KEYS)[number], string>>> {
  try {
    const mod = await import('@reeltor/db');
    if (typeof mod.getSettings !== 'function') return {};
    const settings = await mod.getSettings(LIVE_STT_SETTING_KEYS);
    const out: Partial<Record<(typeof LIVE_STT_SETTING_KEYS)[number], string>> = {};
    for (const key of LIVE_STT_SETTING_KEYS) {
      const value = settings[key]?.trim();
      if (value) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export async function isSttConfiguredAsync(): Promise<boolean> {
  const live = await readLiveSttSettings();
  return isSttConfigured({
    ...process.env,
    ...(live.STT_BASE_URL ? { STT_BASE_URL: live.STT_BASE_URL } : {}),
    ...(live.STT_API_KEY ? { STT_API_KEY: live.STT_API_KEY } : {}),
  });
}

function audioExtension(mime: string): string {
  const lower = mime.toLowerCase();
  if (lower.includes('ogg') || lower.includes('opus')) return 'ogg';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  if (lower.includes('mp4') || lower.includes('m4a')) return 'm4a';
  if (lower.includes('webm')) return 'webm';
  return 'wav';
}

function buildTranscriptionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  if (trimmed.endsWith('/audio/transcriptions')) return trimmed;
  return `${trimmed}/audio/transcriptions`;
}

export async function transcribeAudio(
  opts: TranscribeOptions,
): Promise<TranscribeResult | null> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const needsLive =
    opts.baseUrl === undefined ||
    opts.apiKey === undefined ||
    opts.model === undefined;
  const live = needsLive ? await readLiveSttSettings() : {};
  const baseUrl = (
    opts.baseUrl ??
    live.STT_BASE_URL ??
    // Docker Compose passes unset variables as ''.
    (process.env.STT_BASE_URL?.trim() || DEFAULT_STT_BASE_URL)
  ).trim();
  const apiKey = (
    opts.apiKey ??
    live.STT_API_KEY ??
    process.env.STT_API_KEY ??
    ''
  ).trim();
  const model = (
    opts.model ??
    live.STT_MODEL ??
    (process.env.STT_MODEL?.trim() || DEFAULT_STT_MODEL)
  ).trim();

  if (!baseUrl) return null;
  if (!apiKey && !isLocalBaseUrl(baseUrl)) return null;

  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_TRANSCRIBE_BYTES;
  const timeoutMs = opts.timeoutMs ?? 30_000;

  try {
    let buf: Buffer;
    if (opts.buffer) {
      buf = opts.buffer;
    } else if (opts.url) {
      const dlHeaders: Record<string, string> = {};
      if (opts.kapsoApiKey) dlHeaders['X-API-Key'] = opts.kapsoApiKey;
      if (opts.downloadAuthHeader) dlHeaders.Authorization = opts.downloadAuthHeader;
      const audioRes = await fetchImpl(opts.url, {
        headers: dlHeaders,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!audioRes.ok) return null;
      buf = Buffer.from(await audioRes.arrayBuffer());
    } else {
      return null;
    }

    if (buf.length === 0 || buf.length > maxBytes) return null;

    const mime = opts.mimeType ?? 'audio/ogg';
    const ext = audioExtension(mime);
    const form = new FormData();
    const bytes = new Uint8Array(buf.byteLength);
    bytes.set(buf);
    form.append('file', new Blob([bytes], { type: mime }), `audio.${ext}`);
    form.append('model', model);
    if (opts.language) {
      form.append('language', opts.language);
    }

    const headers: Record<string, string> = {};
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const res = await fetchImpl(buildTranscriptionsUrl(baseUrl), {
      method: 'POST',
      headers,
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;

    const contentType = res.headers?.get?.('content-type') ?? 'application/json';
    let text: string | undefined;
    let lang = 'auto';
    if (contentType.includes('application/json')) {
      const json = (await res.json()) as { text?: unknown; language?: unknown };
      if (typeof json.text === 'string') text = json.text;
      if (typeof json.language === 'string' && json.language.trim().length > 0) {
        lang = json.language.trim();
      }
    } else {
      text = await res.text();
    }

    if (typeof text !== 'string' || text.trim().length === 0) return null;
    return { text: text.trim(), lang };
  } catch {
    return null;
  }
}
