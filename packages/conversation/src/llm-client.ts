import { toGeminiSchema } from './classify-response';

export type LlmUserContentPart =
  | { type: 'text'; text: string }
  | {
      type: 'image_url';
      image_url: { url: string; detail?: 'auto' | 'low' | 'high' };
    };

export type LlmUserContent = string | LlmUserContentPart[];

export interface LlmInput {
  system: string;
  user: LlmUserContent;
  temperature?: number;
  /** Upper bound on the completion. Callers SHOULD set this (concierge ≈ 200). */
  maxTokens?: number;
  /**
   * Standard JSON Schema (draft subset) for structured output.
   * OpenAiCompatibleClient sends `response_format: json_schema` (strict: true)
   * and in `auto` mode falls back to `json_object` → plain JSON extraction
   * when a provider rejects `json_schema`. FakeLlmClient ignores it.
   */
  responseSchema?: Record<string, unknown>;
}

/** What every client returns: the text plus call telemetry (AI-hardening T1). */
export interface LlmResult {
  text: string;
  /** Resolved model actually used (OpenRouter may route to a fallback). */
  model: string;
  costUsd: number;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  /** 1-based attempt count (retries on 408/429/5xx/network only). */
  attempts: number;
  /** true when the resolved model differs from the requested primary. */
  fallbackUsed: boolean;
}

export interface LlmClient {
  complete(input: LlmInput): Promise<LlmResult>;
}

export type LlmRole = 'chat' | 'vision' | 'marketing' | 'extraction';
export type LlmJsonMode = 'auto' | 'json_schema' | 'json_object' | 'none';

export interface LlmEnvConfig {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  jsonMode?: LlmJsonMode;
  env?: Record<string, string | undefined>;
}

export const OPENROUTER_DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';

const LOCAL_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '0.0.0.0',
  'ollama',
  'host.docker.internal',
  'vllm',
  'litellm',
  'speaches',
  'whisper',
  'kokoro',
  'kokoro-tts',
  'piper',
]);

export function isLocalBaseUrl(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  const trimmed = baseUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (LOCAL_HOSTS.has(host)) return true;
    if (host.endsWith('.local') || host.endsWith('.internal')) return true;
    return false;
  } catch {
    return false;
  }
}

export function isOpenRouterBaseUrl(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  const trimmed = baseUrl.trim();
  if (!trimmed) return false;
  try {
    const host = new URL(trimmed).hostname.toLowerCase();
    return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
  } catch {
    return false;
  }
}

function parseJsonMode(raw: string | undefined): LlmJsonMode {
  const normalized = (raw ?? '').trim().toLowerCase();
  if (
    normalized === 'auto' ||
    normalized === 'json_schema' ||
    normalized === 'json_object' ||
    normalized === 'none'
  ) {
    return normalized;
  }
  return 'auto';
}

/** First non-blank value. Docker Compose passes unset variables as ''. */
function firstNonBlank(...values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return '';
}

export interface ResolvedLlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  jsonMode: LlmJsonMode;
}

export function resolveLlmConfig(
  role?: LlmRole,
  config?: LlmEnvConfig,
): ResolvedLlmConfig {
  const sourceEnv = config?.env ?? process.env;
  const openRouterKey = (sourceEnv.OPENROUTER_API_KEY ?? '').trim();
  const explicitBaseUrl = firstNonBlank(config?.baseUrl, sourceEnv.LLM_BASE_URL);

  // Only inherit OPENROUTER_API_KEY when targeting OpenRouter (or when no
  // explicit non-OpenRouter LLM_BASE_URL is configured) so an OpenRouter key
  // can never leak to Ollama / Groq / third-party OpenAI-compatible hosts.
  const canUseOpenRouterAlias =
    !explicitBaseUrl || isOpenRouterBaseUrl(explicitBaseUrl);
  // An explicit config.apiKey (even '') is the caller's decision; only the env
  // values are treated as unset when blank.
  const apiKey = (
    config?.apiKey ??
    firstNonBlank(
      sourceEnv.LLM_API_KEY,
      canUseOpenRouterAlias ? openRouterKey : undefined,
    )
  ).trim();

  let baseUrl = explicitBaseUrl;
  if (!baseUrl) {
    if (openRouterKey.length > 0 || apiKey.startsWith('sk-or-')) {
      baseUrl = OPENROUTER_DEFAULT_BASE_URL;
    } else if (apiKey.length > 0) {
      baseUrl = 'https://api.openai.com/v1';
    }
  }

  const roleModel =
    role === 'chat'
      ? sourceEnv.LLM_CHAT_MODEL
      : role === 'vision'
        ? sourceEnv.LLM_VISION_MODEL
        : role === 'marketing'
          ? sourceEnv.LLM_MARKETING_MODEL
          : role === 'extraction'
            ? sourceEnv.LLM_EXTRACTION_MODEL
            : undefined;

  const fallbackModel = isOpenRouterBaseUrl(baseUrl)
    ? 'google/gemini-2.5-flash'
    : 'gpt-4o-mini';

  const model = firstNonBlank(
    config?.model,
    roleModel,
    sourceEnv.LLM_MODEL,
    fallbackModel,
  );

  const jsonMode = config?.jsonMode ?? parseJsonMode(sourceEnv.LLM_JSON_MODE);

  return { baseUrl, apiKey, model, jsonMode };
}

/**
 * True when an LLM can actually be called: either an API key is present
 * (`LLM_API_KEY` or `OPENROUTER_API_KEY`) OR `LLM_BASE_URL` points to a local
 * server (Ollama, vLLM, LiteLLM, localhost, host.docker.internal, etc.).
 */
export function isLlmConfigured(config?: LlmEnvConfig): boolean {
  const resolved = resolveLlmConfig(undefined, config);
  if (resolved.apiKey.length > 0) return true;
  if (resolved.baseUrl.length > 0 && isLocalBaseUrl(resolved.baseUrl)) return true;
  return false;
}

const LIVE_LLM_SETTING_KEYS = [
  'LLM_BASE_URL',
  'LLM_API_KEY',
  'LLM_MODEL',
  'LLM_VISION_MODEL',
  'LLM_IMAGE_MODEL',
  'LLM_JSON_MODE',
  'APP_URL',
  'PRODUCT_NAME',
] as const;

async function readLiveLlmEnv(
  baseEnv: Record<string, string | undefined> = process.env,
): Promise<Record<string, string | undefined>> {
  const merged: Record<string, string | undefined> = { ...baseEnv };
  try {
    const mod = await import('@reeltor/db');
    if (typeof mod.getSettings !== 'function') return merged;
    const settings = await mod.getSettings(LIVE_LLM_SETTING_KEYS);
    const effectiveBaseUrl = (settings.LLM_BASE_URL ?? baseEnv.LLM_BASE_URL ?? '').trim();
    for (const key of LIVE_LLM_SETTING_KEYS) {
      const value = settings[key];
      if (value === undefined || value.trim() === '') continue;
      // Avoid leaking process.env.OPENROUTER_API_KEY (via settings-store envAliases)
      // onto an explicit non-OpenRouter LLM_BASE_URL (e.g. Ollama / Groq / OpenAI).
      if (
        key === 'LLM_API_KEY' &&
        effectiveBaseUrl &&
        !isOpenRouterBaseUrl(effectiveBaseUrl) &&
        !baseEnv.LLM_API_KEY &&
        baseEnv.OPENROUTER_API_KEY &&
        value === baseEnv.OPENROUTER_API_KEY.trim()
      ) {
        continue;
      }
      merged[key] = value;
    }
  } catch {
    // DB-free unit tests or boot before DATABASE_URL is configured: fall back to process.env.
  }
  return merged;
}

/**
 * Resolve LLM configuration using live `instance_settings` (DB → env → defaults),
 * safely falling back to `process.env` in DB-free unit tests.
 */
export async function resolveLlmConfigAsync(
  role?: LlmRole,
  config?: LlmEnvConfig,
): Promise<ResolvedLlmConfig> {
  if (config?.env) {
    return resolveLlmConfig(role, config);
  }
  const mergedEnv = await readLiveLlmEnv(process.env);
  return resolveLlmConfig(role, { ...config, env: mergedEnv });
}

/**
 * Async variant of `isLlmConfigured` that consults live `instance_settings`.
 */
export async function isLlmConfiguredAsync(
  config?: LlmEnvConfig,
): Promise<boolean> {
  const resolved = await resolveLlmConfigAsync(undefined, config);
  if (resolved.apiKey.length > 0) return true;
  if (resolved.baseUrl.length > 0 && isLocalBaseUrl(resolved.baseUrl)) return true;
  return false;
}

/** Telemetry stub for non-network clients. */
function fakeResult(text: string): LlmResult {
  return {
    text,
    model: 'fake',
    costUsd: 0,
    promptTokens: 0,
    completionTokens: 0,
    reasoningTokens: 0,
    attempts: 1,
    fallbackUsed: false,
  };
}

export class FakeLlmClient implements LlmClient {
  private queue: string[];
  readonly calls: LlmInput[] = [];

  constructor(responses: string | string[] = []) {
    this.queue = Array.isArray(responses) ? [...responses] : [responses];
  }

  async complete(input: LlmInput): Promise<LlmResult> {
    this.calls.push(input);
    return fakeResult(this.queue.shift() ?? '');
  }
}

export interface GeminiClientOptions {
  apiKey: string;
  model?: string;
  fetchImpl?: typeof fetch;
}

/**
 * @deprecated Prefer `OpenAiCompatibleClient` with
 * `LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai`.
 */
export class GeminiClient implements LlmClient {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GeminiClientOptions) {
    this.apiKey = options.apiKey;
    this.model = options.model ?? 'gemini-2.5-pro';
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async complete(input: LlmInput): Promise<LlmResult> {
    const userText =
      typeof input.user === 'string'
        ? input.user
        : input.user
            .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
            .map((p) => p.text)
            .join('\n');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`;
    const body = {
      systemInstruction: { parts: [{ text: input.system }] },
      contents: [{ role: 'user', parts: [{ text: userText }] }],
      generationConfig: {
        temperature: input.temperature ?? 0.2,
        responseMimeType: 'application/json',
        ...(input.responseSchema
          ? { responseSchema: toGeminiSchema(input.responseSchema) }
          : {}),
      },
    };
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': this.apiKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Gemini API error ${res.status}: ${text}`);
    }
    const json = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };
    const text = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
    return {
      text,
      model: this.model,
      costUsd: 0,
      promptTokens: 0,
      completionTokens: 0,
      reasoningTokens: 0,
      attempts: 1,
      fallbackUsed: false,
    };
  }
}

/**
 * Gemini 2.5/3 default ALL harm-category blocking to OFF — set thresholds
 * explicitly when routing Gemini models through OpenRouter.
 */
export const GEMINI_SAFETY_SETTINGS = [
  { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
  { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_MEDIUM_AND_ABOVE' },
] as const;

function supportsGeminiSafetySettings(model: string): boolean {
  return model.startsWith('google/gemini-');
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function hasCompleteLeadingJsonObject(text: string): boolean {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let started = false;
  for (const ch of text.trimStart()) {
    if (!started) {
      if (ch !== '{') return false;
      started = true;
      depth = 1;
      continue;
    }
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return true;
    }
  }
  return false;
}

/**
 * Extract the first balanced JSON object from a plain-text LLM response
 * (handles markdown ```json fences and prose preambles/postscripts).
 */
export function extractJsonFromText(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;

  const start = candidate.indexOf('{');
  if (start === -1) return candidate;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return candidate.slice(start, i + 1);
      }
    }
  }
  return candidate;
}

function buildChatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  if (trimmed.endsWith('/chat/completions')) return trimmed;
  return `${trimmed}/chat/completions`;
}

export interface OpenAiCompatibleClientOptions {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  role?: LlmRole;
  jsonMode?: LlmJsonMode;
  env?: Record<string, string | undefined>;
  /** Server-side fallback models (OpenRouter-only `models` array). */
  fallbackModels?: string[];
  /** OpenRouter-only reasoning controls, e.g. `{ enabled: false }`. */
  reasoning?: Record<string, unknown>;
  /** OpenRouter-only: require providers to explicitly support every param when using json_schema. Default true. */
  requireParametersForSchema?: boolean;
  /** OpenRouter-only HTTP-Referer header. */
  referer?: string;
  /** OpenRouter-only X-Title header. */
  title?: string;
  /** Per-attempt timeout in ms. Default 8000. */
  timeoutMs?: number;
  /** Max attempts including the first. Default 3. Retries 408/429/5xx/network only. */
  maxAttempts?: number;
  /** Total wall-clock budget *between* attempts. Default 20000. */
  totalDeadlineMs?: number;
  /** Backoff base in ms (exponential, jittered). Default 400. Tests pass 1. */
  backoffBaseMs?: number;
  fetchImpl?: typeof fetch;
}

type ActiveJsonFormat = 'json_schema' | 'json_object' | 'none';

export class OpenAiCompatibleClient implements LlmClient {
  readonly baseUrl: string;
  readonly model: string;
  readonly jsonMode: LlmJsonMode;
  private readonly apiKey: string;
  private readonly isOpenRouter: boolean;
  private readonly endpointUrl: string;
  private readonly fallbackModels: string[];
  private readonly reasoning: Record<string, unknown> | undefined;
  private readonly requireParametersForSchema: boolean;
  private readonly referer: string;
  private readonly title: string;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly totalDeadlineMs: number;
  private readonly backoffBaseMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAiCompatibleClientOptions = {}) {
    const resolved = resolveLlmConfig(options.role, {
      baseUrl: options.baseUrl,
      apiKey: options.apiKey,
      model: options.model,
      jsonMode: options.jsonMode,
      env: options.env,
    });
    const sourceEnv = options.env ?? process.env;
    this.baseUrl = resolved.baseUrl || OPENROUTER_DEFAULT_BASE_URL;
    this.apiKey = resolved.apiKey;
    this.model = resolved.model;
    this.jsonMode = resolved.jsonMode;
    this.isOpenRouter = isOpenRouterBaseUrl(this.baseUrl);
    this.endpointUrl = buildChatCompletionsUrl(this.baseUrl);
    this.fallbackModels = options.fallbackModels ?? [];
    this.reasoning = options.reasoning;
    this.requireParametersForSchema = options.requireParametersForSchema ?? true;
    this.referer = firstNonBlank(options.referer, sourceEnv.APP_URL, 'https://reeltor.local');
    this.title = firstNonBlank(options.title, sourceEnv.PRODUCT_NAME, 'Realtor');
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.maxAttempts = options.maxAttempts ?? 3;
    this.totalDeadlineMs = options.totalDeadlineMs ?? 20000;
    this.backoffBaseMs = options.backoffBaseMs ?? 400;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    if (this.apiKey) {
      headers.authorization = `Bearer ${this.apiKey}`;
    }
    if (this.isOpenRouter) {
      headers['HTTP-Referer'] = this.referer;
      headers['X-Title'] = this.title;
    }
    return headers;
  }

  private buildBody(
    input: LlmInput,
    formatMode: ActiveJsonFormat,
  ): Record<string, unknown> {
    let systemContent = input.system;
    if (
      input.responseSchema &&
      (formatMode === 'json_object' || formatMode === 'none') &&
      !/\bjson\b/i.test(systemContent)
    ) {
      systemContent = `${systemContent}\n\nRespond with a valid JSON object only.`;
    }

    const body: Record<string, unknown> = {
      model: this.model,
      messages: [
        { role: 'system', content: systemContent },
        { role: 'user', content: input.user },
      ],
      temperature: input.temperature ?? 0.2,
    };

    if (input.maxTokens !== undefined) {
      body.max_tokens = input.maxTokens;
    }

    if (this.isOpenRouter) {
      if (this.fallbackModels.length > 0) {
        body.models = [this.model, ...this.fallbackModels];
      }
      if (supportsGeminiSafetySettings(this.model)) {
        body.safetySettings = GEMINI_SAFETY_SETTINGS;
      }
      if (this.reasoning) {
        body.reasoning = this.reasoning;
      }
    }

    if (input.responseSchema) {
      if (formatMode === 'json_schema') {
        body.response_format = {
          type: 'json_schema',
          json_schema: {
            name: 'decision',
            strict: true,
            schema: input.responseSchema,
          },
        };
        if (this.isOpenRouter && this.requireParametersForSchema) {
          body.provider = { require_parameters: true };
        }
      } else if (formatMode === 'json_object') {
        body.response_format = { type: 'json_object' };
      }
    }

    return body;
  }

  private nextFallbackMode(current: ActiveJsonFormat): ActiveJsonFormat | null {
    if (this.jsonMode !== 'auto') return null;
    if (current === 'json_schema') return 'json_object';
    if (current === 'json_object') return 'none';
    return null;
  }

  async complete(input: LlmInput): Promise<LlmResult> {
    const started = Date.now();
    let formatMode: ActiveJsonFormat = !input.responseSchema
      ? 'none'
      : this.jsonMode === 'auto'
        ? 'json_schema'
        : this.jsonMode;

    let lastError: Error = new Error('LLM: no attempt completed');
    let networkAttempt = 0;

    while (networkAttempt < this.maxAttempts) {
      if (networkAttempt > 0) {
        const base = this.backoffBaseMs * 2 ** (networkAttempt - 1);
        await new Promise((r) => setTimeout(r, base / 2 + Math.random() * base));
      }

      const remaining = this.totalDeadlineMs - (Date.now() - started);
      if (remaining <= 0) break;
      const attemptTimeoutMs = Math.min(this.timeoutMs, remaining);

      networkAttempt++;
      let res: Response;
      try {
        res = await this.fetchImpl(this.endpointUrl, {
          method: 'POST',
          headers: this.buildHeaders(),
          body: JSON.stringify(this.buildBody(input, formatMode)),
          signal: AbortSignal.timeout(attemptTimeoutMs),
        });
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        continue;
      }

      if (!res.ok) {
        const text = await res.text();
        // Auto-fallback from json_schema -> json_object -> none when a provider
        // rejects structured response_format with 400 or 422.
        if (
          input.responseSchema &&
          (res.status === 400 || res.status === 422)
        ) {
          const downgraded = this.nextFallbackMode(formatMode);
          if (downgraded !== null) {
            formatMode = downgraded;
            // Format downgrade is not a transient network retry; don't sleep
            // or burn the transient retry budget.
            networkAttempt--;
            continue;
          }
        }
        const error = Object.assign(
          new Error(
            `${this.isOpenRouter ? 'OpenRouter' : 'LLM'} API error ${res.status}: ${text.slice(0, 500)}`,
          ),
          { status: res.status },
        );
        if (!isRetryableStatus(res.status)) throw error;
        lastError = error;
        continue;
      }

      let json: {
        model?: string;
        choices?: Array<{ message?: { content?: string } }>;
        usage?: {
          cost?: number;
          prompt_tokens?: number;
          completion_tokens?: number;
          completion_tokens_details?: { reasoning_tokens?: number };
        };
      };
      try {
        json = (await res.json()) as typeof json;
      } catch (err) {
        // Connection dropped (or timed out) mid-body: as transient as a fetch
        // failure, so it takes the same retry path.
        lastError = err instanceof Error ? err : new Error(String(err));
        continue;
      }
      const resolvedModel = json.model ?? this.model;
      let text = json.choices?.[0]?.message?.content ?? '';

      const usageLooksMissing =
        !json.usage ||
        ((json.usage.prompt_tokens ?? 0) === 0 &&
          (json.usage.completion_tokens ?? 0) === 0 &&
          (json.usage.cost ?? 0) === 0);
      if (
        input.responseSchema &&
        usageLooksMissing &&
        text.trimStart().startsWith('{') &&
        !hasCompleteLeadingJsonObject(text) &&
        networkAttempt < this.maxAttempts
      ) {
        lastError = new Error(
          'LLM returned incomplete structured output without usage',
        );
        continue;
      }

      if (input.responseSchema && formatMode === 'none') {
        text = extractJsonFromText(text);
      }

      return {
        text,
        model: resolvedModel,
        costUsd: json.usage?.cost ?? 0,
        promptTokens: json.usage?.prompt_tokens ?? 0,
        completionTokens: json.usage?.completion_tokens ?? 0,
        reasoningTokens:
          json.usage?.completion_tokens_details?.reasoning_tokens ?? 0,
        attempts: networkAttempt,
        fallbackUsed: resolvedModel !== this.model,
      };
    }
    throw lastError;
  }
}

export interface OpenRouterClientOptions {
  apiKey: string;
  model?: string;
  /** Server-side fallback models (OpenRouter `models` array) — Task 6. */
  fallbackModels?: string[];
  /** OpenRouter reasoning controls, e.g. `{ enabled: false }` or `{ effort: 'none' }`. */
  reasoning?: Record<string, unknown>;
  /** Whether schema requests require providers to explicitly support every param. Default true. */
  requireParametersForSchema?: boolean;
  /** Override JSON mode (default `'json_schema'` for OpenRouter back-compat). */
  jsonMode?: LlmJsonMode;
  /** Per-attempt timeout in ms. Default 8000. */
  timeoutMs?: number;
  /** Max attempts including the first. Default 3. Retries 408/429/5xx/network only. */
  maxAttempts?: number;
  /** Total wall-clock budget *between* attempts. Default 20000. */
  totalDeadlineMs?: number;
  /** Backoff base in ms (exponential, jittered). Default 400. Tests pass 1. */
  backoffBaseMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Backward-compatible OpenRouter wrapper around `OpenAiCompatibleClient`.
 */
export class OpenRouterClient extends OpenAiCompatibleClient {
  constructor(options: OpenRouterClientOptions) {
    super({
      ...options,
      baseUrl: OPENROUTER_DEFAULT_BASE_URL,
      model: options.model ?? 'google/gemini-2.5-pro',
      jsonMode: options.jsonMode ?? 'json_schema',
    });
  }
}

/**
 * Convenience factory returning an `OpenAiCompatibleClient` when an LLM is
 * configured (API key or local server), or `null` for honest no-model mode.
 */
export function createLlmClient(
  role?: LlmRole,
  options: Omit<OpenAiCompatibleClientOptions, 'role'> = {},
): OpenAiCompatibleClient | null {
  if (
    !isLlmConfigured({
      baseUrl: options.baseUrl,
      apiKey: options.apiKey,
      env: options.env,
    })
  ) {
    return null;
  }
  return new OpenAiCompatibleClient({ ...options, role });
}

/**
 * Async factory returning an `OpenAiCompatibleClient` configured from live
 * `instance_settings` (DB → env → defaults), or `null` in honest no-model mode.
 */
export async function createLlmClientAsync(
  role?: LlmRole,
  options: Omit<OpenAiCompatibleClientOptions, 'role'> = {},
): Promise<OpenAiCompatibleClient | null> {
  const env = options.env ?? (await readLiveLlmEnv(process.env));
  if (
    !isLlmConfigured({
      baseUrl: options.baseUrl,
      apiKey: options.apiKey,
      env,
    })
  ) {
    return null;
  }
  return new OpenAiCompatibleClient({ ...options, role, env });
}
