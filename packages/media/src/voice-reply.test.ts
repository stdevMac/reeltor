import { describe, expect, it, vi } from 'vitest';
import {
  VOICE_REPLY_MAX_CHARS,
  VOICE_REPLY_OUTPUT_FORMAT,
  synthesizeVoiceReply,
  voiceProfileFor,
} from './voice-reply';

function fakeRequest(bytes = Buffer.from('OggS-opus')) {
  return vi.fn(async () => ({
    statusCode: 200,
    body: { arrayBuffer: async () => bytes, text: async () => '' },
  })) as never;
}

describe('voiceProfileFor', () => {
  it('is keyed by language with an en fallback, never by market', () => {
    expect(voiceProfileFor('es').lang).toBe('es');
    expect(voiceProfileFor('pt').lang).toBe('pt');
    expect(voiceProfileFor('en').lang).toBe('en');
    // A locale we do not ship yet still resolves to a working profile.
    expect(voiceProfileFor('de-DE').lang).toBe('en');
    expect(voiceProfileFor(null).lang).toBe('en');
  });

  it('maps app locales and chat locales alike', () => {
    expect(voiceProfileFor('es-AR').lang).toBe('es');
    expect(voiceProfileFor('pt-BR').lang).toBe('pt');
  });
});

describe('synthesizeVoiceReply', () => {
  it('requests OGG/Opus so WhatsApp renders a native voice note', async () => {
    const requestImpl = fakeRequest();
    const put = vi.fn(async () => {});
    const out = await synthesizeVoiceReply({
      text: 'Hola, el departamento sigue disponible.',
      locale: 'es-AR',
      userId: 'user_1',
      apiKey: 'xi-key',
      requestImpl,
      put,
      urlFor: async (key) => `https://cdn.test/${key}`,
    });

    expect(out?.url).toMatch(/^https:\/\/cdn\.test\/wa-voice\/user_1\//);
    expect(out?.r2Key.endsWith('.ogg')).toBe(true);
    const [url, init] = (requestImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(String(url)).toContain(`output_format=${VOICE_REPLY_OUTPUT_FORMAT}`);
    expect((init as { headers: Record<string, string> }).headers.accept).toBe('audio/ogg');
    expect(put).toHaveBeenCalledWith(out!.r2Key, expect.any(Buffer), 'audio/ogg');
  });

  it('refuses text longer than the cap without calling the provider', async () => {
    const requestImpl = fakeRequest();
    const out = await synthesizeVoiceReply({
      text: 'a'.repeat(VOICE_REPLY_MAX_CHARS + 1),
      locale: 'en',
      userId: 'user_1',
      apiKey: 'xi-key',
      requestImpl,
      put: async () => {},
      urlFor: async (k) => k,
    });
    expect(out).toBeNull();
    expect(requestImpl).not.toHaveBeenCalled();
  });

  it('returns null instead of throwing when the provider errors', async () => {
    const out = await synthesizeVoiceReply({
      text: 'hi',
      locale: 'en',
      userId: 'user_1',
      apiKey: 'xi-key',
      requestImpl: (async () => {
        throw new Error('elevenlabs down');
      }) as never,
      put: async () => {},
      urlFor: async (k) => k,
    });
    expect(out).toBeNull();
  });

  it('returns null when no API key is configured', async () => {
    const requestImpl = fakeRequest();
    const out = await synthesizeVoiceReply({
      text: 'hi',
      locale: 'en',
      userId: 'user_1',
      apiKey: '',
      requestImpl,
      put: async () => {},
      urlFor: async (k) => k,
    });
    expect(out).toBeNull();
    expect(requestImpl).not.toHaveBeenCalled();
  });

  it('returns null cleanly when provider is none ($0 default)', async () => {
    const requestImpl = fakeRequest();
    const out = await synthesizeVoiceReply({
      text: 'Hello from Realtor',
      locale: 'en',
      userId: 'user_1',
      provider: 'none',
      apiKey: 'xi-key',
      requestImpl,
      put: async () => {},
      urlFor: async (k) => k,
    });
    expect(out).toBeNull();
    expect(requestImpl).not.toHaveBeenCalled();
  });

  it('supports OpenAI-compatible local Kokoro-FastAPI TTS with opus OGG output and zero API key', async () => {
    const requestImpl = fakeRequest();
    const put = vi.fn(async () => {});
    const out = await synthesizeVoiceReply({
      text: 'Hola, el departamento sigue disponible.',
      locale: 'es-AR',
      userId: 'user_1',
      provider: 'openai',
      baseUrl: 'http://kokoro:8880/v1',
      model: 'kokoro',
      voice: 'ef_dora',
      requestImpl,
      put,
      urlFor: async (key) => `https://cdn.test/${key}`,
    });

    expect(out?.r2Key.endsWith('.ogg')).toBe(true);
    const [url, init] = (requestImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(String(url)).toBe('http://kokoro:8880/v1/audio/speech');
    expect((init as { headers: Record<string, string> }).headers.authorization).toBeUndefined();
    const body = JSON.parse((init as { body: string }).body);
    expect(body).toMatchObject({ model: 'kokoro', voice: 'ef_dora', response_format: 'opus' });
    expect(put).toHaveBeenCalledWith(out!.r2Key, expect.any(Buffer), 'audio/ogg');
  });
});
