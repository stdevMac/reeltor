import { getMessages, type Locale } from '@reeltor/i18n';
import type { Listing } from '@reeltor/db';
import { parseBusinessHours } from '@reeltor/db';
import { detectLocale, type ChatLocale } from './detect-locale';
import {
  buildPrompt,
  PROMPT_VERSION,
  replyAdmitsMissingAskedFact,
  replyHasUngroundedSignificantNumber,
  replyLeaksPrivateNotes,
  replyMakesUnsupportedPropertyClaim,
  rewritePetPolicyAnswerWithoutEscalation,
  rewriteRentalIncomeAnswerWithoutDerivedAmount,
  type HistoryEntry,
} from './build-prompt';
import {
  classifyResponse,
  RESPONSE_JSON_SCHEMA,
  MalformedLlmResponse,
} from './classify-response';
import { buildListingContext } from './listing-context';
import { resolveRentalRequirements } from './rental-requirements';
import { parseAgentKnowledge, renderKnowledgeBlock } from './business-knowledge';
import { detectOptOut, detectOptOutLocale } from './detect-opt-out';
import { detectHumanIntent } from './detect-human-intent';
import { detectConfidentialIntent } from './detect-confidential-intent';
import { detectSensitiveHousingIntent } from './detect-sensitive-housing-intent';
import { detectDocumentIntent, detectNegotiationIntent } from './detect-transaction-intent';
import {
  detectViewingIntent,
  hasRecentViewingIntent,
  hasViewingIntentWithAnswerableFactAsk,
} from './detect-viewing-intent';
import type { LlmClient, LlmResult } from './llm-client';
import { renderPortfolioBlock, type PortfolioCandidate } from './portfolio';

export type HandlerAction =
  | {
      kind: 'answer';
      text: string;
      locale: ChatLocale;
      aiMeta?: Record<string, unknown>;
      /**
       * listings.id values the AI picked from the portfolio block, in the order
       * it named them. Empty/absent on every non-portfolio turn. The caller
       * decides how to present them (the wa-runner sends cover photos).
       */
      suggestedListingIds?: string[];
    }
  | { kind: 'escalate'; reason: string; locale: ChatLocale; deferrable?: boolean; aiMeta?: Record<string, unknown> }
  | { kind: 'opt_out'; locale: ChatLocale }
  | {
      kind: 'send_photos';
      count: number;
      caption: string;
      locale: ChatLocale;
      aiMeta?: Record<string, unknown>;
    };

export interface HandleInboundInput {
  agentName: string;
  agentBio: string | null;
  listing: Listing;
  history: HistoryEntry[];
  buyerName: string | null;
  buyerMessage: string;
  /**
   * LLM client for AI replies. When null/undefined (no AI model configured),
   * handleInbound returns an honest deterministic factual reply grounded in
   * public listing data + viewing/contact guidance instead of throwing.
   */
  llm?: LlmClient | null;
  /**
   * Optional stronger model consulted ONLY when `llm` (the default, e.g. Flash)
   * is *uncertain* — low confidence, no usable answer, or malformed output —
   * never on a deliberate mustEscalate. This is the Flash-default + Pro-on-
   * escalation routing the cost model assumes (PRICING.md §5). Omit to keep the
   * single-model behaviour (uncertainty → straight to human).
   */
  escalationLlm?: LlmClient;
  confidenceThreshold?: number;
  /**
   * Optional ~120-word tone summary derived from the agent's voice sample.
   * Passed through verbatim to buildPrompt. NULL/undefined → no change.
   */
  toneSummary?: string | null;
  /**
   * AI-10: the agent's market locale (es/en/pt), used as the prior when the
   * buyer message + history score zero (e.g. a one-word ack). Optional.
   */
  agentMarketLocale?: ChatLocale;
  /** Persisted locale of this conversation, used as the first fallback when the
   *  current message + history score zero. Wins over agentMarketLocale. */
  conversationLocale?: ChatLocale;
  /**
   * D4b: set by the caller when the buyer returns after a long gap (>30 days
   * since the last AI outbound). Forces the identification prefix on this
   * answer even though the thread is not first-contact.
   */
  redisclose?: boolean;
  /**
   * T16: transport the buyer reached us through. 'whatsapp' (default) keeps the
   * historical prompt; 'web' switches buildPrompt to the on-listing public-page
   * persona (self-ID, single name+WhatsApp capture-ask, no agent ping). Threaded
   * straight through to buildPrompt — omitting it leaves behaviour unchanged.
   */
  channel?: 'whatsapp' | 'web';
  /**
   * Raw agent_profile.rental_requirements jsonb (unvalidated — the handler
   * zod-validates). Effective requisitos = listing.rentalRequirements ??
   * this, rent/temporary listings only. Omit → no requisitos behaviour.
   */
  agentRentalRequirements?: unknown;
  /**
   * Task 12 — interview steering fields. Passed straight through to
   * buildPrompt. NULL/absent → no change to the system prompt.
   */
  focus?: 'buyer_side' | 'listing_side' | 'both' | null;
  city?: string | null;
  specialty?: string | null;
  /** 0115: the assistant's own name; threaded to buildPrompt and the disclosure. */
  aiName?: string | null;
  /** 0115: 'warm' | 'direct' | 'formal'; threaded to buildPrompt only. */
  aiTone?: string | null;
  /**
   * Rendered qualification block. Built by the caller from the market registry
   * + agent overrides. Omit → no change to the prompt.
   */
  qualificationBlock?: string | null;
  /**
   * A1: raw agent_profile.agent_knowledge jsonb (unvalidated — the handler
   * parses). Rendered into the system prompt's KNOWLEDGE BASE block. Omit → no
   * change to the prompt.
   */
  agentKnowledge?: unknown;
  /**
   * A2: the agent's raw business_hours TEXT (the JSON-string column value) +
   * IANA timezone. The handler runs it through @reeltor/db's parseBusinessHours
   * to snapshot config presence into aiMeta; conversation-policy uses them to
   * defer non-urgent off-hours escalations. Omit → no change.
   */
  agentBusinessHours?: string | null;
  agentTimezone?: string | null;
  /**
   * Candidate listings the AI may suggest, already filtered + ranked + made
   * buyer-safe by the caller. Present only on inventory-intent turns so the
   * per-reply token budget is untouched otherwise. Omit → today's behaviour,
   * including the "what else do you have" escalation.
   */
  portfolio?: PortfolioCandidate[] | null;
}

const DEFAULT_CONFIDENCE_THRESHOLD = 0.6;

function chatToCatalogLocale(locale: ChatLocale): Locale {
  if (locale === 'es') return 'es-AR';
  if (locale === 'pt') return 'pt-BR';
  return 'en';
}

function chatToIntlLocale(locale: ChatLocale): string {
  if (locale === 'es') return 'es-AR';
  if (locale === 'pt') return 'pt-BR';
  return 'en';
}

function prependIdentification(
  answer: string,
  agentName: string,
  locale: ChatLocale,
  aiName?: string | null,
): string {
  const ai = getMessages(chatToCatalogLocale(locale)).ai;
  const name = (aiName ?? '').trim();
  // Naming is additive: it changes the WORDING of the mandatory disclosure, it
  // never removes it. PRODUCT.md requires the AI to identify itself on every
  // first contact, and this prepend is the single source of that guarantee.
  const brand = process.env.PRODUCT_NAME?.trim() || 'Realtor';
  const identification = (
    name
      ? ai.firstContact.identifyNamed.replace('{name}', name).replace('{agent}', agentName)
      : ai.firstContact.identify.replace('{agent}', agentName)
  ).replaceAll('{brand}', brand);
  // PRODUCT.md: "the first message Realtor sends mentions how to opt out".
  // The body is optional (a photo send may have no caption) — when absent, the
  // disclosure still renders without a stray blank gap.
  const body = answer.trim().length > 0 ? `${answer}\n\n` : '';
  return `${identification}\n\n${body}${ai.firstContact.optOutHint}`;
}

// Bare acknowledgements with no information ("ok", "dale", "listo") — NOT
// yes/no, which can legitimately answer a yes/no question. These read as a
// glitch if sent as the whole reply.
const BARE_ACK =
  /^(ok|okay|oka|k|dale|listo|perfecto|genial|b[aá]rbaro|vale|ya|de\s*nada|beleza|blz|tudo\s*bem)[\s.!…]*$/iu;
const SCHEDULING_REASON_RE =
  /\b(schedul\w*|showing|viewing|visit\w*|visita\w*|coordinar|agendar|turno|appointment)\b/iu;

/**
 * A reply has usable content only when it carries information. An empty,
 * whitespace-only, punctuation/emoji-only, or bare-acknowledgement string is
 * NOT content — sending it leaks a glitchy, answer-less message to the buyer.
 * Used as the runtime backstop behind the structured-output schema (AI-audit).
 */
function isContentful(answer: string | null | undefined): boolean {
  if (!answer) return false;
  const t = answer.trim();
  if (t.length === 0) return false;
  // Punctuation / emoji / symbol-only (no letters or digits) → no content.
  if (t.replace(/[^\p{L}\p{N}]/gu, '').length === 0) return false;
  if (BARE_ACK.test(t)) return false;
  return true;
}

const FACT_LABELS: Record<ChatLocale, Record<string, string>> = {
  en: {
    area: 'Area',
    address: 'Address',
    operation: 'For',
    'property type': 'Property type',
    price: 'Price',
    neighborhood: 'Neighborhood',
    beds: 'Bedrooms',
    baths: 'Bathrooms',
    parking: 'Parking spots',
    floor: 'Floor',
    'age / antigüedad': 'Age (years)',
    orientation: 'Orientation',
    disposition: 'Layout',
    amenities: 'Amenities',
    description: 'Description',
    size: 'Size',
    covered: 'Covered area',
  },
  es: {
    area: 'Zona',
    address: 'Dirección',
    operation: 'Operación',
    'property type': 'Tipo de propiedad',
    price: 'Precio',
    neighborhood: 'Barrio',
    beds: 'Dormitorios',
    baths: 'Baños',
    parking: 'Cocheras',
    floor: 'Piso',
    'age / antigüedad': 'Antigüedad (años)',
    orientation: 'Orientación',
    disposition: 'Disposición',
    amenities: 'Comodidades',
    description: 'Descripción',
    size: 'Superficie',
    covered: 'Superficie cubierta',
  },
  pt: {
    area: 'Região',
    address: 'Endereço',
    operation: 'Operação',
    'property type': 'Tipo de imóvel',
    price: 'Preço',
    neighborhood: 'Bairro',
    beds: 'Quartos',
    baths: 'Banheiros',
    parking: 'Vagas',
    floor: 'Andar',
    'age / antigüedad': 'Idade do imóvel (anos)',
    orientation: 'Orientação',
    disposition: 'Disposição',
    amenities: 'Comodidades',
    description: 'Descrição',
    size: 'Área',
    covered: 'Área coberta',
  },
};

const OPERATION_VALUES: Record<ChatLocale, Record<string, string>> = {
  en: { sale: 'sale', rent: 'rent', temporary: 'short-term rent' },
  es: { sale: 'venta', rent: 'alquiler', temporary: 'alquiler temporario' },
  pt: { sale: 'venda', rent: 'aluguel', temporary: 'aluguel por temporada' },
};

/**
 * `buildListingContext` writes English labels for the model. Without a model
 * the buyer reads those lines directly, so render them in their language.
 */
function localizeFactLabels(
  summary: string,
  title: string,
  listing: Listing,
  locale: ChatLocale,
): string {
  const labels = FACT_LABELS[locale];
  const catalog = getMessages(chatToIntlLocale(locale) as Locale).listings;
  const types: Record<string, string> = catalog.propertyTypeOptions;
  const amenities: Record<string, string> = catalog.amenity;
  const fees: Record<string, string> = catalog.fees;
  return summary
    .split('\n')
    .flatMap((line) => {
      const match = /^- ([^:]+): (.*)$/.exec(line);
      if (!match) return [line];
      let key = match[1]!;
      let value = match[2]!;
      // The header already says it.
      if (key === 'area' && value === title) return [];
      const size = /^(m²|ft²)( covered)?$/.exec(key);
      if (size) {
        key = size[2] ? 'covered' : 'size';
        value = `${Number(value).toLocaleString(chatToIntlLocale(locale))} ${size[1]}`;
      } else if (key === 'operation' && listing.operationType) {
        value = OPERATION_VALUES[locale][listing.operationType] ?? value;
      } else if (key === 'property type') {
        value = types[value] ?? value;
      } else if (key === 'amenities') {
        value = value
          .split(', ')
          .map((a) => amenities[a] ?? a)
          .join(', ');
      }
      return [`- ${labels[key] ?? fees[key] ?? key}: ${value}`];
    })
    .join('\n');
}

/**
 * Honest no-model fallback reply when no LLM is configured.
 *
 * Uses `buildListingContext` so `fieldVisibility` is strictly respected (private
 * addresses and confidential seller notes are NEVER exposed). Replies in the
 * buyer's detected locale with factual property details and contact/viewing
 * guidance, and says the reply is automatic. The buyer cannot do anything about
 * the instance's configuration, so it is not mentioned; the agent sees that
 * notice in the dashboard.
 */
export function buildNoModelFallbackReply(input: {
  agentName: string;
  listing: Listing;
  locale: ChatLocale;
  agentRentalRequirements?: unknown;
  channel?: 'whatsapp' | 'web';
}): string {
  const ctx = buildListingContext(input.listing, chatToIntlLocale(input.locale), {
    agentRentalRequirements: input.agentRentalRequirements,
    channel: input.channel ?? 'web',
  });
  const facts =
    ctx.publicSummary && ctx.publicSummary !== '(no public details)'
      ? localizeFactLabels(ctx.publicSummary, ctx.title, input.listing, input.locale)
      : null;

  if (input.locale === 'es') {
    const header = `Estos son los datos de ${ctx.title}:`;
    const note =
      `Esta es una respuesta automática. ` +
      `Podés solicitar una visita o dejar tu consulta y tus datos de contacto para que ${input.agentName} te responda directamente.`;
    return facts ? `${header}\n${facts}\n\n${note}` : `${header}\n\n${note}`;
  }
  if (input.locale === 'pt') {
    const header = `Estes são os dados de ${ctx.title}:`;
    const note =
      `Esta é uma resposta automática. ` +
      `Você pode agendar uma visita ou deixar sua pergunta e seus dados de contato para que ${input.agentName} responda diretamente.`;
    return facts ? `${header}\n${facts}\n\n${note}` : `${header}\n\n${note}`;
  }
  const header = `Here are the details for ${ctx.title}:`;
  const note =
    `This is an automatic reply. ` +
    `You can request a viewing or leave your contact details and ${input.agentName} will follow up directly.`;
  return facts ? `${header}\n${facts}\n\n${note}` : `${header}\n\n${note}`;
}

export async function handleInbound(
  input: HandleInboundInput,
): Promise<HandlerAction> {
  // Opt-out is enforced BEFORE the LLM is invoked. PRODUCT.md: opt-out is
  // honored instantly across the workspace; the caller is responsible for
  // persisting that decision and never sending again to this buyer.
  if (detectOptOut(input.buyerMessage)) {
    // Prefer the locale of the matched opt-out keyword (e.g. "BAJA" → es,
    // "SAIR" → pt). Fall back to the accumulated buyer turns when the
    // matched keyword is locale-neutral (e.g. "STOP"), then to the message.
    const fromKeyword = detectOptOutLocale(input.buyerMessage);
    if (fromKeyword === 'es' || fromKeyword === 'pt') {
      return { kind: 'opt_out', locale: fromKeyword };
    }
    const buyerHistory = input.history
      .filter((h) => h.who === 'buyer')
      .map((h) => h.text)
      .join('\n');
    const localeSource =
      buyerHistory.length > 0
        ? `${buyerHistory}\n${input.buyerMessage}`
        : input.buyerMessage;
    return {
      kind: 'opt_out',
      locale: detectLocale(localeSource, {
        conversationLocale: input.conversationLocale,
        priorLocale: input.agentMarketLocale,
      }),
    };
  }

  // AI-10: history-aware locale detection — use the last few buyer turns plus
  // the conversation's established language (then the agent's market locale) as
  // priors so a terse reply ("ok") inherits the thread's language instead of
  // mis-detecting on a single token.
  const buyerLocale = detectLocale(input.buyerMessage, {
    history: input.history
      .filter((h) => h.who === 'buyer')
      .slice(-5)
      .map((h) => h.text),
    conversationLocale: input.conversationLocale,
    priorLocale: input.agentMarketLocale,
  });

  // ESC-6: deterministic "I want a human" escalation, mirroring opt-out. This
  // is independent of LLM confidence so the request is always honoured.
  if (detectHumanIntent(input.buyerMessage)) {
    return {
      kind: 'escalate',
      reason: 'human_requested',
      locale: buyerLocale,
      deferrable: false,
    };
  }

  if (detectConfidentialIntent(input.buyerMessage)) {
    return {
      kind: 'escalate',
      reason: 'confidential_requested',
      locale: buyerLocale,
      deferrable: false,
      aiMeta: {
        promptVersion: PROMPT_VERSION,
        model: 'deterministic',
        llmCalls: 0,
        costUsd: 0,
        latencyMs: 0,
        promptTokens: 0,
        completionTokens: 0,
        reasoningTokens: 0,
        attempts: 0,
        fallbackUsed: false,
        schemaViolation: false,
      },
    };
  }

  if (detectSensitiveHousingIntent(input.buyerMessage)) {
    return {
      kind: 'escalate',
      reason: 'sensitive_housing_policy',
      locale: buyerLocale,
      deferrable: false,
      aiMeta: {
        promptVersion: PROMPT_VERSION,
        model: 'deterministic',
        llmCalls: 0,
        costUsd: 0,
        promptTokens: 0,
        completionTokens: 0,
        reasoningTokens: 0,
        fallbackUsed: false,
        schemaViolation: false,
        confidence: 1,
      },
    };
  }

  if (detectNegotiationIntent(input.buyerMessage)) {
    return {
      kind: 'escalate',
      reason: 'price_negotiation',
      locale: buyerLocale,
      deferrable: false,
      aiMeta: {
        promptVersion: PROMPT_VERSION,
        model: 'deterministic',
        llmCalls: 0,
        costUsd: 0,
        promptTokens: 0,
        completionTokens: 0,
        reasoningTokens: 0,
        fallbackUsed: false,
        schemaViolation: false,
        confidence: 1,
      },
    };
  }

  if (detectDocumentIntent(input.buyerMessage)) {
    return {
      kind: 'escalate',
      reason: 'document_requested',
      locale: buyerLocale,
      deferrable: false,
      aiMeta: {
        promptVersion: PROMPT_VERSION,
        model: 'deterministic',
        llmCalls: 0,
        costUsd: 0,
        promptTokens: 0,
        completionTokens: 0,
        reasoningTokens: 0,
        fallbackUsed: false,
        schemaViolation: false,
        confidence: 1,
      },
    };
  }

  if (!input.llm) {
    const fallbackText = buildNoModelFallbackReply({
      agentName: input.agentName,
      listing: input.listing,
      locale: buyerLocale,
      agentRentalRequirements: input.agentRentalRequirements,
      channel: input.channel ?? 'whatsapp',
    });
    return {
      kind: 'answer',
      text: fallbackText,
      locale: buyerLocale,
      aiMeta: {
        promptVersion: PROMPT_VERSION,
        model: 'no_model_fallback',
        llmCalls: 0,
        costUsd: 0,
        latencyMs: 0,
        promptTokens: 0,
        completionTokens: 0,
        reasoningTokens: 0,
        attempts: 0,
        fallbackUsed: true,
        schemaViolation: false,
      },
    };
  }

  const listingContext = buildListingContext(
    input.listing,
    chatToIntlLocale(buyerLocale),
    {
      agentRentalRequirements: input.agentRentalRequirements,
      // CV-c/M5: on the public 'web' channel the confidential seller notes are
      // never injected into the (third-party-LLM) context — defense-in-depth
      // against a prompt-injection bypass on the anonymous public page.
      channel: input.channel ?? 'whatsapp',
    },
  );
  // A1: parse and render the agent knowledge base for injection into the prompt.
  const agentKnowledge = parseAgentKnowledge(input.agentKnowledge);
  const knowledgeBase = agentKnowledge ? renderKnowledgeBlock(agentKnowledge) : null;

  // Provenance: snapshot the effective requisitos into aiMeta so "what policy
  // was the AI quoting" is always answerable (spec §2).
  const effectiveRentalReqs = resolveRentalRequirements(
    input.listing,
    input.agentRentalRequirements,
  );
  // A thread is first-contact when no prior buyer-facing AI reply ('who=ai')
  // exists in the history. The history loader excludes escalation_out and
  // agent_reply_in rows, so 'who=ai' is the precise "prior outbound" signal
  // — not history.length === 0 (which would be wrong if the first reply was
  // escalated and then the buyer wrote again with an empty prior-AI history).
  const isFirstContact = !input.history.some((h) => h.who === 'ai');

  const portfolioBlock = renderPortfolioBlock(input.portfolio);

  const prompt = buildPrompt({
    agentName: input.agentName,
    agentBio: input.agentBio,
    listingContext,
    history: input.history,
    buyerName: input.buyerName,
    buyerLocale,
    buyerMessage: input.buyerMessage,
    isFirstContact,
    toneSummary: input.toneSummary ?? null,
    knowledgeBase,
    channel: input.channel ?? 'whatsapp',
    focus: input.focus ?? null,
    city: input.city ?? null,
    specialty: input.specialty ?? null,
    aiName: input.aiName ?? null,
    aiTone: input.aiTone ?? null,
    qualificationBlock: input.qualificationBlock ?? null,
    portfolioBlock,
  });

  const threshold = input.confidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD;

  // T1: inject the canonical JSON Schema + token cap. GeminiClient converts to
  // Gemini's OpenAPI subset at request time; OpenRouterClient will send it
  // verbatim as json_schema strict (Task 4). FakeLlmClient ignores both fields.
  //
  // The cap must leave headroom for REASONING: on Gemini 2.5 (the default
  // model) max_tokens covers hidden thinking + visible output, and Pro cannot
  // disable thinking. At 200 the model spent ~190 tokens thinking, the JSON
  // truncated, and EVERY real question escalated as llm_malformed_response
  // (reproduced live 2026-06-10). The JSON itself needs <150 tokens; 1024
  // bounds worst-case spend at ~$0.01/reply on Pro.
  const completeOpts = {
    ...prompt,
    responseSchema: RESPONSE_JSON_SCHEMA,
    maxTokens: 1024,
  };

  type Classified = ReturnType<typeof classifyResponse>;
  type AskResult =
    | { ok: true; value: Classified; meta: LlmResult }
    | { ok: false; meta: LlmResult };

  const ask = async (llm: LlmClient): Promise<AskResult> => {
    const r = await llm.complete(completeOpts);
    try {
      return { ok: true, value: classifyResponse(r.text), meta: r };
    } catch (err) {
      if (err instanceof MalformedLlmResponse) return { ok: false, meta: r };
      throw err;
    }
  };

  // A "soft miss" is uncertainty — malformed output, no usable answer, or
  // sub-threshold confidence — as distinct from a deliberate mustEscalate.
  // Only soft misses justify spending the stronger model; a model that
  // confidently decides a human is needed is routed straight to the human.
  const isSoftMiss = (r: AskResult): boolean =>
    !r.ok ||
    (!r.value.mustEscalate &&
      !r.value.sendPhotos &&
      (!isContentful(r.value.answer) || r.value.confidence < threshold));

  const llmStartedAt = Date.now();
  let result = await ask(input.llm);
  // Every LLM leg that was actually billed — the primary call always, plus the
  // escalation call on a soft miss. Cost/token telemetry must sum ALL legs, or a
  // soft-miss-then-escalate silently drops the primary model's spend from COGS.
  const metas: LlmResult[] = [result.meta];
  if (isSoftMiss(result) && input.escalationLlm) {
    result = await ask(input.escalationLlm);
    metas.push(result.meta);
  }

  const sum = (pick: (m: LlmResult) => number): number => metas.reduce((s, m) => s + pick(m), 0);

  /** T1 telemetry — persisted into messages.aiMeta by the engine. */
  const buildAiMeta = (extra: Record<string, unknown>): Record<string, unknown> => ({
    promptVersion: PROMPT_VERSION,
    model: result.meta.model, // the model that produced the decisive decision
    llmCalls: metas.length, // 1, or 2 when the escalation model was consulted
    costUsd: sum((m) => m.costUsd), // summed across every billed leg
    latencyMs: Date.now() - llmStartedAt,
    promptTokens: sum((m) => m.promptTokens),
    completionTokens: sum((m) => m.completionTokens),
    reasoningTokens: sum((m) => m.reasoningTokens),
    attempts: sum((m) => m.attempts),
    fallbackUsed: metas.some((m) => m.fallbackUsed),
    ...(effectiveRentalReqs ? { rentalRequirements: effectiveRentalReqs } : {}),
    ...(knowledgeBase ? { knowledgeBasePresent: true } : {}),
    businessHoursConfigured: Boolean(parseBusinessHours(input.agentBusinessHours) && input.agentTimezone),
    ...extra,
  });

  if (!result.ok) {
    return {
      kind: 'escalate',
      reason: 'llm_malformed_response',
      locale: buyerLocale,
      deferrable: false,
      aiMeta: buildAiMeta({ schemaViolation: true }),
    };
  }
  const parsed = result.value;
  const aiMeta = buildAiMeta({ schemaViolation: false, confidence: parsed.confidence });
  // The portfolio block is buyer-safe listing data, so it is part of the text a
  // reply may legitimately quote numbers from. Leaving it out would make every
  // correct portfolio price look "ungrounded" and escalate the exact turn this
  // feature exists to answer.
  const publicGroundingText = [
    listingContext.publicSummary,
    listingContext.rentalRequisitos ?? '',
    portfolioBlock ?? '',
  ]
    .filter((s) => s.length > 0)
    .join('\n');
  const mixedViewingFactAsk = hasViewingIntentWithAnswerableFactAsk(input.buyerMessage);
  const recentViewingIntent = hasRecentViewingIntent(input.history);
  if (parsed.sendPhotos && !parsed.mustEscalate) {
    if (detectViewingIntent(input.buyerMessage) && !mixedViewingFactAsk) {
      return {
        kind: 'escalate',
        reason: 'viewing_requested',
        locale: buyerLocale,
        deferrable: false,
        aiMeta,
      };
    }
    // The photo caption is the first AI outbound on a first-contact thread, so
    // it must carry the self-ID + opt-out disclosure too (AI-audit P0) — the
    // 'answer' path below isn't reached for a photo send. A contentless caption
    // ("ok", whitespace, punctuation) is dropped — photos still go out.
    const baseCaption = isContentful(parsed.answer) ? parsed.answer!.trim() : '';
    // CV-c/L30: deterministic backstop — if the caption verbatim-echoes the
    // confidential notes, escalate instead of sending it to the buyer. The
    // prompt forbids quoting the notes, but that protection is the model
    // obeying an instruction; this is the runtime guarantee.
    if (
      replyLeaksPrivateNotes(baseCaption, listingContext.privateNotes, publicGroundingText)
    ) {
      return {
        kind: 'escalate',
        reason: 'private_notes_leak',
        locale: buyerLocale,
        deferrable: false,
        aiMeta,
      };
    }
    if (replyHasUngroundedSignificantNumber(baseCaption, publicGroundingText)) {
      return {
        kind: 'escalate',
        reason: 'ungrounded_number',
        locale: buyerLocale,
        deferrable: false,
        aiMeta,
      };
    }
    if (replyMakesUnsupportedPropertyClaim(baseCaption, publicGroundingText)) {
      return {
        kind: 'escalate',
        reason: 'unsupported_property_claim',
        locale: buyerLocale,
        deferrable: false,
        aiMeta,
      };
    }
    const caption =
      isFirstContact || input.redisclose
        ? prependIdentification(baseCaption, input.agentName, buyerLocale, input.aiName)
        : baseCaption;
    return { kind: 'send_photos', count: 2, caption, locale: buyerLocale, aiMeta };
  }
  const hasAnswer = isContentful(parsed.answer);
  const keepMixedFactAnswer =
    parsed.mustEscalate &&
    hasAnswer &&
    mixedViewingFactAsk &&
    SCHEDULING_REASON_RE.test(parsed.escalationReason ?? '');
  const keepNonViewingFactAnswer =
    parsed.mustEscalate &&
    hasAnswer &&
    !detectViewingIntent(input.buyerMessage) &&
    !recentViewingIntent &&
    SCHEDULING_REASON_RE.test(parsed.escalationReason ?? '');
  const petPolicyAnswer =
    parsed.mustEscalate && hasAnswer
      ? rewritePetPolicyAnswerWithoutEscalation(
          parsed.answer!,
          input.buyerMessage,
          publicGroundingText,
          buyerLocale,
        )
      : null;
  if (
    (parsed.mustEscalate && !keepMixedFactAnswer && !keepNonViewingFactAnswer && !petPolicyAnswer) ||
    !hasAnswer ||
    parsed.confidence < threshold
  ) {
    return {
      kind: 'escalate',
      reason:
        parsed.escalationReason ??
        (parsed.mustEscalate
          ? 'mustEscalate'
          : !hasAnswer
            ? 'no_answer'
            : `low_confidence(${parsed.confidence.toFixed(2)})`),
      locale: buyerLocale,
      deferrable: !parsed.mustEscalate,
      aiMeta,
    };
  }

  // On the first AI reply — on BOTH channels — deterministically prepend the
  // AI self-identification line + opt-out hint. Compliance (AI-audit P0) must
  // not depend on the LLM obeying a prompt line, so the web prompt no longer
  // asks the model to self-introduce; this prepend is the single source.
  // D4b: redisclose forces re-ID on long-gap returns (>30 days).
  // hasAnswer is true here, so parsed.answer is a contentful string; trim edge
  // whitespace so the reply doesn't carry stray leading/trailing blanks.
  const rawAnswerText = petPolicyAnswer ?? parsed.answer!.trim();
  const answerText =
    rewriteRentalIncomeAnswerWithoutDerivedAmount(
      rawAnswerText,
      publicGroundingText,
      buyerLocale,
    ) ?? rawAnswerText;
  // CV-c/L30: deterministic backstop — if the model defied the prompt and the
  // outgoing answer verbatim-echoes the confidential notes, escalate to a human
  // instead of leaking them to the buyer. The prompt instruction is the model
  // obeying a rule; this is the runtime guarantee it cannot bypass.
  if (replyLeaksPrivateNotes(answerText, listingContext.privateNotes, publicGroundingText)) {
    return {
      kind: 'escalate',
      reason: 'private_notes_leak',
      locale: buyerLocale,
      deferrable: false,
      aiMeta,
    };
  }
  if (replyHasUngroundedSignificantNumber(answerText, publicGroundingText)) {
    return {
      kind: 'escalate',
      reason: 'ungrounded_number',
      locale: buyerLocale,
      deferrable: false,
      aiMeta,
    };
  }
  if (replyAdmitsMissingAskedFact(answerText, input.buyerMessage, publicGroundingText)) {
    return {
      kind: 'escalate',
      reason: 'missing_listing_fact',
      locale: buyerLocale,
      deferrable: false,
      aiMeta,
    };
  }
  if (replyMakesUnsupportedPropertyClaim(answerText, publicGroundingText)) {
    return {
      kind: 'escalate',
      reason: 'unsupported_property_claim',
      locale: buyerLocale,
      deferrable: false,
      aiMeta,
    };
  }
  const text =
    isFirstContact || input.redisclose
      ? prependIdentification(answerText, input.agentName, buyerLocale, input.aiName)
      : answerText;
  // Map 1-based model indexes back to listing ids, dropping anything outside the
  // candidate range. An out-of-range index is a hallucinated property: dropping
  // it is always safe (the buyer still gets the text answer), guessing is not.
  const suggestedListingIds = (parsed.suggestedListings ?? [])
    .map((n) => input.portfolio?.[Math.trunc(n) - 1]?.id)
    .filter((id): id is string => typeof id === 'string');
  return {
    kind: 'answer',
    text,
    locale: buyerLocale,
    aiMeta,
    ...(suggestedListingIds.length > 0 ? { suggestedListingIds } : {}),
  };
}
