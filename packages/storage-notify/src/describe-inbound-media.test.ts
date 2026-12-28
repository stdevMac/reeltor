import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DESCRIBABLE_MIME_TYPES,
  describeInboundMedia,
  resolveVisionEndpoint,
} from './describe-inbound-media';

function okResponse(content: string) {
  return {
    ok: true,
    json: async () => ({ choices: [{ message: { content } }] }),
  } as unknown as Response;
}

describe('describeInboundMedia', () => {
  it('describes an image and sends an image_url content part', async () => {
    const fetchImpl = vi.fn(async () =>
      okResponse('El comprador envio una captura de un aviso: 2 ambientes, USD 145.000.'),
    );
    const out = await describeInboundMedia({
      bytes: Buffer.from('jpegbytes'),
      mimeType: 'image/jpeg',
      lang: 'es',
      apiKey: 'k',
      model: 'google/gemini-2.5-flash',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(out).toBe('El comprador envio una captura de un aviso: 2 ambientes, USD 145.000.');
    const imageCall = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(imageCall[1].body as string);
    expect(body.messages[0].content[1].type).toBe('image_url');
    expect(body.messages[0].content[1].image_url.url).toMatch(/^data:image\/jpeg;base64,/);
  });

  it('describes a PDF with a file content part', async () => {
    const fetchImpl = vi.fn(async () => okResponse('Recibo de sueldo, ingreso mensual declarado.'));
    await describeInboundMedia({
      bytes: Buffer.from('%PDF-1.4'),
      mimeType: 'application/pdf',
      lang: 'pt',
      apiKey: 'k',
      model: 'google/gemini-2.5-flash',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const pdfCall = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(pdfCall[1].body as string);
    expect(body.messages[0].content[1].type).toBe('file');
    expect(body.messages[0].content[1].file.file_data).toMatch(/^data:application\/pdf;base64,/);
  });

  it('uses a locale-keyed prompt and falls back to en for an unknown language', async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      calls.push(JSON.parse(init.body as string).messages[0].content[0].text);
      return okResponse('x');
    });
    for (const lang of ['es', 'pt', 'en'] as const) {
      await describeInboundMedia({
        bytes: Buffer.from('a'),
        mimeType: 'image/png',
        lang,
        apiKey: 'k',
        model: 'm',
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });
    }
    expect(new Set(calls).size).toBe(3);
  });

  it('refuses a mime type outside the allowlist without calling the provider', async () => {
    const fetchImpl = vi.fn();
    const out = await describeInboundMedia({
      bytes: Buffer.from('a'),
      mimeType: 'video/mp4',
      lang: 'en',
      apiKey: 'k',
      model: 'm',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(out).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(DESCRIBABLE_MIME_TYPES).not.toContain('video/mp4');
  });

  it('returns null on a provider error instead of throwing', async () => {
    const out = await describeInboundMedia({
      bytes: Buffer.from('a'),
      mimeType: 'image/jpeg',
      lang: 'en',
      apiKey: 'k',
      model: 'm',
      fetchImpl: (async () => {
        throw new Error('network down');
      }) as unknown as typeof fetch,
    });
    expect(out).toBeNull();
  });

  it('routes through custom OpenAI-compatible LLM_BASE_URL (including local Ollama without API key)', async () => {
    const fetchImpl = vi.fn(async () => okResponse('2-bedroom apartment screenshot.'));
    const out = await describeInboundMedia({
      bytes: Buffer.from('pngbytes'),
      mimeType: 'image/png',
      lang: 'en',
      baseUrl: 'http://ollama:11434/v1',
      model: 'llava:latest',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(out).toBe('2-bedroom apartment screenshot.');
    const [calledUrl, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(calledUrl).toBe('http://ollama:11434/v1/chat/completions');
    expect((init.headers as Record<string, string>).authorization).toBeUndefined();
  });
});

describe('resolveVisionEndpoint', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('treats blank variables from Docker Compose as unset', async () => {
    for (const key of ['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_VISION_MODEL', 'LLM_MODEL', 'OPENROUTER_VISION_MODEL']) {
      vi.stubEnv(key, '');
    }
    vi.stubEnv('OPENROUTER_API_KEY', 'or-key');
    await expect(resolveVisionEndpoint({})).resolves.toEqual({
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'or-key',
      model: 'google/gemini-2.5-flash',
      visionModelSet: false,
    });
  });
});
