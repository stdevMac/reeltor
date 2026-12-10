import { afterEach, describe, expect, it, vi } from 'vitest';

const ORIGINAL_OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  if (ORIGINAL_OPENROUTER_API_KEY === undefined) {
    delete process.env.OPENROUTER_API_KEY;
  } else {
    process.env.OPENROUTER_API_KEY = ORIGINAL_OPENROUTER_API_KEY;
  }
});

describe('classifyPhoto', () => {
  it('throws when OPENROUTER_API_KEY is missing instead of silently returning general', async () => {
    delete process.env.OPENROUTER_API_KEY;
    const { classifyPhoto } = await import('../src/classify-photo');

    await expect(classifyPhoto('https://example.test/photo.jpg')).rejects.toMatchObject({
      code: 'missing_openrouter_key',
    });
  });

  it('throws on model HTTP failure instead of silently returning general', async () => {
    process.env.OPENROUTER_API_KEY = 'test-key';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('unavailable', { status: 503 })),
    );
    const { classifyPhoto } = await import('../src/classify-photo');

    await expect(classifyPhoto('https://example.test/photo.jpg')).rejects.toMatchObject({
      code: 'openrouter_http_error',
    });
  });

  it('throws on an invalid model tag instead of silently returning general', async () => {
    process.env.OPENROUTER_API_KEY = 'test-key';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          choices: [{ message: { content: 'spaceship' } }],
        }),
      ),
    );
    const { classifyPhoto } = await import('../src/classify-photo');

    await expect(classifyPhoto('https://example.test/photo.jpg')).rejects.toMatchObject({
      code: 'openrouter_invalid_response',
    });
  });

  it('returns a valid room tag from the model response', async () => {
    process.env.OPENROUTER_API_KEY = 'test-key';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          choices: [{ message: { content: 'kitchen' } }],
        }),
      ),
    );
    const { classifyPhoto } = await import('../src/classify-photo');

    await expect(classifyPhoto('https://example.test/photo.jpg')).resolves.toBe('kitchen');
  });
});
