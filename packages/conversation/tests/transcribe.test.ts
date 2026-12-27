import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STT_BASE_URL,
  isSttConfigured,
  transcribeAudio,
} from '../src/transcribe';

const AUDIO_URL = 'https://media.example/voice.ogg';
const STT_URL = `${DEFAULT_STT_BASE_URL}/audio/transcriptions`;

function fakeAudioBuf(): Buffer {
  return Buffer.from([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00]);
}

function makeFetch(opts: {
  audioOk: boolean;
  sttText?: string | null;
  sttLang?: string;
  sttStatus?: number;
  fetchThrows?: boolean;
}) {
  return async (url: string | URL | Request): Promise<Response> => {
    const urlStr = url.toString();
    if (opts.fetchThrows) {
      throw new Error('network error');
    }
    if (urlStr === AUDIO_URL) {
      if (!opts.audioOk) {
        return {
          ok: false,
          status: 404,
          arrayBuffer: async () => new ArrayBuffer(0),
        } as unknown as Response;
      }
      const buf = fakeAudioBuf();
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () =>
          buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      } as unknown as Response;
    }
    if (urlStr.endsWith('/audio/transcriptions')) {
      const status = opts.sttStatus ?? 200;
      if (status !== 200) {
        return new Response('error', { status });
      }
      return new Response(
        JSON.stringify({
          text: opts.sttText ?? '',
          ...(opts.sttLang ? { language: opts.sttLang } : {}),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return { ok: false, status: 500 } as unknown as Response;
  };
}

describe('isSttConfigured', () => {
  it('returns true with API key or local STT_BASE_URL, false otherwise', () => {
    expect(isSttConfigured({})).toBe(false);
    expect(isSttConfigured({ STT_API_KEY: 'gsk_123' })).toBe(true);
    expect(isSttConfigured({ STT_BASE_URL: 'http://speaches:8000/v1' })).toBe(true);
    expect(isSttConfigured({ STT_BASE_URL: 'http://localhost:8000/v1' })).toBe(true);
    expect(isSttConfigured({ STT_BASE_URL: 'https://api.groq.com/openai/v1' })).toBe(false);
  });
});

describe('transcribeAudio (OpenAI /v1/audio/transcriptions)', () => {
  it('returns transcript on success via multipart upload', async () => {
    const fetchImpl = makeFetch({
      audioOk: true,
      sttText: '¿Cuántos pisos tiene?',
      sttLang: 'es',
    });
    const result = await transcribeAudio({
      url: AUDIO_URL,
      mimeType: 'audio/ogg',
      apiKey: 'test-key',
      model: 'whisper-large-v3-turbo',
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(result).toEqual({ text: '¿Cuántos pisos tiene?', lang: 'es' });
  });

  it('supports direct buffer input and local STT server without API key', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl = async (
      url: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      calls.push([url.toString(), init]);
      return new Response(JSON.stringify({ text: 'hello local whisper' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const result = await transcribeAudio({
      buffer: fakeAudioBuf(),
      mimeType: 'audio/mp3',
      baseUrl: 'http://speaches:8000/v1',
      model: 'Systran/faster-whisper-small',
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(result).toEqual({ text: 'hello local whisper', lang: 'auto' });
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0]!;
    expect(url).toBe('http://speaches:8000/v1/audio/transcriptions');
    expect((init?.headers as Record<string, string>)?.Authorization).toBeUndefined();
    expect(init?.body).toBeInstanceOf(FormData);
    const form = init?.body as FormData;
    expect(form.get('model')).toBe('Systran/faster-whisper-small');
    const file = form.get('file') as File;
    expect(file).toBeTruthy();
    expect(file.name).toBe('audio.mp3');
  });

  it('sends Bearer auth and multipart FormData to remote STT endpoint', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchImpl = async (
      url: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const urlStr = url.toString();
      calls.push([urlStr, init]);
      if (urlStr === AUDIO_URL) {
        const buf = fakeAudioBuf();
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () =>
            buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
        } as unknown as Response;
      }
      return new Response(JSON.stringify({ text: 'hola' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    await transcribeAudio({
      url: AUDIO_URL,
      mimeType: 'audio/opus',
      apiKey: 'gsk-test',
      model: 'whisper-large-v3-turbo',
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(calls).toHaveLength(2);
    const [sttUrl, sttInit] = calls[1]!;
    expect(sttUrl).toBe(STT_URL);
    expect((sttInit?.headers as Record<string, string>).Authorization).toBe(
      'Bearer gsk-test',
    );
    const form = sttInit?.body as FormData;
    expect(form.get('model')).toBe('whisper-large-v3-turbo');
    const file = form.get('file') as File;
    expect(file.name).toBe('audio.ogg');
  });

  it('returns null when audio download returns 404', async () => {
    const fetchImpl = makeFetch({ audioOk: false });
    const result = await transcribeAudio({
      url: AUDIO_URL,
      mimeType: 'audio/ogg',
      apiKey: 'test-key',
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(result).toBeNull();
  });

  it('returns null when STT returns empty text', async () => {
    const fetchImpl = makeFetch({ audioOk: true, sttText: '' });
    const result = await transcribeAudio({
      url: AUDIO_URL,
      mimeType: 'audio/ogg',
      apiKey: 'test-key',
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(result).toBeNull();
  });

  it('returns null when fetch throws', async () => {
    const fetchImpl = makeFetch({ audioOk: true, fetchThrows: true });
    const result = await transcribeAudio({
      url: AUDIO_URL,
      mimeType: 'audio/ogg',
      apiKey: 'test-key',
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(result).toBeNull();
  });

  it('returns null when audio buffer is empty', async () => {
    const fetchImpl = async (): Promise<Response> =>
      ({
        ok: true,
        status: 200,
        arrayBuffer: async () => new ArrayBuffer(0),
      }) as unknown as Response;

    const result = await transcribeAudio({
      url: AUDIO_URL,
      mimeType: 'audio/ogg',
      apiKey: 'test-key',
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(result).toBeNull();
  });

  it('returns null when audio buffer exceeds maxBytes without calling STT', async () => {
    const bigBuf = Buffer.alloc(1024, 0x41);
    let sttCalled = false;
    const fetchImpl = async (url: string | URL | Request): Promise<Response> => {
      if (url.toString().endsWith('/audio/transcriptions')) {
        sttCalled = true;
      }
      return new Response(JSON.stringify({ text: 'nope' }), { status: 200 });
    };

    const result = await transcribeAudio({
      buffer: bigBuf,
      mimeType: 'audio/ogg',
      apiKey: 'test-key',
      maxBytes: 512,
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(result).toBeNull();
    expect(sttCalled).toBe(false);
  });

  it('returns null when remote STT has no API key', async () => {
    const fetchImpl = makeFetch({ audioOk: true, sttText: 'should not run' });
    const result = await transcribeAudio({
      buffer: fakeAudioBuf(),
      mimeType: 'audio/ogg',
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: '',
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(result).toBeNull();
  });

  it('returns null when STT response is not ok', async () => {
    const fetchImpl = makeFetch({ audioOk: true, sttStatus: 429 });
    const result = await transcribeAudio({
      url: AUDIO_URL,
      mimeType: 'audio/ogg',
      apiKey: 'test-key',
      fetchImpl: fetchImpl as typeof fetch,
    });
    expect(result).toBeNull();
  });
});

describe('blank STT environment', () => {
  it('uses the defaults when compose passes empty strings', async () => {
    const saved = { url: process.env.STT_BASE_URL, model: process.env.STT_MODEL };
    process.env.STT_BASE_URL = '';
    process.env.STT_MODEL = '';
    try {
      let model: unknown;
      const out = await transcribeAudio({
        buffer: fakeAudioBuf(),
        mimeType: 'audio/ogg',
        apiKey: 'gsk_test',
        fetchImpl: (async (url: string, init: RequestInit) => {
          expect(String(url)).toBe(STT_URL);
          model = (init.body as FormData).get('model');
          return new Response(JSON.stringify({ text: 'hola' }), {
            headers: { 'content-type': 'application/json' },
          });
        }) as unknown as typeof fetch,
      });
      expect(out?.text).toBe('hola');
      expect(model).toBe('whisper-large-v3-turbo');
    } finally {
      if (saved.url === undefined) delete process.env.STT_BASE_URL;
      else process.env.STT_BASE_URL = saved.url;
      if (saved.model === undefined) delete process.env.STT_MODEL;
      else process.env.STT_MODEL = saved.model;
    }
  });
});
