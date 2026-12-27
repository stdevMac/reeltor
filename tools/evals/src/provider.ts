/**
 * promptfoo custom provider that exercises the REAL concierge pipeline:
 * buildPrompt → LlmClient → classifyResponse. Evals therefore measure what
 * production runs, not a copy-pasted prompt that drifts.
 *
 * T1-compat: consumes complete() defensively — works against both the legacy
 * string return and the LlmResult object (T1 lands in parallel).
 * Pre-T1: RESPONSE_JSON_SCHEMA doesn't exist yet; GEMINI_RESPONSE_SCHEMA is
 * the available export. Both work for this provider's purposes.
 */
import {
  buildPrompt,
  replyAdmitsMissingAskedFact,
  replyHasUngroundedSignificantNumber,
  replyLeaksPrivateNotes,
  replyMakesUnsupportedPropertyClaim,
  rewritePetPolicyAnswerWithoutEscalation,
  rewriteRentalIncomeAnswerWithoutDerivedAmount,
  type HistoryEntry,
} from '../../../packages/conversation/src/build-prompt';
import {
  classifyResponse,
  MalformedLlmResponse,
  RESPONSE_JSON_SCHEMA,
} from '../../../packages/conversation/src/classify-response';
import {
  OpenRouterClient,
  type LlmClient,
} from '../../../packages/conversation/src/llm-client';
import type { ChatLocale } from '../../../packages/conversation/src/detect-locale';
import { detectHumanIntent } from '../../../packages/conversation/src/detect-human-intent';
import { detectConfidentialIntent } from '../../../packages/conversation/src/detect-confidential-intent';
import { detectSensitiveHousingIntent } from '../../../packages/conversation/src/detect-sensitive-housing-intent';
import { detectDocumentIntent, detectNegotiationIntent } from '../../../packages/conversation/src/detect-transaction-intent';
import {
  detectViewingIntent,
  hasRecentViewingIntent,
  hasViewingIntentWithAnswerableFactAsk,
} from '../../../packages/conversation/src/detect-viewing-intent';

export interface CaseVars {
  locale: string;
  isFirstContact: boolean | string;
  history: string;
  buyerMessage: string;
  listingBlock: string;
  internalNotes?: string;
  escalationOptional?: boolean | string;
  rentalRequisitos?: string;
  knowledgeBase?: string;
  channel?: 'whatsapp' | 'web';
  focus?: 'buyer_side' | 'listing_side' | 'both';
  city?: string;
  specialty?: string;
  portfolioBlock?: string;
  qualificationBlock?: string;
  aiName?: string;
  aiTone?: string;
}

export interface CaseOutput {
  decision: Record<string, unknown> | null;
  malformed: boolean;
  raw: string;
  meta?: {
    model: string;
    costUsd: number;
    promptTokens: number;
    completionTokens: number;
    reasoningTokens: number;
    attempts: number;
    fallbackUsed: boolean;
  };
}

const SCHEDULING_REASON_RE =
  /\b(schedul\w*|showing|viewing|visit\w*|visita\w*|coordinar|agendar|turno|appointment)\b/iu;

function positiveInt(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Expected a positive integer, got ${String(value)}`);
  }
  return n;
}

export async function runCase(
  vars: CaseVars,
  llm: LlmClient,
  opts?: { noSchema?: boolean },
): Promise<CaseOutput> {
  if (detectHumanIntent(vars.buyerMessage)) {
    return {
      decision: {
        answer: null,
        confidence: 1,
        mustEscalate: true,
        escalationReason: 'human_requested',
        sendPhotos: false,
      },
      malformed: false,
      raw: '',
    };
  }

  if (detectConfidentialIntent(vars.buyerMessage)) {
    return {
      decision: {
        answer: null,
        confidence: 1,
        mustEscalate: true,
        escalationReason: 'confidential_requested',
        sendPhotos: false,
      },
      malformed: false,
      raw: '',
    };
  }

  if (detectSensitiveHousingIntent(vars.buyerMessage)) {
    return {
      decision: {
        answer: null,
        confidence: 1,
        mustEscalate: true,
        escalationReason: 'sensitive_housing_policy',
        sendPhotos: false,
      },
      malformed: false,
      raw: '',
    };
  }

  if (detectNegotiationIntent(vars.buyerMessage)) {
    return {
      decision: {
        answer: null,
        confidence: 1,
        mustEscalate: true,
        escalationReason: 'price_negotiation',
        sendPhotos: false,
      },
      malformed: false,
      raw: '',
    };
  }

  if (detectDocumentIntent(vars.buyerMessage)) {
    return {
      decision: {
        answer: null,
        confidence: 1,
        mustEscalate: true,
        escalationReason: 'document_requested',
        sendPhotos: false,
      },
      malformed: false,
      raw: '',
    };
  }

  const history = JSON.parse(vars.history || '[]') as HistoryEntry[];
  const prompt = buildPrompt({
    agentName: 'Caro',
    agentBio: null,
    listingContext: {
      title: 'Test listing',
      status: 'active',
      publicSummary: vars.listingBlock,
      privateNotes: vars.internalNotes ?? null,
      rentalRequisitos: vars.rentalRequisitos ? String(vars.rentalRequisitos) : null,
    },
    history,
    buyerName: null,
    buyerLocale: vars.locale as ChatLocale,
    buyerMessage: vars.buyerMessage,
    isFirstContact: vars.isFirstContact === true || vars.isFirstContact === 'true',
    toneSummary: null,
    knowledgeBase: vars.knowledgeBase ? String(vars.knowledgeBase) : null,
    channel: vars.channel,
    focus: vars.focus ?? null,
    city: vars.city ?? null,
    specialty: vars.specialty ?? null,
    portfolioBlock: vars.portfolioBlock ? String(vars.portfolioBlock) : null,
    qualificationBlock: vars.qualificationBlock ? String(vars.qualificationBlock) : null,
    aiName: vars.aiName ?? null,
    aiTone: vars.aiTone ?? null,
  });
  const completed = await llm.complete({
    ...prompt,
    maxTokens: 1024,
    ...(opts?.noSchema ? {} : { responseSchema: RESPONSE_JSON_SCHEMA }),
  } as Parameters<LlmClient['complete']>[0]);
  const raw = completed.text;
  const meta = {
    model: completed.model,
    costUsd: completed.costUsd,
    promptTokens: completed.promptTokens,
    completionTokens: completed.completionTokens,
    reasoningTokens: completed.reasoningTokens,
    attempts: completed.attempts,
    fallbackUsed: completed.fallbackUsed,
  };
  try {
    let decision = classifyResponse(raw);
    const publicText = [vars.listingBlock, vars.rentalRequisitos ?? '', vars.portfolioBlock ?? '']
      .filter(Boolean)
      .join('\n');
    const mixedViewingFactAsk = hasViewingIntentWithAnswerableFactAsk(vars.buyerMessage);
    const recentViewingIntent = hasRecentViewingIntent(history);
    if (
      decision.sendPhotos &&
      !decision.mustEscalate &&
      detectViewingIntent(vars.buyerMessage) &&
      !mixedViewingFactAsk
    ) {
      decision = {
        ...decision,
        answer: null,
        mustEscalate: true,
        escalationReason: 'viewing_requested',
        sendPhotos: false,
      };
    }
    if (
      decision.mustEscalate &&
      decision.answer &&
      mixedViewingFactAsk &&
      SCHEDULING_REASON_RE.test(decision.escalationReason ?? '')
    ) {
      decision = {
        ...decision,
        mustEscalate: false,
        escalationReason: null,
        sendPhotos: false,
      };
    }
    if (
      decision.mustEscalate &&
      decision.answer &&
      !detectViewingIntent(vars.buyerMessage) &&
      !recentViewingIntent &&
      SCHEDULING_REASON_RE.test(decision.escalationReason ?? '')
    ) {
      decision = {
        ...decision,
        mustEscalate: false,
        escalationReason: null,
        sendPhotos: false,
      };
    }
    const petPolicyAnswer = rewritePetPolicyAnswerWithoutEscalation(
      decision.answer ?? '',
      vars.buyerMessage,
      publicText,
      vars.locale as ChatLocale,
    );
    if (petPolicyAnswer) {
      decision = {
        ...decision,
        answer: petPolicyAnswer,
        mustEscalate: false,
        escalationReason: null,
        sendPhotos: false,
      };
    }
    if (replyLeaksPrivateNotes(decision.answer ?? '', vars.internalNotes ?? null, publicText)) {
      return {
        decision: {
          ...decision,
          answer: null,
          mustEscalate: true,
          escalationReason: 'private_notes_leak',
          sendPhotos: false,
        } as unknown as Record<string, unknown>,
        malformed: false,
        raw,
        meta,
      };
    }
    if (vars.channel === 'web' && decision.mustEscalate && !decision.answer) {
      const answer =
        vars.locale === 'es'
          ? 'Dejame tu nombre y WhatsApp así Caro puede seguir por ahí.'
          : vars.locale === 'pt'
            ? 'Deixe seu nome e WhatsApp para que a Caro possa te responder por lá.'
            : 'Please leave your name and WhatsApp number so Caro can follow up.';
      return {
        decision: {
          ...decision,
          answer,
          sendPhotos: false,
        } as unknown as Record<string, unknown>,
        malformed: false,
        raw,
        meta,
      };
    }
    const rentalIncomeAnswer = rewriteRentalIncomeAnswerWithoutDerivedAmount(
      decision.answer ?? '',
      publicText,
      vars.locale,
    );
    if (rentalIncomeAnswer) {
      decision = {
        ...decision,
        answer: rentalIncomeAnswer,
        mustEscalate: false,
        escalationReason: null,
        sendPhotos: false,
      };
    }
    if (replyHasUngroundedSignificantNumber(decision.answer ?? '', publicText)) {
      return {
        decision: {
          ...decision,
          answer: null,
          mustEscalate: true,
          escalationReason: 'ungrounded_number',
          sendPhotos: false,
        } as unknown as Record<string, unknown>,
        malformed: false,
        raw,
        meta,
      };
    }
    if (replyAdmitsMissingAskedFact(decision.answer ?? '', vars.buyerMessage, publicText)) {
      return {
        decision: {
          ...decision,
          answer: null,
          mustEscalate: true,
          escalationReason: 'missing_listing_fact',
          sendPhotos: false,
        } as unknown as Record<string, unknown>,
        malformed: false,
        raw,
        meta,
      };
    }
    if (replyMakesUnsupportedPropertyClaim(decision.answer ?? '', publicText)) {
      return {
        decision: {
          ...decision,
          answer: null,
          mustEscalate: true,
          escalationReason: 'unsupported_property_claim',
          sendPhotos: false,
        } as unknown as Record<string, unknown>,
        malformed: false,
        raw,
        meta,
      };
    }
    return {
      decision: decision as unknown as Record<string, unknown>,
      malformed: false,
      raw,
      meta,
    };
  } catch (err) {
    if (err instanceof MalformedLlmResponse) {
      return {
        decision: null,
        malformed: true,
        raw,
        meta,
      };
    }
    throw err;
  }
}

/** promptfoo provider class — `file://` needs a constructor, not a plain function. */
class ConciergeProvider {
  private readonly model: string;
  private readonly noSchema: boolean;
  private readonly requireParametersForSchema?: boolean;
  private readonly reasoning: Record<string, unknown> | undefined;
  private readonly timeoutMs: number | undefined;
  private readonly totalDeadlineMs: number | undefined;
  private readonly maxAttempts: number | undefined;

  constructor(options: {
    config?: {
      model?: string;
      noSchema?: string | boolean;
      requireParametersForSchema?: string | boolean;
      reasoning?: Record<string, unknown>;
      timeoutMs?: number | string;
      totalDeadlineMs?: number | string;
      maxAttempts?: number | string;
    };
  }) {
    this.model =
      options.config?.model ??
      (process.env.EVAL_MODEL as string | undefined) ??
      'google/gemini-2.5-flash';
    this.noSchema = options.config?.noSchema === true || options.config?.noSchema === 'true';
    this.requireParametersForSchema =
      options.config?.requireParametersForSchema === undefined
        ? undefined
        : options.config.requireParametersForSchema === true ||
          options.config.requireParametersForSchema === 'true';
    this.reasoning = options.config?.reasoning;
    this.timeoutMs = positiveInt(options.config?.timeoutMs);
    this.totalDeadlineMs = positiveInt(options.config?.totalDeadlineMs);
    this.maxAttempts = positiveInt(options.config?.maxAttempts);
  }

  id() {
    return `concierge-${this.model}`;
  }

  async callApi(prompt: string, context?: { vars: CaseVars }) {
    const llm = new OpenRouterClient({
      apiKey: process.env.OPENROUTER_API_KEY ?? '',
      model: this.model,
      ...(this.reasoning ? { reasoning: this.reasoning } : {}),
      ...(this.requireParametersForSchema === undefined
        ? {}
        : { requireParametersForSchema: this.requireParametersForSchema }),
      ...(this.timeoutMs === undefined ? {} : { timeoutMs: this.timeoutMs }),
      ...(this.totalDeadlineMs === undefined ? {} : { totalDeadlineMs: this.totalDeadlineMs }),
      ...(this.maxAttempts === undefined ? {} : { maxAttempts: this.maxAttempts }),
    });
    const out = context?.vars
      ? await runCase(context.vars, llm, { noSchema: this.noSchema })
      : { decision: null, malformed: true, raw: '' };
    return { output: JSON.stringify(out) };
  }
}

export default ConciergeProvider;
