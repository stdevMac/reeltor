import {
  OpenAiCompatibleClient,
  isLlmConfiguredAsync,
  isLocalBaseUrl,
  isOpenRouterBaseUrl,
  resolveLlmConfigAsync,
  type LlmClient,
  type LlmInput,
  type LlmResult,
} from '@reeltor/conversation';

let llmFactory: () => { primary: LlmClient; fallback?: LlmClient } = resolveAssistantModels;

function createLiveAssistantClient(tier: 'primary' | 'fallback'): LlmClient {
  return {
    async complete(input: LlmInput): Promise<LlmResult> {
      const resolved = await resolveLlmConfigAsync('chat');
      const configured =
        resolved.apiKey.length > 0 ||
        (resolved.baseUrl.length > 0 && isLocalBaseUrl(resolved.baseUrl));
      if (!configured) {
        throw new Error(
          'No LLM provider configured. Set LLM_BASE_URL / LLM_API_KEY in Settings → Integrations or .env.',
        );
      }

      const openRouter = isOpenRouterBaseUrl(resolved.baseUrl);
      const primaryModel = openRouter
        ? process.env.OPENROUTER_ASSISTANT_MODEL ?? resolved.model
        : resolved.model;
      const fallbackModel = openRouter
        ? process.env.OPENROUTER_ASSISTANT_FALLBACK_MODEL ?? 'google/gemini-2.5-flash-lite'
        : primaryModel;

      const model = tier === 'fallback' ? fallbackModel : primaryModel;
      const client = new OpenAiCompatibleClient({
        baseUrl: resolved.baseUrl,
        apiKey: resolved.apiKey,
        model,
        jsonMode: resolved.jsonMode,
        fallbackModels:
          tier === 'primary' && openRouter && fallbackModel !== primaryModel
            ? [fallbackModel]
            : undefined,
      });
      return client.complete(input);
    },
  };
}

export function resolveAssistantModels(): { primary: LlmClient; fallback?: LlmClient } {
  const primaryModel = process.env.OPENROUTER_ASSISTANT_MODEL ?? 'google/gemini-2.5-flash';
  const fallbackModel =
    process.env.OPENROUTER_ASSISTANT_FALLBACK_MODEL ?? 'google/gemini-2.5-flash-lite';
  return {
    primary: createLiveAssistantClient('primary'),
    fallback:
      fallbackModel !== primaryModel ? createLiveAssistantClient('fallback') : undefined,
  };
}

/** Null without a configured model: the agent loop then uses its built-in answers. */
export async function getAssistantLlm(): Promise<{
  primary: LlmClient | null;
  fallback?: LlmClient;
}> {
  if (llmFactory === resolveAssistantModels && !(await isLlmConfiguredAsync())) {
    return { primary: null };
  }
  return llmFactory();
}

export function __setAssistantLlmFactoryForTests(
  factory: () => { primary: LlmClient; fallback?: LlmClient },
): void {
  llmFactory = factory;
}

export function __resetAssistantLlmFactoryForTests(): void {
  llmFactory = resolveAssistantModels;
}
