import sharp from 'sharp';
import {
  createLlmClientAsync,
  extractJsonFromText,
  type LlmClient,
} from '@reeltor/conversation/llm-client';
import { getObjectBuffer } from '@reeltor/storage-notify/r2';

export interface BrandExtractInput {
  /** Storage key loaded via `getObjectBuffer()` as a data URI (never localhost HTTP). */
  r2Key?: string;
  /** Direct logo/brand image buffer. */
  imageBuffer?: Buffer;
  mimeType?: string;
  llm?: LlmClient | null;
  getObjectBufferImpl?: (key: string) => Promise<Buffer>;
}

export interface ExtractedBrandStyle {
  primaryColor: string;
  accentColor: string;
  tone: 'editorial' | 'warm' | 'modern' | 'luxury';
  brandName?: string;
  source: 'llm' | 'sharp_fallback';
}

const BRAND_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['primaryColor', 'accentColor', 'tone'],
  properties: {
    primaryColor: { type: 'string' },
    accentColor: { type: 'string' },
    tone: { type: 'string', enum: ['editorial', 'warm', 'modern', 'luxury'] },
    brandName: { type: 'string' },
  },
};

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
  );
}

function isValidHex(color: unknown): color is string {
  return typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color.trim());
}

/**
 * Local $0 fallback: inspect the image buffer with Sharp to derive a
 * harmonious primary/accent palette without calling an external vision API.
 */
async function fallbackBrandFromBuffer(
  buf: Buffer,
): Promise<ExtractedBrandStyle> {
  try {
    const stats = await sharp(buf).removeAlpha().stats();
    const dom = stats.dominant;
    const primaryColor = rgbToHex(dom.r, dom.g, dom.b);
    const accentColor = rgbToHex(
      Math.min(255, dom.r + 36),
      Math.min(255, dom.g + 28),
      Math.min(255, dom.b + 18),
    );
    return {
      primaryColor,
      accentColor,
      tone: 'modern',
      source: 'sharp_fallback',
    };
  } catch {
    return {
      primaryColor: '#1f2937',
      accentColor: '#c8a97e',
      tone: 'modern',
      source: 'sharp_fallback',
    };
  }
}

function inferMime(key?: string, explicit?: string): string {
  if (explicit) return explicit;
  const lower = (key ?? '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

/**
 * Extract brand palette & visual tone from a logo or brand image using
 * `OpenAiCompatibleClient` (`role: 'vision'`). Always loads storage objects
 * via `getObjectBuffer()` and sends a base64 `data:` URI (never `localhost`
 * HTTP). Degrades cleanly to local Sharp dominant-color extraction when no
 * LLM is configured.
 */
export async function extractBrandStyle(
  input: BrandExtractInput,
): Promise<ExtractedBrandStyle> {
  const getBuf = input.getObjectBufferImpl ?? getObjectBuffer;
  const buf =
    input.imageBuffer ?? (input.r2Key ? await getBuf(input.r2Key) : undefined);
  if (!buf || buf.length === 0) {
    return {
      primaryColor: '#1f2937',
      accentColor: '#c8a97e',
      tone: 'modern',
      source: 'sharp_fallback',
    };
  }

  const client: LlmClient | null =
    input.llm !== undefined
      ? input.llm
      : await createLlmClientAsync('vision', { timeoutMs: 12_000 });

  if (!client) {
    return fallbackBrandFromBuffer(buf);
  }

  const mime = inferMime(input.r2Key, input.mimeType);
  const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;

  try {
    const res = await client.complete({
      system:
        'Extract the primary brand hex color, secondary accent hex color, visual tone (editorial, warm, modern, or luxury), and brand name (if legible) from this real-estate logo or brand image. Return JSON only.',
      user: [
        { type: 'image_url', image_url: { url: dataUrl } },
        { type: 'text', text: 'Extract brand colors and tone as JSON.' },
      ],
      temperature: 0,
      maxTokens: 150,
      responseSchema: BRAND_SCHEMA,
    });
    const parsed = JSON.parse(extractJsonFromText(res.text)) as Partial<ExtractedBrandStyle>;
    if (isValidHex(parsed.primaryColor) && isValidHex(parsed.accentColor)) {
      const tone =
        parsed.tone === 'editorial' ||
        parsed.tone === 'warm' ||
        parsed.tone === 'modern' ||
        parsed.tone === 'luxury'
          ? parsed.tone
          : 'modern';
      return {
        primaryColor: parsed.primaryColor.trim(),
        accentColor: parsed.accentColor.trim(),
        tone,
        ...(typeof parsed.brandName === 'string' && parsed.brandName.trim()
          ? { brandName: parsed.brandName.trim() }
          : {}),
        source: 'llm',
      };
    }
  } catch {
    // Degrade gracefully to local Sharp palette extraction.
  }

  return fallbackBrandFromBuffer(buf);
}
