import {
  OpenAiCompatibleClient,
  isLlmConfigured,
  isLlmConfiguredAsync,
  resolveLlmConfigAsync,
  type LlmClient,
} from '@reeltor/conversation/llm-client';
import { getObjectBuffer } from '@reeltor/storage-notify/r2';
import { PHOTO_CLASSIFY_MODEL } from './env';

const ROOM_TAGS = [
  'general', 'kitchen', 'bathroom', 'bedroom', 'living', 'dining',
  'balcony', 'hallway', 'exterior', 'pool', 'garage', 'laundry',
  'closet', 'office',
] as const;

export type RoomTag = (typeof ROOM_TAGS)[number];

export { ROOM_TAGS };

export type PhotoClassificationErrorCode =
  | 'missing_openrouter_key'
  | 'openrouter_http_error'
  | 'openrouter_invalid_response'
  | 'openrouter_request_failed';

export class PhotoClassificationError extends Error {
  code: PhotoClassificationErrorCode;

  constructor(code: PhotoClassificationErrorCode, message: string) {
    super(message);
    this.name = 'PhotoClassificationError';
    this.code = code;
  }
}

export function isPhotoClassificationConfigured(): boolean {
  return isLlmConfigured();
}

export async function isPhotoClassificationConfiguredAsync(): Promise<boolean> {
  return isLlmConfiguredAsync();
}

export type ClassifyPhotoInput =
  | string
  | {
      imageUrl?: string;
      /** Storage key: loaded via `getObjectBuffer()` as a data URI (never localhost HTTP). */
      r2Key?: string;
      /** Direct image buffer: converted to a data URI. */
      imageBuffer?: Buffer;
      mimeType?: string;
      llm?: LlmClient;
      getObjectBufferImpl?: (key: string) => Promise<Buffer>;
    };

function inferMimeFromKey(key: string): string {
  const lower = key.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

async function resolveVisionImageUrl(input: ClassifyPhotoInput): Promise<string> {
  if (typeof input === 'string') return input;
  if (input.imageBuffer) {
    const mime = input.mimeType ?? 'image/jpeg';
    return `data:${mime};base64,${input.imageBuffer.toString('base64')}`;
  }
  if (input.r2Key) {
    const getBuf = input.getObjectBufferImpl ?? getObjectBuffer;
    const buf = await getBuf(input.r2Key);
    const mime = input.mimeType ?? inferMimeFromKey(input.r2Key);
    return `data:${mime};base64,${buf.toString('base64')}`;
  }
  if (input.imageUrl) return input.imageUrl;
  throw new PhotoClassificationError(
    'openrouter_request_failed',
    'classifyPhoto requires imageUrl, r2Key, or imageBuffer',
  );
}

/**
 * Classify a real-estate listing photo into one of `ROOM_TAGS` using the
 * unified `OpenAiCompatibleClient` (`role: 'vision'`).
 *
 * Accepts either a URL/data URI string OR `{ r2Key }` (which reads directly
 * via `getObjectBuffer()` as a base64 data URI, avoiding `localhost` HTTP
 * loopback in self-hosted local-storage mode).
 */
export async function classifyPhoto(input: ClassifyPhotoInput): Promise<RoomTag> {
  const injectedLlm = typeof input === 'object' ? input.llm : undefined;
  if (!injectedLlm && !(await isPhotoClassificationConfiguredAsync())) {
    throw new PhotoClassificationError(
      'missing_openrouter_key',
      'LLM is not configured for photo classification',
    );
  }

  try {
    const visionUrl = await resolveVisionImageUrl(input);
    const resolved = await resolveLlmConfigAsync('vision');
    const model =
      [
        resolved.model,
        process.env.LLM_VISION_MODEL,
        process.env.PHOTO_CLASSIFY_MODEL,
        process.env.LLM_MODEL,
        PHOTO_CLASSIFY_MODEL,
      ]
        .map((v) => v?.trim())
        .find((v) => Boolean(v)) ?? resolved.model;

    const client: LlmClient =
      injectedLlm ??
      new OpenAiCompatibleClient({
        role: 'vision',
        baseUrl: resolved.baseUrl,
        apiKey: resolved.apiKey,
        model,
        jsonMode: resolved.jsonMode,
        timeoutMs: 10_000,
        maxAttempts: 1,
        totalDeadlineMs: 12_000,
      });

    const result = await client.complete({
      system:
        'Classify this real estate listing photo into exactly one room category. Respond with only the tag, lowercase, no punctuation. Valid tags: general, kitchen, bathroom, bedroom, living, dining, balcony, hallway, exterior, pool, garage, laundry, closet, office.',
      user: [
        {
          type: 'image_url',
          image_url: { url: visionUrl },
        },
      ],
      temperature: 0,
      maxTokens: 10,
    });

    const raw = result.text.trim().toLowerCase().replace(/[^a-z]/g, '');
    if (!(ROOM_TAGS as readonly string[]).includes(raw)) {
      throw new PhotoClassificationError(
        'openrouter_invalid_response',
        `Vision model returned an invalid room tag: ${raw || '<empty>'}`,
      );
    }
    return raw as RoomTag;
  } catch (err) {
    if (err instanceof PhotoClassificationError) throw err;
    const status = (err as { status?: number } | null)?.status;
    if (typeof status === 'number') {
      throw new PhotoClassificationError(
        'openrouter_http_error',
        `Vision photo classification failed with HTTP ${status}`,
      );
    }
    throw new PhotoClassificationError(
      'openrouter_request_failed',
      err instanceof Error ? err.message : String(err),
    );
  }
}

/**
 * Graceful no-model wrapper: returns `null` when no LLM is configured so
 * self-hosted instances without AI keys skip classification cleanly.
 */
export async function classifyPhotoOrSkip(
  input: ClassifyPhotoInput,
): Promise<RoomTag | null> {
  const injectedLlm = typeof input === 'object' ? input.llm : undefined;
  if (!injectedLlm && !(await isPhotoClassificationConfiguredAsync())) {
    return null;
  }
  return classifyPhoto(input);
}
