import sharp from 'sharp';
import {
  OPENROUTER_DEFAULT_BASE_URL,
  isLocalBaseUrl,
  isOpenRouterBaseUrl,
  resolveLlmConfig,
  resolveLlmConfigAsync,
} from '@reeltor/conversation/llm-client';
import { env } from './env';

/**
 * Listing photo enhancement & optional generative AI touch-up.
 *
 * - `auto_enhance` ($0.00, zero API keys): local Sharp EXIF auto-orient +
 *   contrast normalize + subtle warm modulate + sharpening.
 * - Generative presets (`declutter`, `sky_replace`, `virtual_stage`,
 *   `blemish_removal`, or `customPrompt`): optional OpenAI-compatible /
 *   OpenRouter image-edit call, gated on `LLM_IMAGE_MODEL` (or legacy
 *   `OPENROUTER_IMAGE_MODEL`).
 */

export const TOUCHUP_MODEL_ID =
  process.env.LLM_IMAGE_MODEL ||
  env.LLM_IMAGE_MODEL ||
  process.env.OPENROUTER_IMAGE_MODEL ||
  env.OPENROUTER_IMAGE_MODEL ||
  'google/gemini-2.5-flash-image';

export type GenerativeTouchupPreset =
  | 'declutter'
  | 'sky_replace'
  | 'virtual_stage'
  | 'blemish_removal';

export type TouchupPreset = 'auto_enhance' | GenerativeTouchupPreset;

const PRESET_PROMPTS: Record<GenerativeTouchupPreset, string> = {
  declutter:
    'Clean up this real-estate photo: remove visible clutter, personal items, cables, and small obstructions, while preserving the original architecture, lighting, and camera angle. Do not add furniture; do not change the room layout.',
  sky_replace:
    'Replace the sky in this real-estate exterior photo with a clean, late-afternoon golden-hour sky. Keep the building, vegetation, and lighting on the building consistent with the original. Do not change framing or perspective.',
  virtual_stage:
    'Lightly stage this empty interior with tasteful, minimal contemporary furniture in neutral tones, scaled to the room. Preserve walls, flooring, windows, and lighting exactly. Do not change paint colors or fixtures.',
  blemish_removal:
    'Remove small blemishes, dust, sensor spots, and minor surface defects from this real-estate photo. Preserve the original framing, colors, and exposure. No content additions.',
};

export interface TouchupResult {
  bytes: Buffer;
  mimeType: string;
  /** True only when a generative AI image model edited the pixels. */
  generative?: boolean;
  model?: string;
}

function inferMimeType(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

function parseImageDataUrl(url: string, fallbackMime: string): TouchupResult {
  const match = /^data:([^;]+);base64,(.*)$/s.exec(url);
  if (!match) {
    throw new Error('Image touch-up returned a malformed image data URL.');
  }
  const [, mime, base64] = match;
  return {
    bytes: Buffer.from(base64 ?? '', 'base64'),
    mimeType: mime || fallbackMime,
    generative: true,
  };
}

export function resolveImageTouchupModel(
  override?: string,
  sourceEnv: Record<string, string | undefined> = process.env,
): string {
  return (
    override ??
    // `||`: Compose passes LLM_IMAGE_MODEL="" when the operator left it unset,
    // and that must not hide a configured legacy OPENROUTER_IMAGE_MODEL.
    (sourceEnv.LLM_IMAGE_MODEL?.trim() ||
      sourceEnv.OPENROUTER_IMAGE_MODEL ||
      '')
  ).trim();
}

export function isGenerativeTouchupConfigured(
  sourceEnv: Record<string, string | undefined> = process.env,
): boolean {
  const model = resolveImageTouchupModel(undefined, sourceEnv);
  if (!model) return false;
  const resolved = resolveLlmConfig('vision', { env: sourceEnv });
  return resolved.apiKey.length > 0 || isLocalBaseUrl(resolved.baseUrl);
}

/**
 * $0.00 local Sharp photo auto-enhance (EXIF rotate + normalize + subtle warm
 * lift + unsharp mask). Zero API keys, zero network calls.
 */
export async function autoEnhancePhoto(
  imageBytes: Buffer,
  filename = 'photo.jpg',
): Promise<TouchupResult> {
  const mimeType = inferMimeType(filename);
  let pipeline = sharp(imageBytes)
    .rotate()
    .normalize()
    .modulate({ brightness: 1.03, saturation: 1.08 })
    .sharpen();

  if (mimeType === 'image/png') {
    pipeline = pipeline.png({ compressionLevel: 8 });
  } else if (mimeType === 'image/webp') {
    pipeline = pipeline.webp({ quality: 90 });
  } else {
    pipeline = pipeline.jpeg({ quality: 90, mozjpeg: true });
  }

  const bytes = await pipeline.toBuffer();
  return {
    bytes,
    mimeType,
    generative: false,
    model: 'sharp-auto-enhance',
  };
}

export async function touchupImage(opts: {
  imageBytes: Buffer;
  /** Used only to infer mimeType when the buffer was loaded from storage directly. */
  filename: string;
  preset?: TouchupPreset;
  customPrompt?: string;
  /** Optional explicit image model override (defaults to LLM_IMAGE_MODEL). */
  model?: string;
  /** Optional OpenAI-compatible base URL override. */
  baseUrl?: string;
  /** Injectable for tests; defaults to LLM_API_KEY / OPENROUTER_API_KEY. */
  apiKey?: string;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}): Promise<TouchupResult> {
  // $0 local Sharp path: zero API keys, zero generative AI disclosure.
  if (opts.preset === 'auto_enhance' && !opts.customPrompt) {
    return autoEnhancePhoto(opts.imageBytes, opts.filename);
  }

  let live: { LLM_IMAGE_MODEL?: string; APP_URL?: string; PRODUCT_NAME?: string } = {};
  try {
    const mod = await import('@reeltor/db');
    if (typeof mod.getSettings === 'function') {
      live = await mod.getSettings(['LLM_IMAGE_MODEL', 'APP_URL', 'PRODUCT_NAME']);
    }
  } catch {
    // DB-free unit tests fall back to process.env.
  }

  const imageModel = resolveImageTouchupModel(opts.model, {
    ...process.env,
    ...(live.LLM_IMAGE_MODEL ? { LLM_IMAGE_MODEL: live.LLM_IMAGE_MODEL } : {}),
  });
  if (!imageModel) {
    throw new Error(
      'Generative photo touch-up unavailable: LLM_IMAGE_MODEL is not configured. Use the free "auto_enhance" preset or set LLM_IMAGE_MODEL.',
    );
  }

  const resolved = await resolveLlmConfigAsync('vision', {
    baseUrl: opts.baseUrl,
    apiKey: opts.apiKey,
  });
  const baseUrl = resolved.baseUrl || OPENROUTER_DEFAULT_BASE_URL;
  const apiKey = opts.apiKey !== undefined ? opts.apiKey.trim() : resolved.apiKey;
  if (!apiKey && !isLocalBaseUrl(baseUrl)) {
    throw new Error(
      'Image touch-up unavailable: LLM_API_KEY (or OPENROUTER_API_KEY) is not configured.',
    );
  }

  const doFetch = opts.fetchImpl ?? fetch;
  const presetKey: GenerativeTouchupPreset =
    opts.preset && opts.preset !== 'auto_enhance' ? opts.preset : 'declutter';
  const prompt = opts.customPrompt ?? PRESET_PROMPTS[presetKey];
  const sourceMime = inferMimeType(opts.filename);
  const dataUrl = `data:${sourceMime};base64,${opts.imageBytes.toString('base64')}`;

  const endpoint = baseUrl.replace(/\/+$/, '').endsWith('/chat/completions')
    ? baseUrl.replace(/\/+$/, '')
    : `${baseUrl.replace(/\/+$/, '')}/chat/completions`;

  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
  }
  if (isOpenRouterBaseUrl(baseUrl)) {
    headers['HTTP-Referer'] = live.APP_URL || process.env.APP_URL || 'https://reeltor.local';
    headers['X-Title'] = live.PRODUCT_NAME || process.env.PRODUCT_NAME || 'Realtor';
  }

  const res = await doFetch(endpoint, {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(90_000),
    body: JSON.stringify({
      model: imageModel,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: dataUrl } },
            { type: 'text', text: prompt },
          ],
        },
      ],
      modalities: ['image', 'text'],
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw Object.assign(
      new Error(`Image touch-up failed: ${res.status} ${text}`),
      { status: res.status },
    );
  }
  const payload = (await res.json()) as {
    choices?: Array<{
      message?: { images?: Array<{ image_url?: { url?: string } }> };
    }>;
  };
  const url = payload.choices?.[0]?.message?.images?.[0]?.image_url?.url;
  if (!url) {
    throw new Error('Image touch-up returned no image candidate.');
  }
  const parsed = parseImageDataUrl(url, sourceMime);
  return { ...parsed, model: imageModel };
}

export { PRESET_PROMPTS };
