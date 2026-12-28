import type { Lang } from './types';

/**
 * One-shot description of a buyer-sent image or document, so the WhatsApp AI
 * can answer a screenshot of a competing listing or a proof-of-income document
 * instead of escalating "[image message]" to the agent.
 *
 * Fail-soft in every path: returns null, never throws. The CALLER is
 * responsible for reserving budget before calling (see
 * packages/db/src/photo-classification-budget.ts). This module does no
 * accounting of its own on purpose: there is exactly one bound on OpenRouter
 * vision spend in this repo and it lives there.
 */

/**
 * Strict allowlist. Buyer-controlled bytes are base64-encoded into a paid
 * request, so anything outside this list is refused BEFORE the encode.
 */
export const DESCRIBABLE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const;

export type DescribableMimeType = (typeof DESCRIBABLE_MIME_TYPES)[number];

export function isDescribableMimeType(
  mime: string | null | undefined,
): mime is DescribableMimeType {
  return (
    !!mime && (DESCRIBABLE_MIME_TYPES as readonly string[]).includes(mime)
  );
}

/**
 * Locale-keyed instruction. Keyed by pipeline `Lang`, never by market: the same
 * three languages the rest of the product ships. An unknown language falls back
 * to `en`, so a new market gets a working (English-instructed) description
 * rather than nothing.
 */
const PROMPTS: Record<Lang, string> = {
  en: 'A property buyer sent this to a real estate agent on WhatsApp. In ONE short paragraph in English, say what it is and every fact an agent would need: for a listing screenshot the price, size, rooms and location; for an income or guarantee document the figures and the issuer; for anything else, what it shows. State only what is visible. Do not give advice and do not address the buyer.',
  es: 'Un comprador le envio esto a un agente inmobiliario por WhatsApp. En UN parrafo corto en espanol, deci que es y todos los datos que el agente necesitaria: si es la captura de un aviso, el precio, la superficie, los ambientes y la ubicacion; si es un documento de ingresos o garantia, las cifras y quien lo emite; si es otra cosa, que muestra. Deci solo lo que se ve. No des consejos ni te dirijas al comprador.',
  pt: 'Um comprador enviou isto a um corretor de imoveis pelo WhatsApp. Em UM paragrafo curto em portugues, diga o que e e todos os dados que o corretor precisaria: se for a captura de um anuncio, o preco, a area, os comodos e a localizacao; se for um documento de renda ou garantia, os valores e quem emitiu; se for outra coisa, o que mostra. Diga apenas o que esta visivel. Nao de conselhos e nao fale com o comprador.',
};

/** Hard ceiling on the description we accept back, so one reply cannot bloat the prompt. */
const MAX_DESCRIPTION_CHARS = 700;

export interface DescribeInboundMediaOptions {
  /** Bytes already fetched and size-capped by the caller. */
  bytes: Buffer;
  mimeType: string | null;
  /** Buyer's detected language; unknown values fall back to en. */
  lang: Lang | string | null | undefined;
  /** OpenAI-compatible base URL (defaults to live LLM_BASE_URL / OpenRouter / OpenAI). */
  baseUrl?: string;
  /** API key (optional for local Ollama / vLLM endpoints; falls back to live LLM_API_KEY). */
  apiKey?: string;
  /** Vision model ID (falls back to live LLM_VISION_MODEL → LLM_MODEL → default). */
  model?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const LOCAL_LLM_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '0.0.0.0',
  'ollama',
  'host.docker.internal',
  'vllm',
  'litellm',
]);

function isLocalVisionBaseUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return (
      LOCAL_LLM_HOSTS.has(host) ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    );
  } catch {
    return false;
  }
}

export function isOpenRouterUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
  } catch {
    return false;
  }
}

export function buildChatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  if (trimmed.endsWith('/chat/completions')) return trimmed;
  return `${trimmed}/chat/completions`;
}

type LiveSettingsFetcher = (
  keys: readonly string[],
) => Promise<Record<string, string | undefined>>;

/** First non-blank value. Docker Compose passes unset variables as ''. */
function firstNonBlank(...values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return '';
}

/** Shared OpenAI-compatible vision endpoint resolution (null = not configured). */
export async function resolveVisionEndpoint(
  opts: Pick<DescribeInboundMediaOptions, 'baseUrl' | 'apiKey' | 'model'>,
): Promise<{
  baseUrl: string;
  apiKey: string;
  model: string;
  /** False when `model` is only the general chat model (it may not accept images). */
  visionModelSet: boolean;
} | null> {
  let live: Record<string, string | undefined> = {};
  const fetcher = (
    globalThis as { __reeltorGetSettings__?: LiveSettingsFetcher }
  ).__reeltorGetSettings__;
  if (typeof fetcher === 'function') {
    try {
      live = await fetcher([
        'LLM_BASE_URL',
        'LLM_API_KEY',
        'LLM_VISION_MODEL',
        'LLM_MODEL',
      ]);
    } catch {
      live = {};
    }
  }

  const openRouterKey = (process.env.OPENROUTER_API_KEY ?? '').trim();
  const explicitBaseUrl = firstNonBlank(
    opts.baseUrl,
    live.LLM_BASE_URL,
    process.env.LLM_BASE_URL,
  );

  const canUseOpenRouterAlias =
    !explicitBaseUrl || isOpenRouterUrl(explicitBaseUrl);
  // An explicit apiKey (even '') is the caller's decision.
  const apiKey = (
    opts.apiKey ??
    firstNonBlank(
      live.LLM_API_KEY,
      process.env.LLM_API_KEY,
      canUseOpenRouterAlias ? openRouterKey : undefined,
    )
  ).trim();

  let baseUrl = explicitBaseUrl;
  if (!baseUrl) {
    if (
      openRouterKey.length > 0 ||
      apiKey.startsWith('sk-or-') ||
      (opts.model ?? '').includes('/')
    ) {
      baseUrl = 'https://openrouter.ai/api/v1';
    } else if (apiKey.length > 0) {
      baseUrl = 'https://api.openai.com/v1';
    }
  }

  if (!baseUrl) return null;
  if (!apiKey && !isLocalVisionBaseUrl(baseUrl)) return null;

  const fallbackModel = isOpenRouterUrl(baseUrl)
    ? 'google/gemini-2.5-flash'
    : 'gpt-4o-mini';
  const visionModel = firstNonBlank(
    opts.model,
    live.LLM_VISION_MODEL,
    process.env.LLM_VISION_MODEL,
    process.env.OPENROUTER_VISION_MODEL,
  );
  const model = firstNonBlank(
    visionModel,
    live.LLM_MODEL,
    process.env.LLM_MODEL,
    fallbackModel,
  );
  return { baseUrl, apiKey, model, visionModelSet: Boolean(visionModel) };
}

function promptFor(lang: DescribeInboundMediaOptions['lang']): string {
  if (lang === 'es' || lang === 'pt') return PROMPTS[lang];
  return PROMPTS.en;
}

export async function describeInboundMedia(
  opts: DescribeInboundMediaOptions,
): Promise<string | null> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  if (!isDescribableMimeType(opts.mimeType)) return null;
  if (opts.bytes.length === 0) return null;
  try {
    const endpoint = await resolveVisionEndpoint(opts);
    if (!endpoint) return null;

    const dataUrl = `data:${opts.mimeType};base64,${opts.bytes.toString('base64')}`;
    const mediaPart =
      opts.mimeType === 'application/pdf'
        ? {
            type: 'file',
            file: { filename: 'document.pdf', file_data: dataUrl },
          }
        : { type: 'image_url', image_url: { url: dataUrl } };

    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    if (endpoint.apiKey) {
      headers.authorization = `Bearer ${endpoint.apiKey}`;
    }

    const res = await fetchImpl(buildChatCompletionsUrl(endpoint.baseUrl), {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
      body: JSON.stringify({
        model: endpoint.model,
        temperature: 0,
        max_tokens: 300,
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: promptFor(opts.lang) }, mediaPart],
          },
        ],
      }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const text = json?.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || text.trim().length === 0) return null;
    return text.trim().slice(0, MAX_DESCRIPTION_CHARS);
  } catch {
    return null;
  }
}
