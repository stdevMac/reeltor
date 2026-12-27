import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import {
  touchupImage,
  autoEnhancePhoto,
  resolveImageTouchupModel,
} from '../src/touchup';

const OUT_BYTES = 'fake-edited-image-bytes';
const OUT_DATA_URL = `data:image/png;base64,${Buffer.from(OUT_BYTES).toString('base64')}`;

const ORIG_IMAGE_MODEL = process.env.LLM_IMAGE_MODEL;
const ORIG_OR_KEY = process.env.OPENROUTER_API_KEY;

beforeEach(() => {
  process.env.LLM_IMAGE_MODEL = 'google/gemini-2.5-flash-image';
  process.env.OPENROUTER_API_KEY = '';
});

afterEach(() => {
  if (ORIG_IMAGE_MODEL === undefined) delete process.env.LLM_IMAGE_MODEL;
  else process.env.LLM_IMAGE_MODEL = ORIG_IMAGE_MODEL;
  if (ORIG_OR_KEY === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = ORIG_OR_KEY;
});

function okResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function imageResponse(): Response {
  return okResponse({
    choices: [
      { message: { images: [{ type: 'image_url', image_url: { url: OUT_DATA_URL } }] } },
    ],
  });
}

describe('autoEnhancePhoto & auto_enhance preset ($0 local Sharp)', () => {
  it('enhances a JPEG photo locally via Sharp with zero API keys', async () => {
    delete process.env.LLM_IMAGE_MODEL;
    delete process.env.OPENROUTER_API_KEY;
    const sampleJpeg = await sharp({
      create: { width: 160, height: 120, channels: 3, background: { r: 120, g: 130, b: 140 } },
    })
      .jpeg()
      .toBuffer();

    const result = await touchupImage({
      imageBytes: sampleJpeg,
      filename: 'living.jpg',
      preset: 'auto_enhance',
    });

    expect(result.mimeType).toBe('image/jpeg');
    expect(result.generative).toBe(false);
    expect(result.bytes.length).toBeGreaterThan(100);
    const meta = await sharp(result.bytes).metadata();
    expect(meta.width).toBe(160);
    expect(meta.height).toBe(120);

    const direct = await autoEnhancePhoto(sampleJpeg, 'living.png');
    expect(direct.mimeType).toBe('image/png');
    expect(direct.generative).toBe(false);
  });
});

describe('touchupImage (generative presets)', () => {
  it('throws a clear error if a generative preset is requested without LLM_IMAGE_MODEL', async () => {
    delete process.env.LLM_IMAGE_MODEL;
    delete process.env.OPENROUTER_IMAGE_MODEL;
    await expect(
      touchupImage({
        imageBytes: Buffer.from('x'),
        filename: 'a.jpg',
        preset: 'declutter',
        apiKey: 'sk-test',
      }),
    ).rejects.toThrow(/LLM_IMAGE_MODEL/);
  });

  it('sends an image-edit request and returns the edited image bytes', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return imageResponse();
    }) as unknown as typeof fetch;

    const result = await touchupImage({
      imageBytes: Buffer.from('original-jpeg-bytes'),
      filename: 'living.jpg',
      preset: 'declutter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'test-key',
      fetchImpl,
    });

    expect(result.mimeType).toBe('image/png');
    expect(result.bytes.toString()).toBe(OUT_BYTES);
    expect(result.generative).toBe(true);

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect((call.init.headers as Record<string, string>).authorization).toBe(
      'Bearer test-key',
    );

    const body = JSON.parse(call.init.body as string);
    expect(body.modalities).toEqual(['image', 'text']);
    expect(body.model).toBe('google/gemini-2.5-flash-image');

    const content = body.messages[0].content as Array<Record<string, any>>;
    const imgPart = content.find((p) => p.type === 'image_url');
    expect(imgPart?.image_url?.url).toBe(
      `data:image/jpeg;base64,${Buffer.from('original-jpeg-bytes').toString('base64')}`,
    );
    const textPart = content.find((p) => p.type === 'text');
    expect(textPart?.text?.toLowerCase()).toContain('clutter');
  });

  it('uses a custom prompt over the preset when provided', async () => {
    let sentText = '';
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string);
      sentText = body.messages[0].content.find((p: any) => p.type === 'text').text;
      return imageResponse();
    }) as unknown as typeof fetch;

    await touchupImage({
      imageBytes: Buffer.from('x'),
      filename: 'a.png',
      customPrompt: 'make it rain',
      apiKey: 'k',
      fetchImpl,
    });

    expect(sentText).toBe('make it rain');
  });

  it('throws when no API key is configured for remote generative touchup', async () => {
    await expect(
      touchupImage({ imageBytes: Buffer.from('x'), filename: 'a.jpg', apiKey: '' }),
    ).rejects.toThrow(/LLM_API_KEY|OPENROUTER_API_KEY/);
  });

  it('throws when the response contains no image', async () => {
    const fetchImpl = vi.fn(async () =>
      okResponse({ choices: [{ message: { images: [] } }] }),
    ) as unknown as typeof fetch;

    await expect(
      touchupImage({
        imageBytes: Buffer.from('x'),
        filename: 'a.jpg',
        apiKey: 'k',
        fetchImpl,
      }),
    ).rejects.toThrow(/no image/i);
  });

  it('surfaces a non-2xx response as an error', async () => {
    const fetchImpl = vi.fn(async () => {
      return {
        ok: false,
        status: 429,
        json: async () => ({}),
        text: async () => 'rate limited',
      } as unknown as Response;
    }) as unknown as typeof fetch;

    await expect(
      touchupImage({
        imageBytes: Buffer.from('x'),
        filename: 'a.jpg',
        apiKey: 'k',
        fetchImpl,
      }),
    ).rejects.toThrow(/429/);
  });
});

describe('resolveImageTouchupModel', () => {
  it('treats the empty LLM_IMAGE_MODEL Compose passes as unset', () => {
    expect(
      resolveImageTouchupModel(undefined, {
        LLM_IMAGE_MODEL: '',
        OPENROUTER_IMAGE_MODEL: 'legacy/model',
      }),
    ).toBe('legacy/model');
  });
});
