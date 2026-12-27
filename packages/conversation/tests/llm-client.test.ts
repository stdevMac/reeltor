import { describe, expect, it, vi } from 'vitest';
import {
  FakeLlmClient,
  GeminiClient,
  OpenAiCompatibleClient,
  OpenRouterClient,
  createLlmClient,
  isLlmConfigured,
  resolveLlmConfig,
} from '../src/llm-client';
import { handleInbound } from '../src/handler';
import type { Listing } from '@reeltor/db';

function okResponse() {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [{ content: { parts: [{ text: '{"answer":"hi"}' }] } }],
    }),
    text: async () => '',
  } as unknown as Response;
}

describe('GeminiClient responseSchema (AI-8)', () => {
  it('forwards responseSchema in generationConfig when provided', async () => {
    const fetchImpl = vi.fn(
      async (..._args: Parameters<typeof fetch>) => okResponse(),
    );
    const client = new GeminiClient({
      apiKey: 'k',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const r = await client.complete({ system: 's', user: 'u', responseSchema: { type: 'object' } });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [, init] = fetchImpl.mock.calls[0]!;
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.generationConfig.responseSchema).toEqual({ type: 'object' });
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(r.text).toBe('{"answer":"hi"}');
  });

  it('omits responseSchema when not provided', async () => {
    const fetchImpl = vi.fn(
      async (..._args: Parameters<typeof fetch>) => okResponse(),
    );
    const client = new GeminiClient({
      apiKey: 'k',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const r = await client.complete({ system: 's', user: 'u' });
    const [, init] = fetchImpl.mock.calls[0]!;
    const body = JSON.parse((init as RequestInit).body as string);
    expect('responseSchema' in body.generationConfig).toBe(false);
    expect(r.text).toBe('{"answer":"hi"}');
  });
});

describe('LlmResult contract', () => {
  it('FakeLlmClient wraps queued strings into LlmResult', async () => {
    const fake = new FakeLlmClient(['{"a":1}']);
    const r = await fake.complete({ system: 's', user: 'u' });
    expect(r.text).toBe('{"a":1}');
    expect(r.model).toBe('fake');
    expect(r.costUsd).toBe(0);
    expect(r.attempts).toBe(1);
    expect(r.fallbackUsed).toBe(false);
  });

  it('FakeLlmClient returns empty text when queue is exhausted', async () => {
    const fake = new FakeLlmClient();
    const r = await fake.complete({ system: 's', user: 'u' });
    expect(r.text).toBe('');
  });
});

function okOpenRouterResponse(body: Record<string, unknown> = {}) {
  return new Response(
    JSON.stringify({
      model: 'google/gemini-2.5-flash',
      choices: [{ message: { content: '{"ok":true}' } }],
      usage: { cost: 0.0001, prompt_tokens: 100, completion_tokens: 20 },
      ...body,
    }),
    { status: 200 },
  );
}

describe('OpenRouterClient structured output', () => {
  it('sends response_format json_schema strict + require_parameters when responseSchema given', async () => {
    const fetchImpl = vi.fn(
      async (..._args: Parameters<typeof fetch>) => okOpenRouterResponse(),
    );
    const client = new OpenRouterClient({
      apiKey: 'k', model: 'google/gemini-2.5-flash',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.complete({
      system: 's', user: 'u',
      responseSchema: { type: 'object', properties: {}, additionalProperties: false },
      maxTokens: 200,
    });
    const [, init] = fetchImpl.mock.calls[0]!;
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.response_format).toEqual({
      type: 'json_schema',
      json_schema: {
        name: 'decision',
        strict: true,
        schema: { type: 'object', properties: {}, additionalProperties: false },
      },
    });
    expect(body.provider).toEqual({ require_parameters: true });
    expect(body.max_tokens).toBe(200);
    expect(body.temperature).toBe(0.2);
    expect(body.messages).toEqual([
      { role: 'system', content: 's' },
      { role: 'user', content: 'u' },
    ]);
    expect(body.model).toBe('google/gemini-2.5-flash');
  });

  it('omits response_format when no schema is given', async () => {
    const fetchImpl = vi.fn(
      async (..._args: Parameters<typeof fetch>) => okOpenRouterResponse(),
    );
    const client = new OpenRouterClient({
      apiKey: 'k',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.complete({ system: 's', user: 'u' });
    const [, init] = fetchImpl.mock.calls[0]!;
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.response_format).toBeUndefined();
    expect(body.provider).toBeUndefined();
  });

  it('can keep json_schema while omitting provider require_parameters for OpenRouter compatibility', async () => {
    const fetchImpl = vi.fn(
      async (..._args: Parameters<typeof fetch>) =>
        okOpenRouterResponse({ model: 'openai/gpt-5.6-luna' }),
    );
    const client = new OpenRouterClient({
      apiKey: 'k',
      model: 'openai/gpt-5.6-luna',
      requireParametersForSchema: false,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.complete({
      system: 's',
      user: 'u',
      responseSchema: { type: 'object', properties: {}, additionalProperties: false },
    });
    const body = JSON.parse((fetchImpl.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.response_format?.type).toBe('json_schema');
    expect(body.provider).toBeUndefined();
  });

  it('passes configured OpenRouter reasoning controls through to the request body', async () => {
    const fetchImpl = vi.fn(
      async (..._args: Parameters<typeof fetch>) => okOpenRouterResponse(),
    );
    const client = new OpenRouterClient({
      apiKey: 'k',
      model: 'google/gemini-2.5-flash',
      reasoning: { enabled: false },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.complete({ system: 's', user: 'u' });
    const body = JSON.parse((fetchImpl.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.reasoning).toEqual({ enabled: false });
  });
});

describe('OpenRouterClient fallback + usage', () => {
  it('sends models array when fallbackModels configured', async () => {
    const fetchImpl = vi.fn(
      async (..._args: Parameters<typeof fetch>) => okOpenRouterResponse(),
    );
    const client = new OpenRouterClient({
      apiKey: 'k',
      model: 'google/gemini-2.5-flash',
      fallbackModels: ['google/gemini-2.5-flash-lite'],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.complete({ system: 's', user: 'u' });
    const body = JSON.parse((fetchImpl.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.models).toEqual([
      'google/gemini-2.5-flash',
      'google/gemini-2.5-flash-lite',
    ]);
  });

  it('reports fallbackUsed + parses usage when a fallback model answered', async () => {
    const fetchImpl = vi.fn(
      async (..._args: Parameters<typeof fetch>) =>
        okOpenRouterResponse({
          model: 'google/gemini-2.5-flash-lite',
          usage: {
            cost: 0.00005,
            prompt_tokens: 90,
            completion_tokens: 15,
            completion_tokens_details: { reasoning_tokens: 5 },
          },
        }),
    );
    const client = new OpenRouterClient({
      apiKey: 'k',
      model: 'google/gemini-2.5-flash',
      fallbackModels: ['google/gemini-2.5-flash-lite'],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const r = await client.complete({ system: 's', user: 'u' });
    expect(r.fallbackUsed).toBe(true);
    expect(r.model).toBe('google/gemini-2.5-flash-lite');
    expect(r.costUsd).toBeCloseTo(0.00005);
    expect(r.reasoningTokens).toBe(5);
  });

  it('omits models array without fallbackModels', async () => {
    const fetchImpl = vi.fn(
      async (..._args: Parameters<typeof fetch>) => okOpenRouterResponse(),
    );
    const client = new OpenRouterClient({
      apiKey: 'k',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.complete({ system: 's', user: 'u' });
    const body = JSON.parse((fetchImpl.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.models).toBeUndefined();
  });

  it('reports fallbackUsed=false when response model equals the requested primary', async () => {
    const fetchImpl = vi.fn(
      async (..._args: Parameters<typeof fetch>) =>
        okOpenRouterResponse({ model: 'google/gemini-2.5-flash' }),
    );
    const client = new OpenRouterClient({
      apiKey: 'k',
      model: 'google/gemini-2.5-flash',
      fallbackModels: ['google/gemini-2.5-flash-lite'],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const r = await client.complete({ system: 's', user: 'u' });
    expect(r.fallbackUsed).toBe(false);
    expect(r.model).toBe('google/gemini-2.5-flash');
  });
});

describe('safety settings + key hygiene', () => {
  it('OpenRouterClient sends explicit Gemini safetySettings (2.5 defaults to OFF)', async () => {
    const fetchImpl = vi.fn(
      async (..._args: Parameters<typeof fetch>) => okOpenRouterResponse(),
    );
    const client = new OpenRouterClient({
      apiKey: 'k',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.complete({ system: 's', user: 'u' });
    const body = JSON.parse((fetchImpl.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.safetySettings).toEqual([
      { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
      { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
      { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
      { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
    ]);
  });

  it('OpenRouterClient omits Gemini-only safetySettings for non-Gemini models', async () => {
    const fetchImpl = vi.fn(
      async (..._args: Parameters<typeof fetch>) =>
        okOpenRouterResponse({ model: 'openai/gpt-5.6-luna' }),
    );
    const client = new OpenRouterClient({
      apiKey: 'k',
      model: 'openai/gpt-5.6-luna',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.complete({ system: 's', user: 'u' });
    const body = JSON.parse((fetchImpl.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.safetySettings).toBeUndefined();
  });

  it('GeminiClient sends the API key as a header, not in the URL', async () => {
    const fetchImpl = vi.fn(
      async (..._args: Parameters<typeof fetch>) =>
        new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'x' }] } }] }), { status: 200 }),
    );
    const client = new GeminiClient({ apiKey: 'SECRET', fetchImpl: fetchImpl as unknown as typeof fetch });
    await client.complete({ system: 's', user: 'u' });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url as string).not.toContain('SECRET');
    expect((init as RequestInit).headers as Record<string, string>).toMatchObject({ 'x-goog-api-key': 'SECRET' });
  });
});

describe('OpenRouterClient retry/timeout', () => {
  it('retries on 429 then succeeds, reporting attempts', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(okOpenRouterResponse());
    const client = new OpenRouterClient({
      apiKey: 'k', fetchImpl: fetchImpl as unknown as typeof fetch, backoffBaseMs: 1,
    });
    const r = await client.complete({ system: 's', user: 'u' });
    expect(r.attempts).toBe(2);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('does NOT retry on 400', async () => {
    const fetchImpl = vi.fn(async () => new Response('bad request', { status: 400 }));
    const client = new OpenRouterClient({
      apiKey: 'k', fetchImpl: fetchImpl as unknown as typeof fetch, backoffBaseMs: 1,
    });
    await expect(client.complete({ system: 's', user: 'u' })).rejects.toThrow(/400/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('gives up after maxAttempts on repeated 503', async () => {
    const fetchImpl = vi.fn(async () => new Response('upstream down', { status: 503 }));
    const client = new OpenRouterClient({
      apiKey: 'k', fetchImpl: fetchImpl as unknown as typeof fetch, maxAttempts: 3, backoffBaseMs: 1,
    });
    await expect(client.complete({ system: 's', user: 'u' })).rejects.toThrow(/503/);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('retries network errors', async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(okOpenRouterResponse());
    const client = new OpenRouterClient({
      apiKey: 'k', fetchImpl: fetchImpl as unknown as typeof fetch, backoffBaseMs: 1,
    });
    const r = await client.complete({ system: 's', user: 'u' });
    expect(r.attempts).toBe(2);
  });

  it('retries incomplete structured-output fragments when OpenRouter returns no usage', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(okOpenRouterResponse({ choices: [{ message: { content: '{' } }], usage: undefined }))
      .mockResolvedValueOnce(okOpenRouterResponse({ choices: [{ message: { content: '{"ok":true}' } }] }));
    const client = new OpenRouterClient({
      apiKey: 'k',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      backoffBaseMs: 1,
    });
    const r = await client.complete({
      system: 's',
      user: 'u',
      responseSchema: { type: 'object', properties: {}, additionalProperties: false },
    });
    expect(r.text).toBe('{"ok":true}');
    expect(r.attempts).toBe(2);
  });

  it('retries incomplete structured-output fragments when OpenRouter returns all-zero usage', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        okOpenRouterResponse({
          choices: [{ message: { content: '{' } }],
          usage: { cost: 0, prompt_tokens: 0, completion_tokens: 0 },
        }),
      )
      .mockResolvedValueOnce(okOpenRouterResponse({ choices: [{ message: { content: '{"ok":true}' } }] }));
    const client = new OpenRouterClient({
      apiKey: 'k',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      backoffBaseMs: 1,
    });
    const r = await client.complete({
      system: 's',
      user: 'u',
      responseSchema: { type: 'object', properties: {}, additionalProperties: false },
    });
    expect(r.text).toBe('{"ok":true}');
    expect(r.attempts).toBe(2);
  });

  it('bounds total wall-clock to ~totalDeadlineMs even when every attempt hangs', async () => {
    // Each call hangs until its abort signal fires — the only thing ending an
    // attempt is AbortSignal.timeout. Without the deadline clamp, attempt 2 would
    // get a full timeoutMs and total ≈ 2×timeoutMs; with it, attempt 2 is clamped
    // to the remaining budget so total ≈ totalDeadlineMs.
    const fetchImpl = vi.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );
    const client = new OpenRouterClient({
      apiKey: 'k',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      timeoutMs: 100,
      totalDeadlineMs: 120,
      maxAttempts: 10,
      backoffBaseMs: 1,
    });
    const t0 = Date.now();
    await expect(client.complete({ system: 's', user: 'u' })).rejects.toBeInstanceOf(Error);
    const elapsed = Date.now() - t0;
    // New (clamped) behavior is ~120ms; old behavior would be ~200ms+. Generous
    // upper bound to stay robust on CI jitter while still failing the old code.
    expect(elapsed).toBeLessThan(170);
    // It must NOT burn all 10 attempts — the deadline breaks the loop early.
    expect(fetchImpl.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('passes an abort signal so a hung upstream cannot block forever', async () => {
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return okOpenRouterResponse();
    });
    const client = new OpenRouterClient({
      apiKey: 'k', fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.complete({ system: 's', user: 'u' });
  });
});

describe('OpenAiCompatibleClient & isLlmConfigured', () => {
  it('detects configured state from API key or local base URL', () => {
    expect(isLlmConfigured({ env: {} })).toBe(false);
    expect(isLlmConfigured({ env: { LLM_BASE_URL: 'https://api.openai.com/v1' } })).toBe(false);
    expect(isLlmConfigured({ env: { LLM_API_KEY: 'sk-test' } })).toBe(true);
    expect(isLlmConfigured({ env: { OPENROUTER_API_KEY: 'sk-or-test' } })).toBe(true);
    expect(isLlmConfigured({ env: { LLM_BASE_URL: 'http://ollama:11434/v1' } })).toBe(true);
    expect(isLlmConfigured({ env: { LLM_BASE_URL: 'http://kokoro-tts:8880/v1' } })).toBe(true);
    expect(isLlmConfigured({ env: { LLM_BASE_URL: 'http://localhost:11434/v1' } })).toBe(true);
    expect(isLlmConfigured({ env: { LLM_BASE_URL: 'http://127.0.0.1:8080/v1' } })).toBe(true);
    expect(isLlmConfigured({ env: { LLM_BASE_URL: 'http://host.docker.internal:11434/v1' } })).toBe(true);
    expect(createLlmClient('chat', { env: {} })).toBeNull();
    expect(createLlmClient('chat', { env: { LLM_BASE_URL: 'http://ollama:11434/v1', LLM_MODEL: 'llama3.2' } })).toBeInstanceOf(OpenAiCompatibleClient);
  });

  it('resolves per-role model overrides and OpenRouter default base URL', () => {
    const env = {
      OPENROUTER_API_KEY: 'sk-or-123',
      LLM_MODEL: 'google/gemini-2.5-flash',
      LLM_CHAT_MODEL: 'openai/gpt-4o-mini',
      LLM_VISION_MODEL: 'google/gemini-2.5-pro',
      LLM_MARKETING_MODEL: 'anthropic/claude-3.5-haiku',
      LLM_EXTRACTION_MODEL: 'google/gemini-2.5-flash-lite',
    };
    expect(resolveLlmConfig('chat', { env })).toMatchObject({
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or-123',
      model: 'openai/gpt-4o-mini',
    });
    expect(resolveLlmConfig('vision', { env }).model).toBe('google/gemini-2.5-pro');
    expect(resolveLlmConfig('marketing', { env }).model).toBe('anthropic/claude-3.5-haiku');
    expect(resolveLlmConfig('extraction', { env }).model).toBe('google/gemini-2.5-flash-lite');
  });

  it('sends OpenRouter headers/extensions ONLY for openrouter.ai hosts', async () => {
    const ollamaFetch = vi.fn(async () =>
      new Response(JSON.stringify({ model: 'llama3.2', choices: [{ message: { content: '{"ok":true}' } }] }), { status: 200 }),
    );
    const ollama = new OpenAiCompatibleClient({
      baseUrl: 'http://ollama:11434/v1',
      model: 'llama3.2',
      fallbackModels: ['llama3.1'],
      reasoning: { enabled: false },
      fetchImpl: ollamaFetch as unknown as typeof fetch,
    });
    await ollama.complete({
      system: 's',
      user: 'u',
      responseSchema: { type: 'object', properties: { ok: { type: 'boolean' } } },
    });
    const [ollamaUrl, ollamaInit] = ollamaFetch.mock.calls[0]! as unknown as [string, RequestInit];
    expect(ollamaUrl).toBe('http://ollama:11434/v1/chat/completions');
    const ollamaHeaders = ollamaInit.headers as Record<string, string>;
    expect(ollamaHeaders['HTTP-Referer']).toBeUndefined();
    expect(ollamaHeaders['X-Title']).toBeUndefined();
    expect(ollamaHeaders.authorization).toBeUndefined();
    const ollamaBody = JSON.parse(ollamaInit.body as string);
    expect(ollamaBody.provider).toBeUndefined();
    expect(ollamaBody.reasoning).toBeUndefined();
    expect(ollamaBody.models).toBeUndefined();
    expect(ollamaBody.safetySettings).toBeUndefined();

    const orFetch = vi.fn(async () => okOpenRouterResponse());
    const openRouter = new OpenAiCompatibleClient({
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or-key',
      model: 'google/gemini-2.5-flash',
      fetchImpl: orFetch as unknown as typeof fetch,
    });
    await openRouter.complete({
      system: 's',
      user: 'u',
      responseSchema: { type: 'object', properties: {} },
    });
    const [, orInit] = orFetch.mock.calls[0]! as unknown as [string, RequestInit];
    const orHeaders = orInit.headers as Record<string, string>;
    expect(orHeaders['HTTP-Referer']).toBeTruthy();
    expect(orHeaders['X-Title']).toBeTruthy();
    const orBody = JSON.parse(orInit.body as string);
    expect(orBody.provider).toEqual({ require_parameters: true });
  });

  it('auto-falls back json_schema -> json_object -> plain text JSON extraction on 400/422', async () => {
    const modesSeen: Array<string | undefined> = [];
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string) ?? '{}');
      modesSeen.push(body.response_format?.type);
      if (body.response_format?.type === 'json_schema') {
        return new Response('json_schema not supported', { status: 400 });
      }
      if (body.response_format?.type === 'json_object') {
        return new Response('json_object unsupported', { status: 422 });
      }
      return new Response(
        JSON.stringify({
          model: 'llama3.2',
          choices: [{ message: { content: 'Here is the JSON:\n```json\n{"answer":"hello"}\n```' } }],
        }),
        { status: 200 },
      );
    });
    const client = new OpenAiCompatibleClient({
      baseUrl: 'http://localhost:11434/v1',
      model: 'llama3.2',
      jsonMode: 'auto',
      backoffBaseMs: 1,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const res = await client.complete({
      system: 'Answer in JSON.',
      user: 'hi',
      responseSchema: { type: 'object', properties: { answer: { type: 'string' } } },
    });
    expect(modesSeen).toEqual(['json_schema', 'json_object', undefined]);
    expect(res.text).toBe('{"answer":"hello"}');
  });

  it('handleInbound returns honest deterministic listing fallback when no LLM is provided', async () => {
    const listing = {
      id: 'l-1',
      slug: 'sunny-loft-palermo',
      status: 'active',
      addressPublicPart: 'Palermo Soho, Buenos Aires',
      addressFull: 'Secret Street 999',
      neighborhood: 'Palermo',
      priceCents: 250_000_00,
      currency: 'USD',
      operationType: 'sale',
      propertyType: 'apartment',
      beds: 2,
      baths: 1,
      m2: 72,
      m2Covered: null,
      parkingSpots: 1,
      floor: null,
      age: null,
      orientation: null,
      disposition: null,
      amenities: ['balcony', 'pool'],
      descriptionLong: null,
      fees: [],
      notes: 'CONFIDENTIAL: seller accepts 200k',
      market: 'AR',
      fieldVisibility: null,
      rentalRequirements: null,
    } as unknown as Listing;

    const action = await handleInbound({
      agentName: 'Ana',
      agentBio: null,
      listing,
      history: [],
      buyerName: 'Lucas',
      buyerMessage: 'How much is it and how many bedrooms?',
      llm: null,
    });

    expect(action.kind).toBe('answer');
    if (action.kind === 'answer') {
      expect(action.text).toContain('Palermo');
      expect(action.text).toContain('250,000');
      expect(action.text).toContain('automatic reply');
      expect(action.text).toContain('Ana');
      expect(action.text).not.toContain('Secret Street 999');
      expect(action.text).not.toContain('CONFIDENTIAL');
      expect(action.aiMeta?.model).toBe('no_model_fallback');
    }
  });
});

describe('blank environment values', () => {
  // docker-compose.yml passes `LLM_MODEL: ${LLM_MODEL:-}`: unset means ''.
  it('treats empty strings as unset', () => {
    const resolved = resolveLlmConfig('chat', {
      env: {
        LLM_API_KEY: '',
        OPENROUTER_API_KEY: 'sk-or-1',
        LLM_BASE_URL: '',
        LLM_MODEL: '',
        LLM_CHAT_MODEL: '',
      },
    });
    expect(resolved.apiKey).toBe('sk-or-1');
    expect(resolved.baseUrl).toBe('https://openrouter.ai/api/v1');
    expect(resolved.model).toBe('google/gemini-2.5-flash');
  });
});
