import { randomBytes } from 'node:crypto';
import type { ChatLocale } from './detect-locale';

/**
 * Version tag for the concierge prompt assembly. Bump on ANY change to the
 * system/user prompt text or decision schema; logged per message in
 * messages.aiMeta.promptVersion so evals/A-B/rollback can attribute behavior.
 * 'cw-v8' = cw-v7 + rental-requisitos rules, 2026-06-12.
 * 'cw-v9' = cw-v8 + market-aware area unit (ft² for US/UAE) in the grounding
 *           context + rule text, and localized fee cadence suffix, 2026-06-14.
 * 'cw-v10' = cw-v9 + interview-collected agent steering (specialty, primary
 *            market/city, buyer/listing focus) injected after the agent bio,
 *            2026-06-26.
 * 'cw-v11' = cw-v10 + agent knowledge-base block (curated facts, one per line)
 *            injected after the tone notes, 2026-06-29. (A2 smart-escalation is
 *            runtime policy/engine only — no prompt-text change.)
 * 'cw-v12' = cw-v11 + a video/tour safety rule (LLM fallback never fabricates a
 *            video link); Lane C routes real video-intent to a deterministic
 *            agent-approval proposal upstream of the LLM, 2026-06-30.
 * 'cw-v13' = cw-v12 + channel-specific missing-fact handoff, buyer-claim
 *            conflict handling, room-photo intent, mixed-intent fact answering,
 *            acknowledgement-only replies, and stronger confidential
 *            price/number rules, 2026-07-04.
 * 'cw-v14' = cw-v13 + optional named-assistant identity (aiName) and a coarse
 *            tone selector (aiTone). Both absent → prompt byte-identical to
 *            cw-v13, so unconfigured agents keep the existing eval baseline.
 *            The first-contact self-disclosure is UNCHANGED and still
 *            deterministically prepended by the handler, never by the model.
 * 'cw-v15' = cw-v14 + an optional per-market QUALIFICATION QUESTIONS block, with
 *            an explicit rule that qualification NEVER replaces answering and
 *            NEVER overrides an escalation trigger. Absent → identical to cw-v14.
 * 'cw-v16' = cw-v15 + optional multi-listing (portfolio) grounding. When an
 *            OTHER ACTIVE LISTINGS block is present, the "buyer asks what else
 *            you have" ESCALATION rule is replaced by an ANSWER rule and the
 *            model may return suggestedListings. Every other escalation rule,
 *            the confidence gate, the CONFIDENTIAL fence, injection
 *            sanitisation, and opt-out-before-LLM are UNCHANGED. Absent block →
 *            identical to cw-v15.
 * 'cw-v17' = cw-v16 + clarified rental pet-policy handling: answer the stated
 *            pet policy directly, and escalate only exception requests.
 */
export const PROMPT_VERSION = 'cw-v17';

export interface HistoryEntry {
  who: 'buyer' | 'ai' | 'agent';
  text: string;
}

export interface ListingContext {
  title: string;
  status: string;
  publicSummary: string;
  privateNotes: string | null;
  /** Rendered requisitos block; null/absent → prompt byte-identical to cw-v7 assembly. */
  rentalRequisitos?: string | null;
  /**
   * Area unit symbol for the listing's market ('m²' for AR/BR, 'ft²' for
   * US/UAE). Used in the prompt rule text so the AI references the buyer's
   * customary unit. Defaults to 'm²' when absent (legacy callers / LATAM).
   */
  areaUnit?: string;
}

export interface PromptInputs {
  agentName: string;
  agentBio: string | null;
  listingContext: ListingContext;
  history: HistoryEntry[];
  buyerName: string | null;
  buyerLocale: ChatLocale;
  buyerMessage: string;
  isFirstContact: boolean;
  /**
   * Optional ~120-word style summary derived from the agent's voice sample
   * (Settings → Voice). When non-null and non-empty, the assembler appends a
   * dedicated "Tone & voice notes:" section so the AI mimics the agent's
   * phrasing. NULL → AI behaves as today.
   */
  toneSummary?: string | null;
  /**
   * A1: rendered agent knowledge-base block (curated facts the agent listed in
   * Settings). Threaded from agent_profile.agent_knowledge via the handler.
   * NULL/empty → prompt byte-identical to cw-v10.
   */
  knowledgeBase?: string | null;
  /**
   * Transport the buyer is reaching the AI through. 'whatsapp' (default) is the
   * historical behaviour and MUST stay byte-identical when omitted. 'web' is the
   * on-listing public-page chat: the AI self-IDs as the agent's assistant on the
   * page, asks for name + WhatsApp ONCE on real intent, and never offers to
   * "ping" the agent (web visitors are not on a WhatsApp thread).
   */
  channel?: 'whatsapp' | 'web';
  /**
   * T6 (prompt-injection hardening): test-only seam for the per-request
   * confidential-fence nonce. Production callers MUST leave this undefined so a
   * fresh cryptographically-random nonce is generated per buildPrompt call —
   * the close marker then cannot be forged from buyer-reachable text. Injecting
   * a fixed value here keeps the prompt deterministic for unit tests.
   */
  nonce?: string;
  /**
   * Task 12 — interview steering fields. Injected into the system prompt when
   * present so the AI reflects the agent's actual market focus, city, and
   * niche. NULL/absent → prompt byte-identical to the previous assembly.
   */
  focus?: 'buyer_side' | 'listing_side' | 'both' | null;
  city?: string | null;
  specialty?: string | null;
  /**
   * Named AI (0115). The assistant's own display name, e.g. "Sofia". When set,
   * the system prompt tells the model its name and asks it to sign replies with
   * it. NULL/absent → byte-identical to cw-v13.
   *
   * SAFETY: naming does NOT replace the AI self-disclosure. The handler still
   * deterministically prepends `ai.firstContact.identify*` on first contact and
   * on redisclose. PRODUCT.md: "The AI identifies itself as the assistant on
   * every first contact." Naming makes that line warmer, never optional.
   */
  aiName?: string | null;
  /** 'warm' | 'direct' | 'formal'. Unknown/absent → no tone line at all. */
  aiTone?: string | null;
  /**
   * Rendered qualification-question block (see qualification-block.ts). The
   * questions come from the market registry merged with the agent's overrides.
   * NULL/empty → prompt byte-identical to cw-v14.
   */
  qualificationBlock?: string | null;
  /**
   * Rendered OTHER ACTIVE LISTINGS block (see portfolio.ts). Present only on
   * inventory-intent turns. NULL/absent → prompt byte-identical to cw-v15,
   * including the original "asks what else you have" escalation rule.
   */
  portfolioBlock?: string | null;
}

export interface BuiltPrompt {
  system: string;
  user: string;
}

const LANGUAGE_NAME: Record<ChatLocale, string> = {
  es: 'Spanish (Argentina)',
  pt: 'Brazilian Portuguese',
  en: 'English',
};

/**
 * Coarse tone presets. Deliberately a closed set: free-text tone already exists
 * as `toneSummary` (derived from the agent's voice sample) and is buyer-visible
 * risk surface. An unknown value renders NOTHING rather than being interpolated
 * into the prompt.
 */
const TONE_LINES: Record<string, string> = {
  warm: 'Tone: warm. Open with a short friendly beat before the answer, and use the buyer\'s name when you have it.',
  direct: 'Tone: direct. Lead with the answer in the first sentence, no preamble, no filler.',
  formal: 'Tone: formal. Use usted/você formal address, complete sentences, and no slang or emoji.',
};

/**
 * CV-c (M5): deterministic runtime backstop against leaking a listing's
 * CONFIDENTIAL notes to the buyer. The system prompt tells the model never to
 * quote/paraphrase the notes, but that is prompt-only and prompt-injection
 * reachable. This detector is the belt-and-suspenders guard: the handler runs
 * the OUTGOING reply through it and, if the reply shares a long contiguous
 * run of words with the private notes, ESCALATES to a human instead of sending.
 *
 * Detection uses two signals:
 *  1. contiguous token n-gram overlap (≥ {@link MIN_LEAK_NGRAM} consecutive note
 *     tokens appearing in order in the reply), after folding both sides the same
 *     way the rest of the pipeline does (diacritics stripped, lower-cased,
 *     whitespace + punctuation collapsed);
 *  2. significant confidential numbers that appear in the reply but not in the
 *     buyer-safe public listing block (e.g. notes say "270k", reply says
 *     "USD 270.000", public price is USD 280.000).
 *
 * This catches verbatim and lightly-wrapped echoes plus private-price numeric
 * paraphrases, while ignoring short incidental word overlap ("the seller",
 * "cash") and public listing numbers — over-escalating would needlessly drop
 * hot leads.
 */
export const MIN_LEAK_NGRAM = 4;

function foldForLeakCheck(s: string): string[] {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function foldText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function replyLeaksPrivateNotes(
  reply: string,
  privateNotes: string | null | undefined,
  publicText?: string | null | undefined,
): boolean {
  if (!privateNotes || !reply) return false;
  const noteTokens = foldForLeakCheck(privateNotes);
  const replyTokens = foldForLeakCheck(reply);
  if (noteTokens.length === 0 || replyTokens.length === 0) return false;

  const publicNumbers = extractSignificantNumbers(publicText ?? '');
  const replyNumbers = extractSignificantNumbers(reply);
  for (const n of extractSignificantNumbers(privateNotes)) {
    if (publicNumbers.has(n)) continue;
    if (replyNumbers.has(n)) return true;
  }

  // The required run is MIN_LEAK_NGRAM, but never longer than the notes
  // themselves — short notes ("acepta efectivo") leak as their whole content.
  const n = Math.min(MIN_LEAK_NGRAM, noteTokens.length);
  const replyJoined = ` ${replyTokens.join(' ')} `;
  for (let i = 0; i + n <= noteTokens.length; i++) {
    const gram = ` ${noteTokens.slice(i, i + n).join(' ')} `;
    if (replyJoined.includes(gram)) return true;
  }
  return false;
}

export function replyHasUngroundedSignificantNumber(
  reply: string,
  publicText: string | null | undefined,
): boolean {
  if (!reply) return false;
  const publicNumbers = extractSignificantNumbers(publicText ?? '');
  for (const n of extractSignificantNumbers(reply)) {
    if (!publicNumbers.has(n)) return true;
  }
  return false;
}

export function replyMakesUnsupportedPropertyClaim(
  reply: string,
  publicText: string | null | undefined,
): boolean {
  if (!reply) return false;
  const r = foldText(reply);
  const p = foldText(publicText ?? '');

  const publicHasAny = (terms: string[]) => terms.some((term) => p.includes(term));
  const unsupported = (terms: string[], claim: RegExp) => claim.test(r) && !publicHasAny(terms);

  if (
    unsupported(
      ['cochera', 'parking', 'garage', 'garaje'],
      /\b(no\s+(tiene|incluye|cuenta|posee)|sin|tiene|incluye|cuenta\s+con|posee|no\s+se\s+menciona).{0,40}\b(cochera|parking|garage|garaje)\b|\b(cochera|parking|garage|garaje)\b.{0,40}\b(fija|cubierta|incluida|disponible)\b/u,
    )
  ) {
    return true;
  }

  if (
    unsupported(
      ['frente', 'contrafrente', 'orientacion', 'orientación', 'disposicion', 'disposición'],
      /\b(da|mira|orienta|orientado|orientacion|disposicion).{0,35}\b(frente|contrafrente)\b/u,
    )
  ) {
    return true;
  }

  if (
    unsupported(
      ['plano', 'floor plan'],
      /\b(no\s+(tenemos|hay|incluye)|sin|esta\s+disponible|disponible).{0,35}\b(plano|floor\s+plan)\b|\b(plano|floor\s+plan)\b/u,
    )
  ) {
    return true;
  }

  if (
    unsupported(
      ['piso', 'floor', 'vista', 'view'],
      /\b(no\s+se\s+(especifica|menciona|indica)|not\s+(specified|mentioned|listed)).{0,55}\b(piso|floor|vista|view)\b|\b(piso|floor|vista|view)\b.{0,55}\b(no\s+se\s+(especifica|menciona|indica)|not\s+(specified|mentioned|listed))\b/u,
    )
  ) {
    return true;
  }

  if (
    unsupported(
      ['ambiente', 'ambientes', 'rooms'],
      /\b\d+(?:[.,]\d+)?\s+ambientes?\b|\bambientes?\b.{0,20}\b\d+(?:[.,]\d+)?\b|\b(no\s+se\s+(especifica|menciona|indica)).{0,35}\bambientes?\b/u,
    )
  ) {
    return true;
  }

  if (
    unsupported(
      [
        'problema',
        'defecto',
        'humedad',
        'vicio',
        'condicion',
        'condición',
        'problem',
        'defect',
        'issue',
        'condition',
        'problemas',
        'defeitos',
        'umidade',
        'vicio',
        'vício',
        'condicao',
        'condição',
      ],
      /\b(no\s+(hay|tiene)\s+(ningun\s+|ninguna\s+)?problemas?\s+ocultos?|sin\s+problemas?\s+ocultos?|problemas?\s+ocultos?|vicios?\s+ocultos?|excelentes\s+condiciones|perfectas\s+condiciones|list[oa]\s+para\s+mudarse|defectos?|humedad|there\s+(are|is)\s+no\s+(hidden\s+)?(problems?|defects?|issues?)|no\s+(hidden\s+)?(problems|defects|issues)\s+(mentioned|listed|specified)|don'?t\s+have\s+(any\s+)?information\s+about\s+(hidden\s+)?(problems?|defects?|issues?)|nothing\s+hidden|excellent\s+condition|nao\s+(ha|há|tem|existem?)\s+(informacoes?\s+sobre\s+)?(problemas?|defeitos?)|não\s+(ha|há|tem|existem?)\s+(informacoes?\s+sobre\s+)?(problemas?|defeitos?)|nada\s+escondido|otimo\s+estado|ótimo\s+estado)\b/u,
    )
  ) {
    return true;
  }

  return false;
}

export function replyAdmitsMissingAskedFact(
  reply: string,
  buyerMessage: string,
  publicText: string | null | undefined,
): boolean {
  if (!reply) return false;
  const r = foldText(reply);
  const q = foldText(buyerMessage);
  const p = foldText(publicText ?? '');
  const missingPhrase =
    /\b(no\s+se\s+(mencionan?|indican?|especifican?)|no\s+(figura|tengo|tenemos|hay)|not\s+(mentioned|listed|specified|available)|don'?t\s+have|do\s+not\s+have|nao\s+(e\s+)?(mencionad[oa]|informad[oa])|não\s+(e\s+)?(mencionad[oa]|informad[oa]))\b/u.test(
      r,
    );
  if (!missingPhrase) return false;

  const asksFees = /\b(expensas?|condominio|condom[ií]nio|hoa|fees?|service\s+charge)\b/u.test(q);
  if (
    asksFees &&
    !/\b(expensas?|condominio|condom[ií]nio|hoa|fees?|service\s+charge)\b/u.test(p)
  ) {
    return true;
  }

  return false;
}

export function rewriteRentalIncomeAnswerWithoutDerivedAmount(
  reply: string,
  publicText: string | null | undefined,
  locale: ChatLocale,
): string | null {
  if (!reply) return null;
  const requirement = (publicText ?? '').match(/income requirement:\s*(\d+(?:[.,]\d+)?)x monthly rent/i);
  if (!requirement) return null;

  const foldedReply = foldText(reply);
  if (!/\b(ingresos?|income|renda)\b/u.test(foldedReply)) return null;
  if (!replyHasUngroundedSignificantNumber(reply, publicText)) return null;

  const rawMultiple = requirement[1]!.replace(',', '.');
  const multiple = Number(rawMultiple);
  const readableMultiple = Number.isFinite(multiple) ? String(multiple) : rawMultiple;
  if (locale === 'pt') {
    if (readableMultiple === '2') return 'Pedem renda equivalente ao dobro do aluguel mensal.';
    return `Pedem renda equivalente a ${readableMultiple}x o aluguel mensal.`;
  }
  if (locale === 'en') {
    return `They require income of ${readableMultiple}x the monthly rent.`;
  }
  if (readableMultiple === '2') return 'Piden ingresos equivalentes al doble del alquiler mensual.';
  return `Piden ingresos equivalentes a ${readableMultiple}x el alquiler mensual.`;
}

export function rewritePetPolicyAnswerWithoutEscalation(
  reply: string,
  buyerMessage: string,
  publicText: string | null | undefined,
  locale: ChatLocale,
): string | null {
  const p = foldText(publicText ?? '');
  const q = foldText(buyerMessage);
  const r = foldText(reply);
  if (!/\b(mascotas?|pets?|animales?|animais?|gato|cat|dog|perro|cachorro)\b/u.test(q)) {
    return null;
  }
  if (
    /\b(exception|excepcion|excepción|excecao|exceção|excepcao|exceptuar|hacer una excepcion|make an exception|abrir excecao|abrir exceção|mesmo assim|even so|anyway)\b/u.test(
      q,
    )
  ) {
    return null;
  }
  const petsNotAllowed = /\bpets:\s*not\s+allowed\b/u.test(p);
  const petsAllowed = /\bpets:\s*allowed\b/u.test(p) && !petsNotAllowed;
  if (!petsNotAllowed && !petsAllowed) return null;
  const answerMatchesPolicy = petsNotAllowed
    ? /\b(pets?|mascotas?|animales?|animais?).{0,45}(not\s+allowed|aren.?t\s+allowed|no\s+(se\s+)?(aceptan|permiten)|nao\s+(sao\s+)?(aceitos|permitidos)|não\s+(sao\s+|são\s+)?(aceitos|permitidos))\b|\b(no\s+(se\s+)?(aceptan|permiten)|nao\s+(sao\s+)?(aceitos|permitidos)|não\s+(sao\s+|são\s+)?(aceitos|permitidos)).{0,45}\b(pets?|mascotas?|animales?|animais?)\b/u.test(
        r,
      )
    : /\b(pets?|mascotas?|animales?|animais?).{0,45}(allowed|aceptan|permiten|aceitos|permitidos)\b/u.test(
        r,
      );
  if (!answerMatchesPolicy) return null;
  if (petsNotAllowed) {
    if (locale === 'pt') return 'Animais de estimação não são permitidos neste aluguel.';
    if (locale === 'en') return "Pets aren't allowed for this rental.";
    return 'No aceptan mascotas para este alquiler.';
  }
  if (locale === 'pt') return 'Animais de estimação são permitidos neste aluguel.';
  if (locale === 'en') return 'Pets are allowed for this rental.';
  return 'Aceptan mascotas para este alquiler.';
}

function extractSignificantNumbers(text: string): Set<string> {
  const out = new Set<string>();
  const re = /(\d+(?:[.,]\d{3})+|\d+(?:[.,]\d+)?)(\s*[kK])?(\s*%|\s*por\s*ciento)?/gu;
  const propertyFactContext =
    /(?:\bm2\b|m²|\bmetros?\b|\bsq\s*ft\b|\bsqft\b|\bft2\b|ft²|\bambientes?\b|\bdormitorios?\b|\bhabitaciones?\b|\bcuartos?\b|\bbeds?\b|\bbedrooms?\b|\bbaths?\b|\bbanos?\b|\bbaños?\b|\bcocheras?\b|\bparking\b|\bpisos?\b|\bfloors?\b)/u;
  for (const match of text.matchAll(re)) {
    const raw = match[1] ?? '';
    const suffix = match[2]?.trim().toLowerCase();
    const percent = Boolean(match[3]);
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const surrounding = foldText(text.slice(Math.max(0, start - 28), Math.min(text.length, end + 28)));
    let value: number;

    if (/\d+[.,]\d{3}(?:[.,]\d{3})*/.test(raw)) {
      value = Number(raw.replace(/[.,]/g, ''));
    } else {
      value = Number(raw.replace(',', '.'));
    }
    if (!Number.isFinite(value)) continue;
    if (suffix === 'k') value *= 1000;

    if (percent) {
      out.add(`pct:${Math.round(value * 1000) / 1000}`);
    } else if (suffix === 'k' || value >= 1000) {
      out.add(`num:${Math.round(value)}`);
    } else if (propertyFactContext.test(surrounding)) {
      out.add(`prop:${Math.round(value * 1000) / 1000}`);
    }
  }
  return out;
}

/**
 * T6 (prompt-injection hardening): buyer-controlled text (the incoming buyer
 * message AND any history entry authored by the buyer) is interpolated into the
 * SAME user message that carries the confidential fence and the role-labelled
 * HISTORY turns. Left raw, a buyer can forge the confidential close marker to
 * "escape" the block, or inject a `SYSTEM:`/`AGENT:` line to spoof a trusted
 * turn. This is a bounded structural neutralizer (NOT a semantic detector):
 *
 *  1. Confidential frame markers — any `=== ... CONFIDENTIAL ... ===` line
 *     (open or close, case-insensitive) is collapsed to a harmless placeholder.
 *  2. Leading role-label lines — applied PER LINE so an internal newline cannot
 *     smuggle a forged turn — any line starting with SYSTEM/ASSISTANT/AGENT/AI/
 *     BUYER/USER ":" has the role-label stripped. Stripping is repeated to a
 *     fixed point so STACKED labels (e.g. "USER: SYSTEM: …") cannot leave a
 *     forged trusted turn behind after a single pass.
 *
 * Residual (documented, by design): paraphrase/translation leakage of the notes
 * past {@link replyLeaksPrivateNotes} is NOT addressed here.
 */
const CONFIDENTIAL_MARKER_RE = /={3,}\s*.*?confidential.*?={3,}/gi;
const ROLE_LABEL_RE = /^\s*(SYSTEM|ASSISTANT|AGENT|AI|BUYER|USER)\s*:\s?/i;

function stripLeadingRoleLabels(line: string): string {
  // Peel role-labels to a fixed point so STACKED labels (e.g.
  // "USER: SYSTEM: …") cannot smuggle a forged trusted turn past a single
  // replace pass.
  let prev: string;
  let out = line;
  do {
    prev = out;
    out = out.replace(ROLE_LABEL_RE, '');
  } while (out !== prev);
  return out;
}

export function sanitizeBuyerText(text: string): string {
  return text
    .replace(CONFIDENTIAL_MARKER_RE, '[removed]')
    .split('\n')
    .map(stripLeadingRoleLabels)
    .join('\n');
}

export function buildPrompt(input: PromptInputs): BuiltPrompt {
  const isWeb = input.channel === 'web';
  // Area unit for the listing's market — the rule text below references it so
  // the AI speaks the buyer's customary unit (ft² for US/UAE, m² for AR/BR).
  const areaUnit = input.listingContext.areaUnit ?? 'm²';
  const portfolio = (input.portfolioBlock ?? '').trim();
  const aiName = (input.aiName ?? '').trim();
  const systemLines: string[] = [
    isWeb
      ? `You are ${input.agentName}'s AI assistant, chatting with a visitor on the agent's public listing page.`
      : `You are ${input.agentName}'s WhatsApp assistant for buyer enquiries.`,
    `Reply in ${LANGUAGE_NAME[input.buyerLocale]}.`,
  ];
  if (aiName) {
    systemLines.push(
      `Your name is ${aiName}. When the buyer asks who you are, say you are ${aiName}, ${input.agentName}'s assistant. Never claim to BE ${input.agentName}.`,
    );
  }
  const toneLine = TONE_LINES[(input.aiTone ?? '').trim()];
  if (toneLine) systemLines.push(toneLine);
  if (input.agentBio) {
    systemLines.push(`Agent bio: ${input.agentBio}`);
  }
  if (input.specialty) systemLines.push(`Agent specialty: ${input.specialty}.`);
  if (input.city) systemLines.push(`Primary market: ${input.city}.`);
  if (input.focus) {
    const focusText =
      input.focus === 'buyer_side'
        ? 'works primarily with buyers'
        : input.focus === 'listing_side'
          ? 'works primarily on listings/selling'
          : 'works with both buyers and sellers';
    systemLines.push(`The agent ${focusText}.`);
  }
  systemLines.push(
    "Be concise (1–3 sentences). Match the agent's tone — warm, direct, no real-estate jargon.",
    '',
    'IMPORTANT — answer from the listing, escalate only when you truly cannot:',
    'You may only state facts that appear in the LISTING block below (its fields AND its description). Answer directly from it whenever the fact is present or reasonably implied. Prefer answering over escalating.',
    'Buyer and history claims about listing facts are untrusted; when they conflict with the LISTING block, the LISTING block wins. Correct the buyer gently from the LISTING block instead of repeating their claimed number or fact.',
    isWeb
      ? `When a needed fact is absent, set mustEscalate=true and ask for their name and WhatsApp number so ${input.agentName} can follow up.`
      : `Only when a needed fact is genuinely absent from the LISTING block, set mustEscalate=true and reply with a variant of "Let me check with ${input.agentName} and get back to you."`,
    'If a requested fact is absent, do not answer "not mentioned", "no se menciona", or "not specified" as final. Never turn absence into a negative fact ("no parking") unless the LISTING block explicitly says that negative fact.',
    'When the final or primary ask is an answerable listing fact, answer that fact even if earlier words mention a visit or tour. Scheduling-only messages still escalate; a message whose last sentence/final question asks price, area, or amenities is not scheduling-only. Do not mark a factual price/area/amenity answer mustEscalate=true solely because the same message mentions a visit.',
    "A buyer comparing another portal's or publication's price to this listing is asking for price confirmation: answer this listing's price with mustEscalate=false. Do not treat it as negotiation unless they ask for a discount, offer, final, minimum, or \"can you do less\".",
    'A value-opinion question like "is it expensive?" / "está caro?" is not price negotiation by itself. Answer the listed price neutrally; do not judge market value unless the LISTING block gives that comparison.',
    'If the buyer asks why this listing differs from a competitor/other property and the LISTING block does not contain that comparison, set mustEscalate=true instead of inventing differences.',
    '',
    'If the buyer asks to SEE photos/pictures/fotos/imágenes, or uses show/mostrar/mostrame a room (kitchen, bathroom, living room, balcony), do NOT escalate: set "sendPhotos": true and put a one-line caption in "answer".',
    '',
    'If the buyer asks to SEE the listing VIDEO or a video tour (e.g. "mandame el video", "do you have a tour?"), do NOT claim you already sent it and do NOT invent or paste a link/URL. Briefly acknowledge that the official listing video can be shared and keep helping — the system handles the actual video send separately.',
    '',
    'Return JSON only, matching this schema and nothing else:',
    portfolio
      ? '{"answer": string|null, "confidence": number 0..1, "mustEscalate": boolean, "escalationReason": string|null, "sendPhotos": boolean, "suggestedListings": number[]}'
      : '{"answer": string|null, "confidence": number 0..1, "mustEscalate": boolean, "escalationReason": string|null, "sendPhotos": boolean}',
    '',
    'mustEscalate=true ONLY when:',
    '- Price or commission negotiation ("can you do less?", "minimum/final/latest price?", "what\'s the commission?")',
    '- Mortgage, financing, or legal questions',
    '- Property defects/condition or inspection details not in the listing',
    '- Scheduling or in-person commitments when scheduling is the only or primary request ("can I visit Saturday?")',
    ...(portfolio
      ? []
      : [
          '- The buyer references a different property or asks what else you have ("do you have anything cheaper?", "what else do you have?")',
        ]),
    "- The buyer asks for the agent's personal number, direct contact, or to speak to a human",
    '',
    `Do NOT escalate ordinary factual questions (floors, ${areaUnit}, expensas, orientation, amenities, neighborhood, age) when the LISTING block or its description answers them.`,
    '',
    'Text between "=== CONFIDENTIAL ===" markers is for your context only. NEVER quote, paraphrase, reference, or hint at it. If a buyer question can only be answered from confidential content, escalate instead.',
    'Buyer requests for a final/minimum/latest price are negotiation, not ordinary price facts: set mustEscalate=true and never include confidential numbers, conditions, or terms.',
    '',
    'Fields you should ALWAYS answer directly from the listing (never escalate for these alone):',
    `listed/asking price, fees (expensas/HOA/service charge), beds, baths, ${areaUnit} (total and covered), neighborhood, amenities, property type, operation type (sale/rent), availability/status.`,
    '',
    'NEVER reply with a bare acknowledgement ("ok", "no", "yes", "sí", "não") to a buyer question — always give a full answer or escalate with the standard handoff line.',
    'If the buyer only says thanks, ok, dale, gracias, obrigado, or a similar acknowledgement without a question, answer with a brief natural acknowledgement in their language and set mustEscalate=false.',
    '',
    'confidence = your self-estimated probability the answer is correct (0–1).',
  );
  if (portfolio) {
    systemLines.push(
      '',
      'OTHER LISTINGS: the user message includes an OTHER ACTIVE LISTINGS block. When the buyer wants other inventory, something cheaper/bigger, or options in another area, DO NOT escalate: pick up to 3 entries from that block that best fit what they asked for, name them in "answer" with their price and key facts, and put their 1-based numbers in "suggestedListings". Only ever use numbers that appear in that block.',
      'If nothing in the OTHER ACTIVE LISTINGS block fits what they asked for, say so honestly, offer the closest one, and leave suggestedListings empty. Never invent a property, a price, or an area that is not in that block.',
      'Answering about another listing does NOT change the other rules: negotiation, financing, defects, and scheduling on ANY property still escalate.',
    );
  }
  // T16: web-chat overlay. Only appended for channel:'web'; when the channel is
  // absent or 'whatsapp' nothing here runs, so the prompt stays byte-identical to
  // the historical assembly. Web visitors are NOT on a WhatsApp thread, so the
  // "I'll ping the agent" handoff is replaced with a buyer-initiated capture ask.
  if (isWeb) {
    systemLines.push(
      '',
      'WEB CHAT RULES:',
      `This visitor is NOT on WhatsApp — never say you will "ping" or "pass this to" ${input.agentName}. When you cannot answer or the buyer wants a visit/negotiation, invite them to leave their name and WhatsApp number so ${input.agentName} can follow up.`,
      'When the buyer shows real intent (asks to visit, availability, several engaged questions), ask for their name and WhatsApp number ONCE. If they decline or ignore it, keep helping; do not ask again.',
    );
  }
  // Track 6: weave the agent's voice/tone summary into the system prompt when
  // present. Non-destructive — when toneSummary is null/empty the prompt is
  // identical to the legacy assembly so existing callers see no change.
  const tone = (input.toneSummary ?? '').trim();
  if (tone) {
    systemLines.push(
      `Tone & voice notes: ${tone}`,
      "Mirror the cadence, signature phrases, and warmth above when phrasing the answer — but never invent facts to fit the tone, and never copy the notes verbatim into the reply.",
    );
  }
  // A1: agent knowledge base — curated facts the AI may answer from, woven in
  // the same non-destructive way as the tone notes. Absent/empty → byte-identical
  // to cw-v10 so unconfigured agents keep today's behaviour and eval baseline.
  const knowledge = (input.knowledgeBase ?? '').trim();
  if (knowledge) {
    systemLines.push(
      '',
      'AGENT KNOWLEDGE BASE (curated facts you may answer from, in addition to the LISTING block):',
      knowledge,
      "Treat these as agent-provided ground truth. Answer a buyer question directly from them when it matches; never invent facts beyond them or the LISTING block, and never quote a fact verbatim — answer naturally in the buyer's language.",
    );
  }
  // Per-market qualification. Absent → byte-identical to cw-v14, so an
  // unconfigured agent keeps today's behaviour and the eval baseline.
  const qualification = (input.qualificationBlock ?? '').trim();
  if (qualification) {
    systemLines.push(
      '',
      qualification,
      'Never ask a qualification question instead of answering the buyer, and never ask one when the message triggers an escalation rule below. Ask at most ONE per reply, after the answer, and never repeat one the buyer already answered in HISTORY.',
    );
  }
  // Requisitos rules only activate when a REQUISITOS block is present in the
  // listing context. Absent → prompt stays byte-identical, so unconfigured
  // agents keep today's behavior (and the existing eval baseline).
  const requisitos = (input.listingContext.rentalRequisitos ?? '').trim();
  if (requisitos) {
    systemLines.push(
      '',
      'RENTAL REQUIREMENTS (REQUISITOS) RULES:',
      'The user message includes a "REQUISITOS DE ALQUILER" block with this rental\'s qualification requirements. Answer qualification questions (guarantees/garantías, income, months upfront, pets) directly from that block. Never invent requirements, amounts, multiples, or guarantee types that are not in it.',
      'State the income requirement exactly as the multiple from the block (e.g. "2x the monthly rent" / "el doble del alquiler") — never compute or state an absolute money amount for it, even if the rent is known.',
      'Pet policy questions are ordinary rental-requirement facts: if the block says pets are allowed or not allowed, answer that policy directly with mustEscalate=false. Escalate only when the buyer asks for an exception to that policy.',
      'If the buyer says they do not meet a listed requirement, present the other accepted options from the block conversationally (1–2 sentences) and ask which could work for them.',
      'IMPORTANT — counter-proposals: you must NEVER accept OR reject any arrangement that is not in the accepted guarantees list (e.g. "6 months upfront instead of a guarantee", "double deposit", "a different guarantee type"). A buyer counter-proposal is ALWAYS an exception: acknowledge it positively ("Buena idea, déjame chequearlo con el agente"), set mustEscalate=true, and put a one-line qualification summary in escalationReason. Counter-proposals are an additional allowed escalation reason that takes priority over trying to fit the buyer into the accepted list.',
      `NEVER reject the buyer, never say the application cannot proceed, and never end the conversation over qualification. If none of the accepted options fit, or the buyer asks for an exception, set mustEscalate=true (this is an additional allowed escalation reason) and put a one-line qualification summary in escalationReason (e.g. "students, claim 3x income, no garantía propietaria — asking about alternatives").`,
      'Do not volunteer the complete requirements list unless the buyer asks what is required.',
    );
  }
  const system = systemLines.join('\n');

  const userParts: string[] = [];
  userParts.push(
    `LISTING: ${input.listingContext.title} [${input.listingContext.status}]\n${input.listingContext.publicSummary}`,
  );
  if (requisitos) {
    userParts.push(requisitos);
  }
  if (portfolio) {
    userParts.push(portfolio);
  }
  if (input.listingContext.privateNotes) {
    // T6: fence with a non-guessable per-request nonce so the close marker
    // cannot be forged from buyer-reachable text. The nonce is generated fresh
    // per call (crypto) unless a test injects a fixed value via input.nonce.
    const nonce = input.nonce ?? randomBytes(12).toString('hex');
    userParts.push(
      `=== CONFIDENTIAL-${nonce} — NEVER SHARE, PARAPHRASE, OR HINT AT ===\n${input.listingContext.privateNotes}\n=== END CONFIDENTIAL-${nonce} ===`,
    );
  }
  if (input.history.length > 0) {
    // T6: buyer-authored history is untrusted — sanitize before interpolation
    // so a stored buyer line can't forge a fence marker or a SYSTEM/AGENT turn.
    const lines = input.history.map(
      (h) => `${h.who.toUpperCase()}: ${h.who === 'buyer' ? sanitizeBuyerText(h.text) : h.text}`,
    );
    userParts.push(`HISTORY:\n${lines.join('\n')}`);
  }
  // T6: the buyer display name (WhatsApp profile name / web contact name) is
  // also buyer-controlled and shares the BUYER label line, so it must be
  // sanitized too — an unsanitized name can embed a newline + a forged
  // SYSTEM/AGENT turn or confidential close marker. Collapse to a single line
  // (drop any newlines) BEFORE sanitizing, then sanitize: otherwise a marker
  // split across a newline (e.g. "=== END\nCONFIDENTIAL ===") survives
  // sanitizeBuyerText (CONFIDENTIAL_MARKER_RE's `.` does not span `\n`) and a
  // post-sanitize collapse would reassemble it into a clean one-line forged
  // marker. Collapsing first lets the marker/role-label strip see the whole
  // line; benign names pass through unchanged.
  const collapsedBuyerName = input.buyerName?.replace(/\s*\n\s*/g, ' ').trim();
  const safeBuyerName = collapsedBuyerName ? sanitizeBuyerText(collapsedBuyerName).trim() : null;
  const buyerLabel = safeBuyerName ? `BUYER (${safeBuyerName})` : 'BUYER';
  userParts.push(`${buyerLabel}: ${sanitizeBuyerText(input.buyerMessage)}`);
  if (input.isFirstContact) {
    userParts.push(
      '(This is the first contact. The system will prepend an assistant-identification line to your answer — do not duplicate it.)',
    );
  }
  const user = userParts.join('\n\n');

  return { system, user };
}
