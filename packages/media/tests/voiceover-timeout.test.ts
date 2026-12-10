import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// H10: the ElevenLabs TTS POST had no AbortSignal timeout (unlike Veo/R2). A
// hung request pins a video at `processing` indefinitely and evades both
// stuck-job detectors: BullMQ renews the lock while the process is alive and
// awaiting, and the wedged-queue healthcheck only inspects *waiting* jobs.
// generateVoiceover must pass AbortSignal.timeout (60–120s) to undici.

const KEYS = ['TTS_PROVIDER', 'ELEVENLABS_API_KEY', 'ELEVENLABS_VOICE_ID', 'TTS_BASE_URL', 'TTS_API_KEY', 'TTS_MODEL', 'TTS_VOICE'] as const;
const origEnv: Record<string, string | undefined> = {};
for (const k of KEYS) origEnv[k] = process.env[k];

beforeEach(() => {
  process.env.TTS_PROVIDER = 'elevenlabs';
  process.env.ELEVENLABS_API_KEY = 'test-elevenlabs-key';
  process.env.ELEVENLABS_VOICE_ID = 'test-voice-id';
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.doUnmock('undici');
  for (const [k, v] of Object.entries(origEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('generateVoiceover bounded timeout (H10)', () => {
  it('passes AbortSignal.timeout to the ElevenLabs request', async () => {
    const request = vi.fn().mockResolvedValue({
      statusCode: 200,
      body: {
        arrayBuffer: async () => new ArrayBuffer(8),
        text: async () => '',
      },
    });
    vi.doMock('undici', () => ({ request }));

    // Re-import after mock so voiceover sees the mocked undici.
    const { generateVoiceover } = await import('../src/voiceover');
    await generateVoiceover(
      {
        address: '123 Test St',
        price: 'USD 500,000',
        beds: 3,
        baths: 2,
      },
      'en',
    );

    expect(request).toHaveBeenCalledTimes(1);
    const opts = request.mock.calls[0]![1] as { signal?: AbortSignal };
    expect(opts.signal).toBeInstanceOf(AbortSignal);
  });

  it('returns null cleanly when TTS_PROVIDER is none (default $0 mode)', async () => {
    process.env.TTS_PROVIDER = 'none';
    const request = vi.fn();
    vi.doMock('undici', () => ({ request }));
    const { generateVoiceover } = await import('../src/voiceover');
    const out = await generateVoiceover(
      { address: '123 Test St', price: 'USD 500,000' },
      'en',
    );
    expect(out).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('calls OpenAI-compatible /audio/speech for local Kokoro-FastAPI without API key', async () => {
    process.env.TTS_PROVIDER = 'openai';
    process.env.TTS_BASE_URL = 'http://kokoro:8880/v1';
    delete process.env.TTS_API_KEY;
    process.env.TTS_MODEL = 'kokoro';
    process.env.TTS_VOICE = 'af_bella';

    const request = vi.fn().mockResolvedValue({
      statusCode: 200,
      body: {
        arrayBuffer: async () => new ArrayBuffer(16),
        text: async () => '',
      },
    });
    vi.doMock('undici', () => ({ request }));

    const { generateVoiceover } = await import('../src/voiceover');
    const path = await generateVoiceover(
      { address: '123 Maple St', price: 'USD 300,000' },
      'en',
    );
    expect(path).toMatch(/\.mp3$/);
    expect(request).toHaveBeenCalledTimes(1);
    const [url, init] = request.mock.calls[0]! as [string, { headers: Record<string, string>; body: string }];
    expect(url).toBe('http://kokoro:8880/v1/audio/speech');
    expect(init.headers.authorization).toBeUndefined();
    const parsed = JSON.parse(init.body);
    expect(parsed.model).toBe('kokoro');
    expect(parsed.voice).toBe('af_bella');
    expect(parsed.response_format).toBe('mp3');
  });
});
