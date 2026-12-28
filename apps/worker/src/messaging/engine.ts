import { randomUUID } from "node:crypto";
import type { Locale } from "@reeltor/i18n";
import {
  escalationEmail,
  formatEscalationSummary,
  formatFirstContactPrefix,
  formatFollowUp,
  formatHoldingMessage,
  formatNoInventoryHoldingMessage,
  type AlertEmail,
} from "./formatter";
import { parseAgentReply } from "./parser";
import { getMessages } from "@reeltor/i18n";
import {
  classifyEvent,
  type ClassifiedEvent,
  type RouterContext,
} from "./router";
import { transition, type ConversationMode } from "./state-machine";
import type { EscalationPrefs } from "./lead-prefs-drizzle";
import type { ConversationStorage, QuotedAlert, ThreadRef } from "./storage";
import type { AgentAlert } from "./agent-alerts";
import {
  decodePendingDraft,
  encodePendingDraft,
  type PendingDraft,
} from "./pending-draft";
import type {
  MessageRecorder,
  RecordedOutboundDirection,
} from "./message-recorder";
import { isOpenQuestion, type OpenThread } from "./unanswered";
import { isMediaPlaceholder } from "./buyer-turn-text";
import type { EscalationPolicy, PolicyDecision, SentMeta } from "./policy";
import {
  CAROUSEL_MAX_CARDS,
  CAROUSEL_MIN_CARDS,
  type CarouselCard,
} from "@reeltor/messaging";
import type {
  IncomingMessage,
  InboundMedia,
  WhatsappTransport,
} from "./transport/index";
import { jidToE164 } from "./transport/index";
import {
  generateReplyToken,
  findCodes,
  isApprovalReply,
  isBareApproval,
  isCourtesy,
  normalizeCommandCode,
  withoutCodes,
} from "./reply-token";
import {
  applyJitter,
  HUMAN_CADENCE_JITTER,
  type JitterConfig,
} from "./engine-jitter";
import { createKeyedMutex } from "./serialize";
import { createBuyerDebouncer, type BuyerDebouncer } from "./debounce-coalesce";
import { MEDIA_SEND_STRINGS } from "./media-send-strings";
import { isOutsideWindowError } from "./outside-window";
import { sendThrough, UnsupportedSendError } from "./send-through";
import { classifySendFailure, isWebPeerJid } from "@reeltor/messaging";
import { flattenTemplateBodyParam } from "./escalation-template";

/** Agent-facing note when AI escalates because there is no Active inventory. */
const SUGGESTED_REPLY: Record<Locale, string> = {
  en: "Suggested reply:",
  "es-AR": "Respuesta sugerida:",
  "pt-BR": "Resposta sugerida:",
};
const NO_ACTIVE_LISTING_NOTE: Record<Locale, string> = {
  en: "⚠ No Active listing — set a listing status to Active so I can answer buyers.",
  "es-AR":
    "⚠ No hay listado Activo — pasá uno a Activo para que pueda responder compradores.",
  "pt-BR":
    "⚠ Nenhum anúncio Ativo — defina um como Ativo para eu responder compradores.",
};

/**
 * Meta starts billing service messages per message on 2026-10-01, so a turn
 * that emits five bubbles costs five times a turn that emits one · and it reads
 * as botty. Every buyer-facing TEXT branch in respond already sends exactly
 * one bubble and returns; the only multi-bubble path is the send_photos batch,
 * which this bounds. A caption is not a bubble: it rides on the image message.
 */
const DEFAULT_MAX_BUYER_MEDIA_PER_TURN = 3;

export interface UsageWarningCheck {
  /**
   * Called after each buyer message is handled. The implementation should
   * check the message credit balance, and if <= 20% remaining (and not
   * already warned this period), fire the warning email.
   */
  checkAndWarn: (buyerJid: string) => Promise<void>;
}

export { HUMAN_CADENCE_JITTER, type JitterConfig };

/**
 * Map a conversation/buyer ChatLocale ('es'|'en'|'pt') to an i18n catalog
 * Locale ('es-AR'|'pt-BR'|'en'). Mirrors the helper in conversation-policy.ts /
 * the conversation package; defined locally so the engine core takes on no new
 * dependency. Used to render buyer-facing copy (e.g. the ESC-3 holding message)
 * in the BUYER's language rather than the agent's market locale (bug #4).
 */
function chatToCatalogLocale(locale: "es" | "en" | "pt"): Locale {
  if (locale === "es") return "es-AR";
  if (locale === "pt") return "pt-BR";
  return "en";
}

/**
 * A2: per-locale hint appended to the draft message sent to the agent on a
 * suggest-mode turn. Tells the agent how to approve or override.
 */
const APPROVAL_HINT: Record<Locale, string> = {
  "es-AR": "Respondé OK para enviar, o escribí tu propia respuesta.",
  "pt-BR": "Responda OK para enviar, ou escreva sua própria resposta.",
  en: "Reply OK to send, or type your own reply.",
};

/** Told to the agent when a message meant for a buyer did not go out. */
export const AGENT_NOTICES: Record<
  Locale,
  {
    notDelivered: string;
    /** It may have arrived: sending it again could reach the buyer twice. */
    notConfirmed: string;
    outsideWindow: string;
    optedOut: string;
    fileNotSent: string;
    sentTo: (buyer: string) => string;
    whichBuyer: string;
    failed: string;
    /** How to call a visitor of the website, who has no number. */
    webVisitor: string;
    /** WhatsApp cannot reach them. */
    webOnly: (buyer: string) => string;
    buyerFailed: (buyer: string) => string;
    /** The buyer moved on to another listing while the draft waited. */
    draftDropped: (buyer: string) => string;
    /** Found out when the agent approved it: now they have to answer. */
    draftOutdated: (buyer: string, code: string) => string;
  }
> = {
  en: {
    notDelivered:
      "Your message did not reach the buyer. Send it again, or contact them directly.",
    notConfirmed:
      "I could not confirm that your message reached the buyer. Ask them before you send it again.",
    outsideWindow:
      "Your message was not delivered: WhatsApp only allows free replies within 24 hours of the buyer's last message.",
    optedOut:
      "That buyer asked not to receive more messages, so I did not send yours.",
    fileNotSent:
      "The file was not sent: I can only pass on text from this chat. Send it from the inbox.",
    sentTo: (buyer) => `Done, for ${buyer}.`,
    whichBuyer:
      "I did nothing with that, because I am not sure which buyer it is for. Send it again starting with the code:",
    failed:
      "Something went wrong with your last message and I cannot confirm what happened. Check the chat in the inbox.",
    webVisitor: "website visitor",
    webOnly: (buyer) =>
      `I did not send that: ${buyer} is chatting on your website. Answer them from the inbox.`,
    buyerFailed: (buyer) =>
      `Something went wrong with a message from ${buyer} and they may not have been answered. Check the chat.`,
    draftDropped: (buyer) =>
      `${buyer} is asking about another property now, so I discarded the draft I sent you. They did not get it.`,
    draftOutdated: (buyer, code) =>
      `The chat with ${buyer} is no longer about the property of that draft, so I did not send it. They are waiting for you: start your reply with ${code}.`,
  },
  "es-AR": {
    notDelivered:
      "Tu mensaje no le llegó al comprador. Mandalo de nuevo o contactalo directamente.",
    notConfirmed:
      "No pude confirmar que tu mensaje le haya llegado al comprador. Preguntale antes de mandarlo de nuevo.",
    outsideWindow:
      "Tu mensaje no se entregó: WhatsApp solo permite responder libremente dentro de las 24 horas del último mensaje del comprador.",
    optedOut:
      "Ese comprador pidió no recibir más mensajes, así que no envié el tuyo.",
    fileNotSent:
      "El archivo no se envió: desde este chat solo puedo pasar texto. Mandalo desde la bandeja de entrada.",
    sentTo: (buyer) => `Listo, para ${buyer}.`,
    whichBuyer:
      "No hice nada con eso porque no sé para qué comprador es. Mandalo de nuevo empezando con el código:",
    failed:
      "Algo falló con tu último mensaje y no puedo confirmar qué pasó. Revisá el chat en la bandeja de entrada.",
    webVisitor: "visitante de la web",
    webOnly: (buyer) =>
      `No envié eso: ${buyer} está chateando en tu sitio web. Respondé desde la bandeja de entrada.`,
    buyerFailed: (buyer) =>
      `Algo falló con un mensaje de ${buyer} y puede haber quedado sin respuesta. Revisá el chat.`,
    draftDropped: (buyer) =>
      `${buyer} ahora pregunta por otra propiedad, así que descarté el borrador que te mandé. No le llegó.`,
    draftOutdated: (buyer, code) =>
      `El chat con ${buyer} ya no es sobre la propiedad de ese borrador, así que no lo envié. Te está esperando: empezá tu respuesta con ${code}.`,
  },
  "pt-BR": {
    notDelivered:
      "Sua mensagem não chegou ao comprador. Envie de novo ou fale com ele diretamente.",
    notConfirmed:
      "Não consegui confirmar que sua mensagem chegou ao comprador. Pergunte antes de enviar de novo.",
    outsideWindow:
      "Sua mensagem não foi entregue: o WhatsApp só permite respostas livres até 24 horas após a última mensagem do comprador.",
    optedOut:
      "Esse comprador pediu para não receber mais mensagens, então não enviei a sua.",
    fileNotSent:
      "O arquivo não foi enviado: deste chat só consigo repassar texto. Envie pela caixa de entrada.",
    sentTo: (buyer) => `Pronto, para ${buyer}.`,
    whichBuyer:
      "Não fiz nada com isso porque não sei para qual comprador é. Envie de novo começando com o código:",
    failed:
      "Algo deu errado com sua última mensagem e não consigo confirmar o que aconteceu. Confira o chat na caixa de entrada.",
    webVisitor: "visitante do site",
    webOnly: (buyer) =>
      `Não enviei isso: ${buyer} está conversando pelo seu site. Responda pela caixa de entrada.`,
    buyerFailed: (buyer) =>
      `Algo deu errado com uma mensagem de ${buyer} e talvez ninguém tenha respondido. Confira o chat.`,
    draftDropped: (buyer) =>
      `${buyer} agora pergunta por outro imóvel, então descartei o rascunho que te enviei. Não chegou ao comprador.`,
    draftOutdated: (buyer, code) =>
      `A conversa com ${buyer} não é mais sobre o imóvel desse rascunho, então não o enviei. O comprador está esperando: comece sua resposta com ${code}.`,
  },
};

/** Commands that change who answers a buyer. */
type ThreadCommand = "takeover" | "handback" | "pause" | "resume";

const THREAD_COMMANDS: Record<
  ThreadCommand,
  {
    slash: string;
    event: Parameters<typeof transition>[1];
    /** Threads the command can mean when the agent names none. */
    appliesTo: ConversationMode[];
  }
> = {
  takeover: {
    slash: "/take",
    event: "AGENT_TOOK_OVER",
    appliesTo: ["reply_pending_approval", "escalated", "paused"],
  },
  pause: {
    slash: "/pause",
    event: "AGENT_PAUSED",
    appliesTo: ["reply_pending_approval", "escalated", "taken_over"],
  },
  handback: {
    slash: "/handback",
    event: "AGENT_HANDED_BACK",
    appliesTo: ["taken_over", "paused"],
  },
  resume: {
    slash: "/resume",
    event: "AGENT_RESUMED",
    appliesTo: ["taken_over", "paused"],
  },
};

const THREAD_COMMAND_REPLIES: Record<
  Locale,
  {
    aiOff: (buyer: string) => string;
    aiOn: (buyer: string) => string;
    awaitingYou: (buyer: string) => string;
    noneWaiting: string;
    noneOff: string;
    pickOne: string;
  }
> = {
  en: {
    aiOff: (buyer) => `The AI is off for ${buyer}. Send /handback to turn it on again.`,
    aiOn: (buyer) => `The AI is answering ${buyer}.`,
    awaitingYou: (buyer) =>
      `Nothing changed: ${buyer} is waiting for your reply. Answer them and the AI continues.`,
    noneWaiting:
      "I found no chat waiting for you. Quote one of my alerts with the command, or use the inbox.",
    noneOff: "I found no chat that you took over or paused.",
    pickOne: "Which chat? Send one of these:",
  },
  "es-AR": {
    aiOff: (buyer) =>
      `La IA está apagada para ${buyer}. Mandá /handback para volver a prenderla.`,
    aiOn: (buyer) => `La IA está respondiendo a ${buyer}.`,
    awaitingYou: (buyer) =>
      `No cambió nada: ${buyer} espera tu respuesta. Contestale y la IA sigue.`,
    noneWaiting:
      "No encontré ningún chat esperándote. Citá una de mis alertas con el comando o usá la bandeja de entrada.",
    noneOff: "No encontré ningún chat que hayas tomado o pausado.",
    pickOne: "¿Qué chat? Mandá uno de estos:",
  },
  "pt-BR": {
    aiOff: (buyer) =>
      `A IA está desligada para ${buyer}. Envie /handback para ligar de novo.`,
    aiOn: (buyer) => `A IA está respondendo a ${buyer}.`,
    awaitingYou: (buyer) =>
      `Nada mudou: ${buyer} está esperando sua resposta. Responda e a IA continua.`,
    noneWaiting:
      "Não encontrei nenhum chat esperando você. Cite um dos meus alertas com o comando ou use a caixa de entrada.",
    noneOff: "Não encontrei nenhum chat que você assumiu ou pausou.",
    pickOne: "Qual chat? Envie um destes:",
  },
};

/** Who may write to the buyer in each mode, checked right before every send. */
const MAY_SEND = {
  /** The AI's reply, or its draft once the agent approved it. */
  reply: ["auto", "reply_pending_approval"],
  /** "I'm passing this to {agent}" is only true while they are being waited for. */
  holding: ["escalated"],
  /** The agent's own words, in every mode but an opt-out. */
  relay: ["auto", "reply_pending_approval", "escalated", "taken_over", "paused"],
} satisfies Record<string, ConversationMode[]>;

/** D2b: say so in the caption when any photo in the batch is AI-enhanced. */
function withPhotoMarker(
  caption: string,
  photos: Array<{ aiEnhanced: boolean }>,
  locale: Locale | undefined,
): string {
  if (!caption || !locale || !photos.some((p) => p.aiEnhanced)) return caption;
  return `${caption} ${getMessages(locale).ai.aiPhotoMarker}`;
}

/** One stored buyer message waiting for the AI's turn. */
interface BuyerBubble {
  buyerName: string | null;
  /** What the buyer typed or said; empty for a wordless attachment. */
  ownWords: string;
  /** What the AI reads: `ownWords` plus a description of an attached image. */
  text: string;
  providerMessageId: string | null;
  /** An attachment we could not turn into text; only a human can answer it. */
  unreadable: boolean;
  underCap: boolean;
  /** The buyer had already opted out: they came back on their own. */
  afterOptOut?: boolean;
  /** "Ok gracias": nothing in it to answer. */
  courtesy?: boolean;
  /** What the buyer had read before came from a person. */
  afterPerson?: boolean;
  /**
   * The buyer already heard back after writing it, from the agent or with a
   * holding message, so only a real answer may follow.
   */
  acknowledged?: boolean;
}

type SendOutcome =
  /** `skipped`: a human took over, the buyer opted out, or access ended. */
  | { status: "sent" | "skipped" }
  | { status: "failed"; error: unknown };

/**
 * B5: the persisted-media row written to `messages.media` (jsonb). A structural
 * interface kept local to the engine so the core carries no `@reeltor/db` or
 * `@reeltor/pipeline` (R2) dependency — the DB/R2-coupled implementation lives
 * behind the injected `processInboundMedia` hook (wired in `buildAgentEngine`).
 */
export interface PersistedMedia {
  kind: "audio" | "image" | "document";
  r2Key: string;
  mimeType: string | null;
  sizeBytes: number | null;
  /** Present only when audio was transcribed (AI-handled inbound). */
  transcript?: string;
  /** Present when a buyer-sent image/document was described for the AI. */
  description?: string;
}

/** A buyer's message, with what is needed to handle it for a teammate. */
export type BuyerMessage = Extract<
  ClassifiedEvent,
  { kind: "buyer_message" }
> & {
  /** Set when it reached a teammate's number: only theirs can fetch the file. */
  receivedBy?: { agentUserId: string; downloadMedia?: DownloadMedia };
};

type DownloadMedia = WhatsappTransport["downloadMedia"];

/** What a buyer adds within this time goes to the agent in one message. */
const FOLLOW_UP_WINDOW_MS = 15 * 1000;
/** How long an unquoted message may still belong to the buyer handled last. */
const RECENT_BUYER_MS = 5 * 60 * 1000;

export type ContextLabelForBuyer = (
  buyerJid: string,
) => string | null | Promise<string | null>;

/**
 * KB-1: resolves the listing anchor for an inbound buyer message. Given the
 * agent's user id and the raw message text, returns the active listing id the
 * `[#slug]` prefill token points to, or null on any miss (no token, wrong
 * agent, inactive/unknown listing).
 *
 * Injected — NOT imported — so the engine stays free of any `@reeltor/db`
 * dependency. The DB-touching implementation (`extractListingSlugFromText` +
 * `resolveListingIdFromSlug` from `./listing-anchor`) is wired in the
 * composition layer (`buildAgentEngine`), which is already DB-coupled. Pure
 * in-memory unit tests can omit it (→ unanchored) or stub it.
 */
export type ListingAnchorResolver = (input: {
  agentUserId: string;
  buyerJid: string;
  text: string;
}) => Promise<string | null>;

/**
 * Phase 7 (Gap B): translates the agent's plain-language command-channel reply
 * into the originating buyer's detected locale before it is relayed onto the
 * buyer's thread. Injected — NOT imported — so the engine carries no static
 * `@reeltor/conversation` (LLM) or `@reeltor/db` (buyer-locale lookup)
 * dependency; the DB+LLM-coupled implementation is wired in `buildAgentEngine`.
 *
 * Implementations MUST be fail-safe: on any error (LLM 5xx / timeout) they
 * should return the agent's ORIGINAL text rather than throw — a relay in the
 * agent's language beats dropping the reply. Prefer the structured result so
 * the engine can flag the outbound row + notify the agent when translation
 * failed (H8/5.2). A bare string is still accepted (legacy / test stubs).
 * When omitted, the engine relays the agent's text verbatim.
 */
export type RelayTranslatorResult =
  | string
  | { text: string; translationFailed?: boolean };

export type RelayTranslator = (input: {
  buyerJid: string;
  agentReply: string;
}) => Promise<RelayTranslatorResult>;

/** Normalize string | structured relay translator results. */
function normalizeRelayResult(result: RelayTranslatorResult): {
  text: string;
  translationFailed: boolean;
} {
  if (typeof result === "string") {
    return { text: result, translationFailed: false };
  }
  return {
    text: result.text,
    translationFailed: Boolean(result.translationFailed),
  };
}

/** What the agent can change in the browser while the engine runs. */
export type CommandInterceptor = (command: {
  text: string;
  quotedMessageId: string | null;
  locale: Locale;
  isBuyerWaiting: () => Promise<boolean>;
}) => Promise<string | null>;

export interface AgentIdentity {
  agentWorkOwnJid: string;
  agentPersonalJid: string;
  /** Their personal number is missing or the work one: alerts go by email. */
  sameNumberMode: boolean;
  agentLocale: Locale;
  agentTimezone: string | null;
  agentName: string;
  aiName: string | null;
  agentEmail?: string;
}

export interface EngineOptions {
  /** Read again before anything is handled. Omit when it cannot change. */
  loadIdentity?: () => Promise<Omit<AgentIdentity, "agentEmail">>;
  transport: WhatsappTransport;
  storage: ConversationStorage;
  policy: EscalationPolicy;
  routerContext: RouterContext;
  agentLocale: Locale;
  /** IANA timezone for escalation header clock; optional. */
  agentTimezone?: string | null;
  contextLabelForBuyer: ContextLabelForBuyer;
  /**
   * ESC-4: resolves the buyer's extracted preferences for the escalation
   * summary's compact preference line. Injected (not imported) so the engine
   * keeps no static `@reeltor/db` dependency. MUST be fail-safe at the call
   * site: a throw degrades to "no preference line", never a lost escalation.
   */
  leadPrefsForBuyer?: (
    buyerJid: string,
  ) => Promise<EscalationPrefs | null>;
  clock?: () => Date;
  /**
   * Human-cadence outbound jitter applied ONLY to AI-generated replies
   * (kind=answer). Escalation, opt-out ack, and agent relay are unjittered
   * — they're system messages or pass-throughs.
   */
  jitter?: JitterConfig;
  /**
   * Optional transcript persistence. When provided, inbound buyer messages,
   * outbound AI replies, agent relays, and escalation summaries are written
   * to the database so the AI history loader and lead extractor see them.
   * Omit for unit tests that don't care about persistence.
   */
  messages?: MessageRecorder;
  /**
   * KB-1: optional listing-anchor resolver. When provided, the engine resolves
   * the `[#slug]` prefill token to an active listing id BEFORE recording the
   * inbound and passes it through `recordInbound` meta. Omit (or return null)
   * to leave the conversation unanchored. Injected so the engine has no static
   * `@reeltor/db` dependency — see `ListingAnchorResolver`.
   */
  resolveListing?: ListingAnchorResolver;
  /**
   * Phase 7 (Gap B): translates the agent's command-channel relay into the
   * buyer's detected locale. See RelayTranslator. Omit → relay text verbatim.
   */
  translateRelay?: RelayTranslator;
  /**
   * Side-effect hook invoked after each buyer message is fully handled
   * (whether answered or escalated). Use this for lead extraction or
   * other downstream writes. Errors are logged via `onSideEffectError`
   * but do not block the buyer flow.
   */
  onBuyerHandled?: (input: { buyerJid: string; text: string }) => Promise<void>;
  onSideEffectError?: (err: unknown) => void;
  /**
   * Command-channel pre-processor. Runs BEFORE resolveCommandTarget, which is
   * the point: an answer to the post-viewing prompt ("1", "no vino") is about a
   * VIEWING, not about a buyer thread, so it must not be routed at a buyer or
   * bounce off the "which thread?" nudge. Resolves to what the agent is told
   * when it was one, else null. Not called when the message points at a buyer
   * thread: a quoted alert or a reply token.
   */
  interceptCommand?: CommandInterceptor;
  /**
   * Optional usage warning hook. When provided, fires after each buyer
   * message to check if the agent's message credits are <= 20% remaining.
   */
  usageWarning?: UsageWarningCheck;
  /**
   * Agent display name used to personalise the buyer-facing holding message
   * on escalation (ESC-3). Empty string degrades gracefully.
   */
  agentName?: string;
  /**
   * 0115: assistant display name for the first-contact disclosure prefix
   * (disambiguation / holding). Null/absent → unnamed disclosure.
   */
  aiName?: string | null;
  /** No model is set up, so nothing may promise an assistant that answers. */
  noModel?: boolean;
  /**
   * Gap J (WhatsApp half): when true, buyer-facing relays of the agent's
   * command-channel reply are signed with the agent's display name (e.g.
   * "…\n— Carlos") so the buyer sees the agent — not a generic "Realtor" —
   * speaking. Default false (no signature) to preserve legacy behaviour and
   * because the AI's first-contact line already identifies the agent. The
   * signature is appended ONCE and skipped if the text already ends with it.
   */
  signRelaysWithAgentName?: boolean;
  /**
   * App base URL for the escalation deep-link (ESC-4). e.g. https://app.reeltor.com
   */
  appUrl?: string;
  /**
   * Same-number agents (work JID == personal JID): instead of sending the
   * escalation summary into a dead self-chat, deliver it out-of-band (email).
   * When provided, this is called INSTEAD of transport.sendText to personalJid
   * (ESC-1 / Decision B). The summary is still recorded as escalation_out.
   */
  outOfBandEscalate?: (email: AlertEmail, buyerJid: string) => Promise<void>;
  /**
   * ESC-1 (distinct personal number): when true, the agent has configured a
   * personal WhatsApp number that differs from the business number, so we
   * prefer notifying them on WhatsApp (transport.sendText to agentPersonalJid).
   * WhatsApp's 24h customer-service window means that send can fail with
   * OutsideWindowError (131047); the notifier then falls back to
   * `outOfBandEscalate` (email) if present. When false (same number), the
   * notifier goes straight to the email fallback — a single number can't
   * self-chat. Either way, a notification failure NEVER aborts the escalation.
   */
  escalateViaWhatsApp?: boolean;
  /**
   * Approved WhatsApp template for the personal-number ping when free-form
   * sendText is outside the 24h window. When unset, 131047 falls back to email.
   */
  escalationTemplate?: { name: string; language: string } | null;
  /**
   * BILL-1: message-credit metering. The runner is the sole sender, so it
   * meters here. `balance()` is read inside the per-buyer mutex before an AI
   * answer (0 => escalate). `spend(refId)` debits ONE message credit after a
   * confirmed sendText, idempotent on refId (the outbound messages.id). Omit
   * in unit tests that don't care about billing — the engine then never meters.
   *
   * WA-a (L45): `reserve`/`refund` enable an ATOMIC debit-before-send so two
   * DIFFERENT buyers messaging the same agent (the per-buyer mutex only
   * serializes the SAME buyer) can't both pass a last-credit gate and both get a
   * billed AI reply while only one credit is debited. When `reserve` is present
   * the engine debits ONE credit BEFORE the send, inside the DB advisory lock
   * (W0.2): the loser's reserve returns `false` (no debit) so it escalates to the
   * human instead of leaking a free AI turn. On a send failure after a successful
   * reserve the engine calls `refund(refId)` so a closed socket never leaks a
   * credit. The reservation is keyed on a per-turn ref (`wa-turn:<inbound
   * providerMessageId>`) so a redelivered turn re-reserving the same ref is a
   * no-op (redelivery idempotency, preserving the old post-send `spend` keying on
   * the outbound id). When `reserve` is ABSENT (unit tests / a turn with no
   * provider id) the engine falls back to the legacy `balance()`-pre-gate +
   * post-send `spend()` path, unchanged.
   */
  billing?: {
    /**
     * Authorization-only barrier that runs before transcription/policy LLM
     * work. It must not debit and may use a provisional active-workspace scope
     * for a buyer's very first inbound, before a conversation row exists.
     */
    preflight?: (
      buyerJid: string,
      resolvedListingId?: string | null,
    ) => Promise<void>;
    /**
     * Authoritative durable-scope access check run after outbound jitter and
     * immediately before any provider transport or transcript write.
     */
    authorizeSend?: (buyerJid: string) => Promise<void>;
    balance: (buyerJid: string) => Promise<number>;
    spend: (refId: string, buyerJid: string) => Promise<void>;
    reserve?: (refId: string, buyerJid: string) => Promise<boolean>;
    refund?: (refId: string, buyerJid: string) => Promise<void>;
    /**
     * Settle a durable credit_operations reservation after a confirmed send.
     * Without this, the 15m reclaim sweep can refund a delivered AI turn when
     * the process dies between send and process exit.
     */
    confirm?: (refId: string, buyerJid: string) => Promise<void>;
    /**
     * M5: map a logical ref to a generation-scoped attempt ref so a
     * refund-then-retry path debits again instead of no-opping on the unique
     * ref_id index. When omitted (unit tests), the bare ref is used.
     */
    nextAttemptRef?: (refId: string) => Promise<string>;
  };
  /**
   * AI-2: per-buyer debounce. When set with windowMs > 0, rapid bubbles are
   * coalesced into ONE respond turn. Omit (or windowMs <= 0) to disable.
   */
  debounce?: { windowMs: number; sleep?: (ms: number) => Promise<void> };
  /** Overrides how long a buyer's additions are collected for the agent. */
  followUpWindowMs?: number;
  /**
   * A4: optional locale detector. When provided, the engine runs locale
   * detection on each inbound text and passes the result as
   * `meta.buyerLocale` to `recordInbound`. The recorder's `isNull` guard
   * ensures only the first non-null detection is ever persisted — subsequent
   * calls are no-ops on the DB side. When omitted, `buyerLocale` is null
   * (legacy behaviour — no detection at the engine layer).
   */
  detectLocale?: (
    text: string,
    prior?: "es" | "en" | "pt",
  ) => "es" | "en" | "pt";
  /** The language this conversation has been in so far. */
  storedLocale?: (buyerJid: string) => Promise<"es" | "en" | "pt" | null>;
  /**
   * FIX 1 (CAN-SPAM): text-first opt-out detection, run on the inbound BEFORE
   * the mode early-return so a STOP/BAJA/"no me contactes" is honored even on
   * an escalated/taken_over/paused thread (where policy.decide — which carries
   * the only other opt-out check — never runs). Injected (NOT imported) so the
   * engine carries no static `@reeltor/conversation` dependency, matching the
   * resolveListing/processInboundMedia convention; pure unit tests omit it (→
   * legacy behaviour: opt-out is only detected inside the 'auto' policy path).
   */
  detectOptOut?: (text: string) => boolean;
  /** A bare "Cancelar" from a buyer with a visit ahead calls that off. */
  cancelsVisit?: (buyerJid: string, text: string) => Promise<boolean>;
  /**
   * M2: per-buyer/day AI-reply cap. Returns true if the buyer is UNDER the cap
   * and the AI may answer; false if the cap is reached (escalate to the human
   * agent — no LLM call, no spend). Gated in the 'auto' path BEFORE
   * policy.decide so a single known buyer can't drain an agent's message
   * credits to zero. On cap it routes into the SAME escalation branch as the
   * 0-balance gate (one-time holding notice, opt-out + self-ID still apply).
   * Optional — absent means no cap. Injected (NOT imported) so the engine
   * carries no ioredis dependency and stays unit-testable; the day-keyed
   * INCR+EXPIRE implementation is wired in the composition layer. MUST fail
   * open (a Redis hiccup must never block a real buyer) — the call site also
   * defends with `.catch(() => true)`.
   */
  checkBuyerDailyCap?: (buyerJid: string) => Promise<boolean>;
  /**
   * WA-c (L48): cheap dedup probe run BEFORE any paid media download/transcription.
   * Returns true when an inbound with this `providerMessageId` was already
   * recorded for this buyer (a Kapso retry / pub-sub-plus-backlog double
   * delivery), so the engine short-circuits the turn WITHOUT re-downloading the
   * blob to R2 or re-transcribing the audio via the paid LLM. The full
   * `recordInbound` idempotency gate still runs afterwards as the authoritative
   * dedup (this probe only saves the upstream COGS in the common redelivery
   * case). Injected — NOT imported — so the engine carries no `@reeltor/db`
   * dependency; pure unit tests omit it (→ legacy behaviour: media is processed
   * before the recordInbound gate). Returns false on any miss / no provider id.
   */
  isDuplicateInbound?: (
    buyerJid: string,
    providerMessageId: string,
  ) => Promise<boolean>;
  /** Download+persist ordinary inbound media and transcribe audio when the engine
   *  asks for it (ctx.transcribe). The engine sets transcribe=true on the AI path
   *  (mode 'auto', under the daily cap) AND for voice opt-out detection on a
   *  non-terminal thread (even over cap), and false otherwise — so an over-cap,
   *  non-opt-out audio turn never pays for transcription. `ctx.mode` is still
   *  passed for context/logging. Compliance-only transcription validates the
   *  same bounded download but may intentionally return no persisted object.
   *  Returns the persisted media row (for
   *  messages.media) and the transcript (for the AI + aiMeta). Injected so the
   *  engine carries no R2/LLM dependency; omitted in pure unit tests. */
  processInboundMedia?: (
    media: {
      kind: string;
      url: string | null;
      mimeType: string | null;
      sizeBytes: number | null;
    },
    ctx: {
      userId: string;
      /** Of the number that got the message, when it is a teammate's. */
      downloadMedia?: DownloadMedia;
      mode: string;
      transcribe: boolean;
      /**
       * Ask for a one-paragraph description of a buyer-sent image or document.
       * True only on the AI answer path (mode 'auto', under cap, entitled), so a
       * thread a human is already handling never spends vision budget. The
       * implementation reserves from the per-workspace monthly pool and returns
       * null when it is exhausted.
       */
      describe: boolean;
      /** Transcript is usable only for mandatory opt-out detection. */
      complianceOnly: boolean;
    },
  ) => Promise<{
    transcript: string | null;
    description: string | null;
    persisted: PersistedMedia | null;
  }>;
  /** C3: resolve up to `count` public photo URLs for the buyer's anchored listing
   *  (cover first). Returns [] when there's no anchored listing or no public
   *  photos. Injected so the engine carries no @reeltor/db / @reeltor/pipeline
   *  dependency — the DB/R2-coupled impl is wired in `buildAgentEngine`. */
  resolveListingPhotos?: (
    buyerJid: string,
    count: number,
    /** Of this listing, whatever the thread is about by now. */
    listingId?: string | null,
  ) => Promise<Array<{ url: string; aiEnhanced: boolean }>>;
  /**
   * Hard ceiling on buyer-facing MEDIA bubbles (sendImage calls) in one turn.
   * Defaults to DEFAULT_MAX_BUYER_MEDIA_PER_TURN. Values below 1 are treated as
   * 1 · a photo turn that sends nothing would be worse than one that sends one.
   */
  maxBuyerMediaPerTurn?: number;
  /**
   * Optional: turn an AI answer into a native WhatsApp voice note. Returns the
   * playable URL, or null when the workspace has voice replies off, the daily
   * cap is spent, the key is missing, or synthesis failed. Injected so the
   * engine carries no ElevenLabs/R2 dependency; when omitted the engine always
   * sends text, which is today's behaviour.
   *
   * The voice note REPLACES the text bubble, so a turn still emits exactly one
   * buyer-facing provider send.
   */
  synthesizeVoiceReply?: (input: {
    buyerJid: string;
    text: string;
    buyerLocale: "es" | "en" | "pt" | undefined;
  }) => Promise<{ url: string } | null>;
  /**
   * Append a private CRM note to the lead behind a buyer thread. Returns false
   * when there is no lead row yet. Injected so the engine carries no
   * `@reeltor/db` dependency; omitted in unit tests (dictated notes then
   * confirm nothing and fall through silently).
   */
  appendAgentNote?: (buyerJid: string, note: string) => Promise<boolean>;
  /**
   * Resolve up to `max` shortlist cards for the buyer's agent (cover photo,
   * one line of detail, a CTA to the public listing page). Returns fewer than
   * two, or [], when a carousel is off for the workspace or the inventory has no
   * usable cover photos. Injected so the engine carries no @reeltor/db
   * dependency; omitted in unit tests.
   */
  resolveShortlistCards?: (
    buyerJid: string,
    max: number,
    locale: "es" | "en" | "pt" | undefined,
  ) => Promise<CarouselCard[]>;
  /** Demo-only: resolve the listing's pre-rendered AI video for the buyer's
   *  locale (cover language first, else any ready video). Returns null when
   *  there's no anchored listing or no resolvable video → the send_video branch
   *  falls back to the caption as text. Only the demo policy emits send_video. */
  resolveListingVideo?: (
    buyerJid: string,
    locale: "es" | "en" | "pt" | undefined,
    listingId?: string | null,
  ) => Promise<{ url: string } | null>;
  /**
   * Portfolio cover photos: one cover image per picked listing id, already
   * capped at 3 by the caller. Returns [] when none resolve — the engine still
   * sends the card text (photos are garnish, not the answer).
   */
  resolvePortfolioPhotos?: (
    listingIds: string[],
    buyerLocale: string | undefined,
  ) => Promise<Array<{ url: string; caption: string }>>;
  /**
   * A2: enqueue an off-hours escalation summary to fire at `deferUntil` (epoch
   * ms). When wired and the decision is offHoursDeferred, the engine enqueues
   * instead of pinging the agent now. Omit → always ping immediately (today's
   * behaviour, preserved for unconfigured agents and unit tests).
   */
  enqueueDeferredEscalation?: (
    job: AgentAlert,
    deferUntil: number,
  ) => Promise<void>;
  /** The listing the thread is about now, null while that is open. */
  threadListing?: (buyerJid: string) => Promise<string | null>;
  /**
   * CRM-04: flip the agent's lead-rotation availability from the personal
   * WhatsApp command channel (`/away`, `/back`, and natural-language twins).
   * Returns `'ok'` when the flag was written, `'not_in_team'` for personal
   * workspaces (so the engine can reply with a localized explanation). Omit
   * in pure unit tests (availability intents become no-ops).
   */
  setLeadAvailability?: (
    acceptingLeads: boolean,
  ) => Promise<'ok' | 'not_in_team'>;
  /**
   * The teammate who holds this buyer, or null when the buyer is this agent's.
   * In a team a thread can go to somebody else at any moment. Theirs is a null
   * engine when it could not be started.
   */
  engineHolding?: (
    buyer: Pick<BuyerMessage, "buyerJid"> & Partial<BuyerMessage>,
  ) => Promise<{ engine: Engine | null } | null>;
  /**
   * Run `work` in the workspace where the buyer's thread is, whichever one the
   * agent has open in the app.
   */
  inThreadOf?: <T>(
    buyer: Pick<BuyerMessage, "buyerJid"> &
      Partial<BuyerMessage> &
      Partial<ThreadRef>,
    work: () => Promise<T>,
  ) => Promise<T>;
}

interface CommandTarget {
  thread: ThreadRef;
  /** The only one it could be: the agent named none. */
  guessed: boolean;
}

interface AgentAlertMeta {
  proposal?: true;
  alertId?: string;
  heldUntil?: number;
  followUp?: true;
  forwardedThrough?: string | null;
  proposalId?: string | null;
  coversThrough?: string | null;
  /** For when WhatsApp says later that it could not deliver the alert. */
  email: AlertEmail;
}

const sentMeta = ({
  choices,
  suggestedListingIds,
}: Record<string, unknown> = {}): SentMeta =>
  ({ choices, suggestedListingIds }) as SentMeta;

/** What a turn leaves for a teammate when the thread goes to them halfway. */
interface Unfinished {
  /** Closes what this turn had opened in the thread. */
  event?: Parameters<typeof transition>[1];
  /** Alerts only the previous agent has seen. */
  alerts: string[];
  /** The parked draft the agent was dealing with; the buyer has got nothing. */
  draft?: string;
  /** Already acted upon (a booked visit), so it must not be decided again. */
  decided?: PolicyDecision;
}

export class Engine {
  // AI-3 / TK-4: serialize handling per buyer so concurrent inbound messages
  // (Baileys dispatches each upsert fire-and-forget) don't race the mode read.
  private readonly buyerMutex = createKeyedMutex();
  // Bubbles are stored in arrival order under their own lock, so a new message
  // (above all a STOP) never waits for the reply being written to an older one.
  private readonly ingestMutex = createKeyedMutex();
  // AI-2: optional quiet-window debouncer; null when disabled.
  private readonly debouncer: BuyerDebouncer<BuyerBubble> | null;
  /** Additions to an open alert, on their way to the agent in one message. */
  private readonly followUps: BuyerDebouncer<BuyerBubble>;
  /** Provider ids of stored buyer messages whose own turn is still to come. */
  private readonly queued = new Set<string>();
  /**
   * Passing a message to the agent and claiming it for the AI exclude each
   * other: a buyer's question goes one way or the other, never both.
   */
  private readonly forwardMutex = createKeyedMutex();
  /** Threads whose additions already cost an email or a template. */
  private readonly fallbackUsed = new Set<string>();
  /** Threads the agent holds and was told the buyer is writing in. */
  private readonly noticeStands = new Set<string>();
  /** Threads the agent recently heard about or acted on, and when. */
  private readonly recentThreads = new Map<string, number>();
  private lastHandled: { thread: ThreadRef; at: number } | null = null;
  /** Inbound events still being handled; `drain` waits for them. */
  private readonly inFlight = new Set<Promise<void>>();
  /**
   * The live transport the engine listens on (inbound) and sends over
   * (outbound). Mutable so a reconnect can repoint it without rebuilding the
   * engine — see `rebind`. Initialised from opts.transport; every send and the
   * inbound listener read THIS field (not opts.transport) so a rebind takes
   * effect everywhere at once.
   */
  private transport: WhatsappTransport;
  /**
   * Dedup for the 0-credit agent ping. Without this, every inbound after the
   * balance hits 0 would text the agent "you're out of credits" (in addition
   * to the per-buyer escalation summary). One ping per 6h is enough to make
   * the cause of "AI stopped answering" obvious without spam.
   */
  private lastOutOfCreditsNotifyAt = 0;
  private static readonly OUT_OF_CREDITS_NOTIFY_TTL_MS = 6 * 60 * 60 * 1000;

  constructor(private readonly opts: EngineOptions) {
    this.transport = opts.transport;
    this.debouncer =
      opts.debounce && opts.debounce.windowMs > 0
        ? createBuyerDebouncer<BuyerBubble>({
            ...opts.debounce,
            run: (buyerJid, bubbles) => this.respondInOrder(buyerJid, bubbles),
            onError: (err) => this.opts.onSideEffectError?.(err),
          })
        : null;
    this.followUps = createBuyerDebouncer<BuyerBubble>({
      windowMs: opts.followUpWindowMs ?? FOLLOW_UP_WINDOW_MS,
      run: (buyerJid, bubbles) => this.forwardFollowUp(buyerJid, bubbles),
      onError: (err) => this.opts.onSideEffectError?.(err),
    });
  }

  private now(): Date {
    return this.opts.clock?.() ?? new Date();
  }

  attach(): void {
    this.listen(this.transport);
  }

  /**
   * Reconnect support. The wa-runner builds a BRAND-NEW transport on every
   * (re)connect (a Kapso disconnect→connect cycle, a deploy, a socket drop),
   * but the engine was bound to the PREVIOUS one. Repoint it at the new
   * transport and start listening on it.
   *
   * Without this the post-reconnect window black-holed inbound: the new
   * transport replaces the old one in the Redis inbound-subscriber map, so live
   * messages route to it — but its onMessage handler list is empty (the engine
   * still listened on the old, now-detached transport), so they buffered in
   * `pendingInbound` and were never processed until a full process restart.
   * Outbound was equally stale: every send targeted the old transport. Rebinding
   * fixes both at once. Idempotent — a redundant rebind to the already-bound
   * transport is a no-op so the inbound handler is never registered twice.
   */
  rebind(transport: WhatsappTransport): void {
    if (transport === this.transport) return;
    this.transport = transport;
    this.listen(transport);
  }

  /** The agent may have saved a new number, name or language since last time. */
  private async refreshIdentity(): Promise<void> {
    try {
      const saved = await this.opts.loadIdentity?.();
      if (!saved) return;
      const { agentWorkOwnJid, agentPersonalJid, sameNumberMode, ...own } = saved;
      Object.assign(this.opts.routerContext, { agentWorkOwnJid, agentPersonalJid });
      Object.assign(this.opts, own, { escalateViaWhatsApp: !sameNumberMode });
    } catch (err) {
      this.opts.onSideEffectError?.(err);
    }
  }

  private listen(transport: WhatsappTransport): void {
    transport.onMessage((event) => this.track(this.handleEvent(event)));
  }

  private track(work: Promise<void>): Promise<void> {
    const done = work.finally(() => this.inFlight.delete(done));
    this.inFlight.add(done);
    return done;
  }

  /**
   * The agent gave the thread back from the inbox, which has already stored the
   * mode. Rejects only when nothing was started, so the caller may retry.
   */
  resumeThread(buyerJid: string): Promise<void> {
    return this.track(
      (async () => {
        let open: BuyerBubble[];
        try {
          await this.refreshIdentity();
          if ((await this.opts.storage.getMode(buyerJid)) !== "auto") return;
          open = await this.takeOpen(buyerJid);
        } catch (err) {
          if (await this.passedOn(buyerJid)) return;
          throw err;
        }
        this.newQuestionFor(buyerJid);
        await this.answerOpen(buyerJid, open);
      })(),
    );
  }

  private async handleEvent(event: IncomingMessage): Promise<void> {
    // WA-d (M7): the transport dispatches this fire-and-forget. A throw escaping
    // here would surface as an unhandledRejection and terminate the runner for
    // every managed agent, so every failure goes to the engine's error sink.
    await this.refreshIdentity();
    const classified = classifyEvent(event, this.opts.routerContext);
    if (classified.kind === "ignore") return;
    try {
      if (classified.kind === "buyer_message") {
        await this.receive(classified);
        return;
      }
      await this.handleClassifiedCommand(classified);
    } catch (err) {
      this.opts.onSideEffectError?.(err);
      await this.reportFailure(
        classified.kind === "buyer_message" ? classified.buyerJid : null,
      );
    }
  }

  private async inThreadOf<T>(
    buyer: Pick<BuyerMessage, "buyerJid"> &
      Partial<BuyerMessage> &
      Partial<ThreadRef>,
    work: () => Promise<T>,
  ): Promise<T> {
    await this.refreshIdentity();
    return this.opts.inThreadOf ? this.opts.inThreadOf(buyer, work) : work();
  }

  /** Decisions a teammate's turn acted upon, until a turn here delivers them. */
  private readonly inherited = new Map<string, PolicyDecision>();

  private receive(message: BuyerMessage): Promise<void> {
    const { buyerJid } = message;
    return this.inThreadOf(message, async () => {
      const result = await this.ingestMutex.run(buyerJid, async () => {
        const holding = await this.opts.engineHolding?.(message);
        if (holding?.engine) return { goesTo: holding.engine };
        try {
          return { bubble: await this.ingestBubble(message, holding != null) };
        } catch (err) {
          // It went to a teammate while it was being stored.
          const now = await this.opts.engineHolding?.(message);
          if (!now?.engine) throw err;
          return { goesTo: now.engine, interrupted: true };
        }
      });
      if (result.goesTo) {
        await result.goesTo.receiveFor(
          {
            ...message,
            receivedBy: message.receivedBy ?? {
              agentUserId: message.agentUserId,
              downloadMedia: (id) => this.transport.downloadMedia!(id),
            },
          },
          result.interrupted,
        );
        return;
      }
      const { bubble } = result;
      if (!bubble) return;
      if (this.debouncer) this.debouncer.push(buyerJid, bubble);
      else await this.respondInOrder(buyerJid, [bubble]);
    });
  }

  /** A buyer of this agent wrote to a teammate's number. */
  receiveFor(
    message: BuyerMessage,
    /** The teammate may have stored it already, and then it is skipped here. */
    maybeStored = false,
  ): Promise<void> {
    return this.track(
      this.receive(message)
        .catch(async (err: unknown) => {
          this.opts.onSideEffectError?.(err);
          await this.reportFailure(message.buyerJid);
        })
        .then(() =>
          maybeStored ? this.takeThread(message.buyerJid) : undefined,
        ),
    );
  }

  /**
   * True when the thread went to a teammate while something was left to do in
   * it. It is all in the transcript, so their engine carries on from there.
   */
  private async passedOn(
    buyerJid: string,
    unfinished: Unfinished = { alerts: [] },
  ): Promise<boolean> {
    const holding = await this.opts.engineHolding?.({ buyerJid });
    if (!holding?.engine) return false;
    unfinished.decided ??= this.inherited.get(buyerJid);
    this.inherited.delete(buyerJid);
    // Not awaited: the thread may come back to this engine, which is busy.
    void holding.engine.takeThread(buyerJid, unfinished);
    return true;
  }

  /** Do this in the thread, or leave it to the teammate who has it by then. */
  private async orPassOn(
    buyerJid: string,
    work: (unfinished: Unfinished) => Promise<void>,
    unfinished: Unfinished = { alerts: [] },
  ): Promise<void> {
    try {
      if (await this.passedOn(buyerJid, unfinished)) return;
      await work(unfinished);
    } catch (err) {
      this.opts.onSideEffectError?.(err);
      if (await this.passedOn(buyerJid, unfinished).catch(() => false)) return;
      await this.reportFailure(buyerJid);
      return;
    }
    await this.passedOn(buyerJid, unfinished).catch((err: unknown) =>
      this.opts.onSideEffectError?.(err),
    );
  }

  private takeThread(
    buyerJid: string,
    left: Unfinished = { alerts: [] },
  ): Promise<void> {
    if (left.decided) this.inherited.set(buyerJid, left.decided);
    left.decided = undefined;
    return this.track(
      this.inThreadOf({ buyerJid }, () =>
        this.orPassOn(
          buyerJid,
          async () => {
            for (const id of left.alerts) {
              await this.opts.messages?.discardOutbound?.(id);
            }
            left.alerts = [];
            if (left.event) {
              const draft = await this.opts.storage.getPendingDraft(buyerJid);
              if (draft) {
                await this.opts.storage.claimPendingDraft(buyerJid, draft);
              }
              await this.advanceMode(buyerJid, left.event);
            }
            left.event = undefined;
            const mode = await this.opts.storage.getMode(buyerJid);
            if (left.draft && mode === "reply_pending_approval") {
              await this.opts.storage.setPendingDraft(buyerJid, left.draft);
            }
            left.draft = undefined;
            if (mode === "auto") {
              await this.answerOpen(buyerJid, await this.takeOpen(buyerJid));
              // Nobody needed it. It is about nothing the buyer says later.
              await this.buyerMutex.run(buyerJid, async () => {
                this.inherited.delete(buyerJid);
              });
            } else {
              this.inherited.delete(buyerJid);
              await this.forwardFollowUp(buyerJid, []);
            }
          },
          left,
        ),
      ),
    );
  }

  /** Nothing it was given is still being handled. */
  get idle(): boolean {
    return this.inFlight.size === 0;
  }

  /** Nobody else would notice: the sender only sees that nothing happened. */
  private async reportFailure(buyerJid: string | null): Promise<void> {
    const strings = AGENT_NOTICES[this.opts.agentLocale];
    try {
      if (buyerJid) {
        const text = strings.buyerFailed(jidToE164(buyerJid) ?? buyerJid);
        await this.deliverToAgent(buyerJid, text, { said: null, note: text });
      } else {
        await this.tellAgent(strings.failed);
      }
    } catch (err) {
      this.opts.onSideEffectError?.(err);
    }
  }

  private respondInOrder(
    buyerJid: string,
    bubbles: BuyerBubble[],
  ): Promise<void> {
    return this.inThreadOf({ buyerJid }, () =>
      this.buyerMutex.run(buyerJid, async () => {
        let turn = bubbles;
        try {
          await this.orPassOn(buyerJid, async (unfinished) => {
            turn = await this.completeTurn(buyerJid, bubbles);
            await this.respond(buyerJid, turn, unfinished);
          });
        } finally {
          this.unqueue(turn);
        }
      }),
    );
  }

  private unqueue(bubbles: BuyerBubble[]): void {
    for (const { providerMessageId } of bubbles) {
      if (providerMessageId) this.queued.delete(providerMessageId);
    }
  }

  /**
   * What the buyer wrote while the thread waited for the agent. Call it the
   * moment the thread goes back to the AI: the reply to a newer message would
   * count as the answer to these too. After the agent's own answer only what
   * they had not been sent is left.
   */
  private async takeOpen(
    buyerJid: string,
    answeredByAgent = false,
  ): Promise<BuyerBubble[]> {
    return (await this.claimOpen(buyerJid, answeredByAgent)).claimed;
  }

  private claimOpen(
    buyerJid: string,
    answeredByAgent = false,
  ): Promise<{ thread: OpenThread | null; claimed: BuyerBubble[] }> {
    // Under the ingest lock, so a message being stored right now is either in
    // the result or still gets its own turn, never both.
    return this.forwardMutex.run(buyerJid, () =>
      this.ingestMutex.run(buyerJid, async () => {
        const thread =
          (await this.opts.messages?.openThread?.(buyerJid)) ?? null;
        const claimed = (thread?.open ?? [])
          .filter(
            (m) =>
              isOpenQuestion(m) &&
              // The AI could only send it to the agent a second time.
              !(m.unreadable && m.forwarded) &&
              !(answeredByAgent && m.forwarded) &&
              // Without an id there is no telling it from one already queued.
              m.providerMessageId &&
              !this.queued.has(m.providerMessageId),
          )
          .map((m) => ({
            buyerName: null,
            ownWords: m.ownWords,
            text: m.text,
            providerMessageId: m.providerMessageId,
            unreadable: m.unreadable,
            underCap: true,
            acknowledged: answeredByAgent || m.passedOver || m.held,
          }));
        for (const m of claimed) this.queued.add(m.providerMessageId!);
        return { thread, claimed };
      }),
    );
  }

  /**
   * What the transcript knows about a turn: older messages that must join it,
   * because this reply would count as the answer to them too (the inbox gives
   * a thread back before `resumeThread` runs), and what each message is.
   */
  private async completeTurn(
    buyerJid: string,
    bubbles: BuyerBubble[],
  ): Promise<BuyerBubble[]> {
    if ((await this.opts.storage.getMode(buyerJid)) !== "auto") return bubbles;
    try {
      const { thread, claimed } = await this.claimOpen(buyerJid);
      const known = new Map(
        thread?.open.map((m) => [m.providerMessageId, m] as const),
      );
      return [
        ...claimed,
        ...bubbles.map((bubble) => {
          const state = bubble.providerMessageId
            ? known.get(bubble.providerMessageId)
            : undefined;
          return state
            ? {
                ...bubble,
                courtesy: state.courtesy,
                afterPerson: state.afterPerson,
                acknowledged: bubble.acknowledged || state.passedOver,
              }
            : bubble;
        }),
      ];
    } catch (err) {
      // The new message still deserves its answer.
      this.opts.onSideEffectError?.(err);
      return bubbles;
    }
  }

  /** Answer them in one normal turn. */
  private async answerOpen(
    buyerJid: string,
    open: BuyerBubble[],
  ): Promise<void> {
    if (open.length === 0) return;
    const underCap = this.opts.checkBuyerDailyCap
      ? await this.opts.checkBuyerDailyCap(buyerJid).catch(() => true)
      : true;
    await this.respondInOrder(
      buyerJid,
      open.map((m) => ({ ...m, underCap })),
    );
  }

  /** The AI may not answer these: make sure the agent knows about them. */
  private leaveToAgent(buyerJid: string, bubbles: BuyerBubble[]): void {
    for (const bubble of bubbles) this.followUps.push(buyerJid, bubble);
  }

  /**
   * Pass on what a buyer wrote while the AI may not answer. Additions to an
   * open question all go out; in a chat the agent took over or paused, and when
   * a buyer comes back after opting out, one notice stands until they answer.
   */
  private forwardFollowUp(
    buyerJid: string,
    received: BuyerBubble[],
  ): Promise<void> {
    return this.inThreadOf({ buyerJid }, () =>
      this.forwardMutex.run(buyerJid, () =>
        this.orPassOn(buyerJid, (unfinished) =>
          this.forwardOpen(buyerJid, received, unfinished),
        ),
      ),
    );
  }

  private async forwardOpen(
    buyerJid: string,
    received: BuyerBubble[],
    unfinished: Unfinished,
  ): Promise<void> {
    const mode = await this.opts.storage.getMode(buyerJid);
    // Back with the AI, which answers them.
    if (mode === "auto") return;
    const waiting = mode === "escalated" || mode === "reply_pending_approval";
    const thread = await this.opts.messages?.openThread?.(buyerJid);
    // From the transcript, not from what was collected: some of it may have
    // been asked or answered since.
    let bubbles: Array<Pick<BuyerBubble, "ownWords" | "text" | "providerMessageId">>;
    if (mode === "opted_out") {
      const known = new Map(
        thread?.open.map((m) => [m.providerMessageId, m] as const),
      );
      bubbles = received.filter(
        (b) =>
          b.afterOptOut &&
          !(known.get(b.providerMessageId)?.courtesy ?? isCourtesy(b.ownWords)),
      );
    } else if (thread) {
      // Including a held question whose alert is overdue: it may never come.
      bubbles = thread.open.filter(
        (m) => isOpenQuestion(m) && (m.held || !m.forwarded),
      );
    } else {
      bubbles = received.filter((b) => !isCourtesy(b.ownWords));
    }
    if (bubbles.length === 0) return;
    if (
      !waiting &&
      this.noticeStands.has(buyerJid) &&
      thread?.open.some((m) => m.forwarded)
    ) {
      return;
    }
    // Goes out together with the alert, in the morning.
    if (waiting && (thread?.heldAlert?.until ?? 0) > this.now().getTime()) {
      return;
    }
    const name = received.find((b) => b.buyerName)?.buyerName?.trim();
    const who = await this.describeBuyer(buyerJid);
    const conversationId =
      (await this.opts.storage.getConversationId(buyerJid)) ?? undefined;
    const { text, email } = formatFollowUp({
      buyer: name ? `${name}, ${who}` : who,
      messages: bubbles,
      waitingFor:
        mode === "escalated"
          ? "answer"
          : mode === "reply_pending_approval"
            ? "approval"
            : mode === "opted_out"
              ? "optedOut"
              : "nothing",
      agentLocale: this.opts.agentLocale,
      replyToken: await this.ensureReplyToken(buyerJid),
      conversationId: conversationId ?? null,
      appUrl: this.opts.appUrl ?? null,
    });
    const draft =
      mode === "reply_pending_approval"
        ? await this.opts.storage.getPendingDraft(buyerJid)
        : null;
    const meta = {
      followUp: true as const,
      // An "OK" that quotes this message is about the draft it mentions.
      proposalId: draft ? (decodePendingDraft(draft).proposalId ?? null) : null,
      forwardedThrough: bubbles.at(-1)!.providerMessageId,
      email,
    };
    const mayFallBack = !this.fallbackUsed.has(buyerJid);

    const alert = await this.recordToAgent(buyerJid, text, meta, unfinished);
    const delivery = await this.deliverToAgent(
      buyerJid,
      text,
      email,
      mayFallBack,
    );
    if (!delivery) {
      if (alert) await this.opts.messages?.discardOutbound?.(alert);
      unfinished.alerts = [];
      return;
    }
    if (delivery.fallback) this.fallbackUsed.add(buyerJid);
    if (!waiting) this.noticeStands.add(buyerJid);
    await this.settleToAgent(buyerJid, alert, delivery.messageId, meta);
  }

  /**
   * WhatsApp first, then the approved template, then email. Null when nothing
   * reached the agent; every failure goes to the error sink.
   */
  private async deliverToAgent(
    buyerJid: string,
    text: string,
    email: AlertEmail,
    mayFallBack = true,
  ): Promise<{ messageId: string | null; fallback: boolean } | null> {
    if (this.opts.escalateViaWhatsApp) {
      const jid = this.opts.routerContext.agentPersonalJid;
      try {
        return {
          messageId: await this.sendTextTracked(jid, text),
          fallback: false,
        };
      } catch (err) {
        this.opts.onSideEffectError?.(err);
        const tpl = this.opts.escalationTemplate;
        if (
          mayFallBack &&
          isOutsideWindowError(err) &&
          tpl &&
          this.transport.sendTemplate
        ) {
          try {
            const receipt = await this.transport.sendTemplate(jid, {
              name: tpl.name,
              language: tpl.language,
              bodyParameters: [flattenTemplateBodyParam(text)],
            });
            return {
              messageId: receipt?.providerMessageId ?? null,
              fallback: true,
            };
          } catch (tplErr) {
            this.opts.onSideEffectError?.(tplErr);
          }
        }
      }
    }
    if (!mayFallBack || !this.opts.outOfBandEscalate) return null;
    try {
      await this.opts.outOfBandEscalate(email, buyerJid);
      return { messageId: null, fallback: true };
    } catch (err) {
      this.opts.onSideEffectError?.(err);
      return null;
    }
  }

  /**
   * Finish everything already received: wait for messages still being stored,
   * then answer the turns still inside the debounce window. Call it while the
   * transport can still send and after inbound delivery has stopped.
   */
  async drain(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.all(this.inFlight);
    await this.debouncer?.flush();
    await this.followUps.flush();
  }

  /**
   * Store one buyer message the moment it arrives, before any debounce, so a
   * restart can lose at most the reply. Each bubble keeps its own transcript row,
   * provider id and media. Returns what the AI should answer, or null when the
   * message needs no reply (duplicate, opt-out, a human owns the thread).
   */
  private async ingestBubble(
    input: BuyerMessage,
    /** A teammate has the thread, and no engine to answer in it. */
    unanswerable: boolean,
  ): Promise<BuyerBubble | null> {
    const mode = unanswerable
      ? "taken_over"
      : await this.opts.storage.getMode(input.buyerJid);
    // WA-c (L48): a CHEAP dedup probe BEFORE any paid media download/transcription.
    // The authoritative idempotency gate is still `recordInbound` below (its
    // partial-unique (conversation, wa_message_id) index is the source of truth),
    // but that gate ran AFTER processInboundMedia — so a redelivered media
    // message (Kapso retry / pub-sub-plus-backlog double delivery) re-downloaded
    // the blob to R2 and re-transcribed the audio via the paid LLM every time,
    // only to be dropped afterward. Probe first: when this provider id was
    // already recorded for this buyer, short-circuit the turn here, before any
    // upstream COGS. The per-buyer mutex serializes same-buyer messages, so a
    // redelivery arrives after its original committed and the probe sees it.
    if (input.providerMessageId && this.opts.isDuplicateInbound) {
      const dup = await this.opts.isDuplicateInbound(
        input.buyerJid,
        input.providerMessageId,
      );
      if (dup) return null;
    }
    // Persist the inbound regardless of mode — even when the agent has
    // taken over, the transcript should stay complete for the inbox UI.
    // AI-1: recordInbound is idempotent; `false` means this WhatsApp message
    // was already stored (a reconnect/retry redelivery), so we stop here and do
    // not reply / extract / escalate again.
    // KB-1: resolve the listing anchor from the [#slug] prefill token BEFORE
    // recording, so the DB lookup is not held inside the mutex's write path
    // longer than needed. A miss (no token, wrong agent, inactive listing)
    // resolves to null — the conversation stays unanchored and the lookup's
    // disambiguate-or-escalate rule (never pick oldest) handles >1 listing.
    // The resolver is injected (not imported) so the engine carries no static
    // `@reeltor/db` dependency; pure unit tests omit it.
    const resolvedListingId =
      (await this.opts.resolveListing?.({
        agentUserId: this.opts.routerContext.agentUserId,
        buyerJid: input.buyerJid,
        text: input.text,
      })) ?? null;

    // M2 / WA-MEDIA-OPTOUT-CAP: read the per-buyer daily AI-reply cap NOW —
    // BEFORE the paid media transcription below — so an over-cap buyer can't
    // drain credits by spamming voice notes (each one previously transcribed via
    // the paid LLM before the cap, downstream, flipped the turn to escalate). The
    // cap is a cheap Redis INCR; the transcription is the expensive spend, so the
    // cheap check goes first. Only the AI path ('auto' mode) is capped — the
    // non-auto modes early-return below without an LLM reply, so we must NOT
    // consume cap budget (the INCR has a side effect) on those turns; their only
    // spend is the opt-out transcription, which is mandatory and uncapped. Fail
    // OPEN: a hook error (e.g. Redis down) resolves to "under cap" so a real
    // buyer is never blocked by an infra blip (the .catch here is the single
    // source of that guarantee).
    // One reply counts once: later bubbles of a turn reuse the first one's answer.
    const underCap =
      mode === "auto" && this.opts.checkBuyerDailyCap
        ? (this.debouncer?.peek(input.buyerJid)?.[0]?.underCap ??
          (await this.opts
            .checkBuyerDailyCap(input.buyerJid)
            .catch(() => true)))
        : true;

    // Authorization-aware paid-work preflight. This deliberately runs before
    // media transcription and policy.decide(), not merely before the eventual
    // debit: a removed member or a Team whose owner lapsed must not burn any
    // provider COGS and then discover at reserve time that the pool is closed.
    let paidWorkAuthorized = true;
    if (mode === "auto" && underCap && this.opts.billing?.preflight) {
      try {
        await this.opts.billing.preflight(input.buyerJid, resolvedListingId);
      } catch (err) {
        this.opts.onSideEffectError?.(err);
        paidWorkAuthorized = false;
      }
    }

    // B5 / WA-MEDIA-OPTOUT-CAP: process inbound media BEFORE recording. The
    // injected hook always downloads+persists the blob (so the inbox can render
    // it in every mode); whether it TRANSCRIBES audio is now decided HERE and
    // passed via `ctx.transcribe`, so the engine controls the paid spend:
    //   - AI answer path: transcribe when the thread is AI-handled ('auto') AND
    //     under the daily cap (the transcript becomes the text the AI
    //     answers; an opt-out spoken on an auto thread is caught by the same
    //     transcript via the detectOptOut check below).
    //   - Voice opt-out on a non-terminal thread, whether the human is handling it
    //     (escalated/paused/taken_over) OR the buyer is over the daily cap on the
    //     AI path (mode 'auto', !underCap): transcribe audio whenever an opt-out
    //     detector is wired and the thread isn't already terminal — so the opt-out
    //     check below sees the transcript and a buyer who opts out BY VOICE is
    //     honored. CAN-SPAM precedence is "opt-out first, then cap, then spend":
    //     the cap escalation never advances durable mode, so an over-cap buyer who
    //     then says "dar de baja" would otherwise be silently escalated (no ack, no
    //     opted_out) — the exact gap D4 closes, shifted to the over-cap auto case.
    //     These modes carry no extra AI spend (the cap already blocks the LLM turn;
    //     escalated/paused/taken_over never call the LLM), so this never amplifies
    //     cost per the cap; the 16MB cap + 20s timeout in media-store bounds each
    //     read. Honoring an opt-out is mandatory (CAN-SPAM).
    // An OVER-CAP auto audio turn with NO opt-out detector wired still skips
    // transcription entirely: it can't be answered (cap reached) and it escalates
    // to the human, so we never pay for a transcript we won't act on. The original
    // synthetic text (e.g. '[audio message]') stays the recorded `bodyText`. The
    // hook is injected so the engine carries no R2/LLM dependency; pure unit tests
    // omit it (→ legacy escalate-on-media behaviour). Fail-safe: a throwing hook
    // is routed to onSideEffectError and the flow falls through to escalation.
    const isAudio = input.media?.kind === "audio";
    const isVisual =
      input.media?.kind === "image" || input.media?.kind === "document";
    // The provider may have transcribed the voice note already and shipped the
    // text on the same webhook. That transcript is free; ours is a paid
    // OpenRouter call on the same bytes. Prefer the free one, always.
    const providerTranscript = input.providerTranscript?.trim() || null;
    const wantTranscript =
      !providerTranscript &&
      ((mode === "auto" && underCap && paidWorkAuthorized) ||
        (isAudio &&
          !!this.opts.detectOptOut &&
          mode !== "opted_out" &&
          (mode !== "auto" || !underCap || !paidWorkAuthorized)));
    // Vision is paid, so ask for it ONLY when the AI is actually going to answer
    // this turn. An escalated / paused / over-cap / unentitled turn goes to the
    // human, who can open the attachment in the inbox for free.
    const wantDescription =
      isVisual && mode === "auto" && underCap && paidWorkAuthorized;
    let persistedMedia: PersistedMedia | null = null;
    let transcript: string | null = providerTranscript;
    let transcriptSource: "provider" | "openrouter" | null = providerTranscript
      ? "provider"
      : null;
    let mediaDescription: string | null = null;
    // Once entitlement is denied, ordinary media processing also stops. Audio
    // is the sole exception: a bounded transcription is required to recognize
    // a spoken STOP/BAJA and honor the compliance request. Its transcript is
    // never allowed to reach policy/AI work (the denied branch returns below).
    const shouldProcessMedia =
      paidWorkAuthorized ||
      (isAudio && !!this.opts.detectOptOut && mode !== "opted_out");
    if (input.media && this.opts.processInboundMedia && shouldProcessMedia) {
      try {
        const out = await this.opts.processInboundMedia(input.media, {
          userId: this.opts.routerContext.agentUserId,
          downloadMedia: input.receivedBy?.downloadMedia,
          mode,
          transcribe: wantTranscript,
          describe: wantDescription,
          complianceOnly: !paidWorkAuthorized,
        });
        // The blob is still downloaded and stored in every mode so the inbox can
        // play it back; only the PAID transcription is skipped above.
        persistedMedia = out.persisted;
        if (out.transcript) {
          transcript = out.transcript;
          transcriptSource = "openrouter";
        }
        // A described image becomes the buyer's turn content, so the existing
        // "non-text we could not turn into text" gate below stops firing and the
        // AI answers the screenshot. A null description (budget exhausted,
        // provider down, unsupported mime) leaves the bubble unreadable and the
        // turn escalates.
        if (out.description) mediaDescription = out.description;
      } catch (err) {
        this.opts.onSideEffectError?.(err); // fail-safe: fall through to escalation
      }
    }
    // A provider transcript arrives independently of the download, so fold it
    // onto the persisted row rather than relying on the hook to have it.
    if (persistedMedia && transcript) {
      persistedMedia = { ...persistedMedia, transcript };
    }

    // A caption on a photo or document is the buyer talking; only a bare
    // "[image]"-style placeholder is ours.
    const typed =
      input.nonTextKind && isMediaPlaceholder(input.text)
        ? ""
        : input.text;
    const ownWords = [typed, transcript].filter(Boolean).join("\n");
    const complianceOptOut =
      mode !== "opted_out" &&
      !!this.opts.detectOptOut?.(ownWords) &&
      !(await this.opts.cancelsVisit?.(input.buyerJid, ownWords));

    // A queued inbound can arrive after Personal cancellation or Team-owner
    // lapse. Preserve the mandatory opt-out exception above, but otherwise
    // drop it before transcript writes, policy work, ordinary provider sends,
    // or escalation notifications.
    if (!paidWorkAuthorized && !complianceOptOut) return null;

    const stored = await this.opts.messages?.recordInbound(
      input.buyerJid,
      input.text,
      input.providerMessageId,
      {
        resolvedListingId,
        // IS-7: persist the Baileys pushName first-time-only.
        buyerName: input.buyerName,
        // A4: detect the buyer's locale on each inbound and let the recorder's
        // isNull guard persist it on first write only. When no detector is
        // injected, null preserves the pre-A4 behaviour. A wordless photo says
        // nothing about language, so it must not lock one in.
        buyerLocale: ownWords
          ? (this.opts.detectLocale?.(ownWords) ?? null)
          : null,
        // B5: persist the downloaded media row + the transcript (when any) so
        // the inbox renders the blob and the AI history loader sees the text.
        media: persistedMedia
          ? (persistedMedia as unknown as Record<string, unknown>)
          : null,
        aiMeta: transcript
          ? { transcript, transcriptSource }
          : mediaDescription
            ? { mediaDescription }
            : null,
        adReferral: input.adReferral ?? null,
        businessScopedUserId: input.businessScopedUserId ?? null,
        parentBusinessScopedUserId: input.parentBusinessScopedUserId ?? null,
        username: input.username ?? null,
        receivedBy: input.receivedBy?.agentUserId ?? null,
      },
    );
    if (stored === false) return null;
    // FIX 1 (CAN-SPAM) / WA-MEDIA-OPTOUT-CAP: honor an opt-out BEFORE the mode
    // early-return. The only other opt-out check lives inside policy.decide()
    // (reached solely from the 'auto' branch below), so without this a STOP/BAJA/
    // "no me contactes" sent while a thread is escalated/taken_over/paused was
    // silently dropped — no ack, no durable opted_out. Run on `ownWords`,
    // NOT the raw inbound: for a VOICE note `input.text` is the synthetic
    // placeholder ('[audio message]') while `ownWords` is the transcript
    // (transcribed above on the AI path, and — crucially — also on a non-auto
    // thread when an opt-out detector is wired), so a buyer who opts out by voice
    // on an escalated/paused/taken_over thread is honored too. An already
    // opted_out thread is terminal and skips even this (no double-ack).
    if (complianceOptOut) {
      // Ack in the language of the conversation: the inbound may be a terse token
      // like "STOP" that says nothing about it. We deliberately do NOT escalate — the buyer
      // wants silence, pinging the agent would be noise.
      const ackLocale = await this.conversationLocale(
        input.buyerJid,
        ownWords,
      );
      const ackText = getMessages(ackLocale).ai.optOutAck;
      await this.completeOptOut(input.buyerJid, ackText, {
        source: "ai_assist",
        optOut: true,
      });
      return null;
    }
    if (unanswerable) {
      await this.reportFailure(input.buyerJid);
      return null;
    }
    const bubble: BuyerBubble = {
      buyerName: input.buyerName,
      ownWords,
      text:
        [ownWords, mediaDescription].filter(Boolean).join("\n") || input.text,
      providerMessageId: input.providerMessageId,
      unreadable: !!input.nonTextKind && !transcript && !mediaDescription,
      underCap,
    };
    // Read again: storing an attachment takes seconds, and the thread may have
    // changed hands meanwhile.
    let owner = await this.opts.storage.getMode(input.buyerJid);
    if (
      owner === "reply_pending_approval" &&
      (await this.dropOutdatedDraft(input.buyerJid, null))
    ) {
      owner = await this.opts.storage.getMode(input.buyerJid);
    }
    if (owner !== "auto") {
      const cameBack =
        mode === "opted_out" &&
        !this.opts.detectOptOut?.(ownWords);
      this.leaveToAgent(input.buyerJid, [{ ...bubble, afterOptOut: cameBack }]);
      return null;
    }
    if (bubble.providerMessageId) this.queued.add(bubble.providerMessageId);
    return bubble;
  }

  /** Answer one turn: every bubble the buyer sent inside the debounce window. */
  private async respond(
    buyerJid: string,
    bubbles: BuyerBubble[],
    unfinished: Unfinished,
  ): Promise<void> {
    // The thread may have changed hands while the bubbles were waiting. This is
    // ALSO what guarantees exactly one holding ack per escalation window:
    // follow-ups on an escalated or awaiting-approval thread never get here.
    if ((await this.opts.storage.getMode(buyerJid)) !== "auto") {
      this.leaveToAgent(buyerJid, bubbles);
      return;
    }
    // "Gracias" to something the agent wrote themselves needs no robot.
    if (bubbles.every((b) => b.courtesy && b.afterPerson)) return;
    const acknowledged = bubbles.every((b) => b.acknowledged);
    const input = {
      buyerJid,
      buyerName: bubbles.find((b) => b.buyerName)?.buyerName ?? null,
      ownWords: bubbles
        .map((b) => b.ownWords)
        .filter(Boolean)
        .join("\n"),
      text: bubbles.map((b) => b.text).join("\n"),
      // Read receipts cover everything up to the newest bubble.
      providerMessageId: bubbles.at(-1)!.providerMessageId,
    };
    const underCap = bubbles.every((b) => b.underCap);

    // M2: the per-buyer daily AI-reply cap was read when the bubble arrived
    // (before the paid transcription). It gates BEFORE policy.decide so an
    // over-cap buyer never triggers an LLM call (or spends a message credit).

    // AI-11 / B5: a non-text bubble we could NOT turn into text (an image, or a
    // failed/skipped transcription) still escalates — the AI can't answer media,
    // and silently dropping it loses the lead. Transcribed audio is answered like
    // ordinary text.
    // AI-4: never let an LLM/transport failure (429 / timeout / 5xx) drop the
    // buyer's message. A failed decision fails SAFE — escalate to the human so
    // the lead is preserved — and the error is surfaced for observability.
    let decision: PolicyDecision;
    /** Extra line for the agent when this turn ends up escalating. */
    let agentNote: string | null = null;
    unfinished.decided = this.inherited.get(buyerJid);
    this.inherited.delete(buyerJid);
    if (unfinished.decided) {
      decision = unfinished.decided;
    } else if (!underCap) {
      // M2 cap reached: hand off to the human without paying for an LLM turn,
      // mirroring the 0-balance gate's `decision = { kind: 'escalate' }` and
      // its fall-through to the escalation path below.
      decision = { kind: "escalate" };
    } else if (bubbles.some((b) => b.unreadable)) {
      decision = { kind: "escalate" };
    } else {
      try {
        decision = await this.opts.policy.decide({
          buyerJid: input.buyerJid,
          text: input.text,
          ownWords: input.ownWords,
        });
      } catch (err) {
        this.opts.onSideEffectError?.(err);
        decision = { kind: "escalate" };
      }
      if ("settled" in decision && decision.settled) {
        unfinished.decided = decision;
      }
      // Deciding takes seconds. If a human stepped in or the buyer opted out
      // meanwhile, do not talk over them.
      if (
        decision.kind !== "opt_out" &&
        (await this.opts.storage.getMode(buyerJid)) !== "auto"
      ) {
        this.leaveToAgent(buyerJid, bubbles);
        return;
      }
    }

    // The canned fact sheet does not answer the question, and the buyer has just
    // heard from the agent in person.
    if (
      acknowledged &&
      decision.kind === "answer" &&
      decision.aiMeta?.model === "no_model_fallback"
    ) {
      decision = { kind: "escalate", buyerLocale: decision.buyerLocale };
    }

    if (decision.kind === "answer" || decision.kind === "disambiguate") {
      // BILL-1 pre-gate: the AI conversational answer — and the D2 "which
      // property?" disambiguation question — are billable work. Read the message
      // balance INSIDE the per-buyer mutex so two concurrent inbounds can't both
      // pass a 1-credit gate. 0 credits => escalate to the agent instead of
      // auto-replying (promotes the old <=20% warning to a hard 0-gate). Falls
      // through to the escalation branch below.
      if (this.opts.billing) {
        const balance = await this.opts.billing.balance(input.buyerJid);
        if (balance <= 0) {
          await this.notifyAgentNoCreditsThrottled();
          decision = { kind: "escalate" };
        }
      }
    }

    // C3: a photo batch is metered exactly like an AI answer (one credit). Two
    // hard fall-throughs to escalation happen BEFORE any read-receipt / typing
    // side effect so we never send wrong/empty media:
    //   1. 0 credits => escalate (same hard 0-gate as the answer branch).
    //   2. no resolvable public photos for the anchored listing => escalate so
    //      the human can handle it (never send an empty batch).
    // The resolved urls and aiEnhanced flags are captured here so the send branch below doesn't
    // re-resolve them.
    let photos: Array<{ url: string; aiEnhanced: boolean }> = [];
    if (decision.kind === "send_photos") {
      if (this.opts.billing) {
        const balance = await this.opts.billing.balance(input.buyerJid);
        if (balance <= 0) {
          await this.notifyAgentNoCreditsThrottled();
          decision = { kind: "escalate" };
        }
      }
    }
    if (decision.kind === "send_portfolio") {
      // Same money choreography as send_photos: hard 0-balance pre-gate, then
      // ONE credit for the whole reply (card text + up to 3 cover photos).
      // UNLIKE send_photos, an empty photo set does NOT escalate: the card text
      // is the answer, and the photos are the garnish. Dropping a correct
      // inventory answer because a listing has no cover image would recreate the
      // exact "24/7 receptionist" failure this feature exists to fix.
      if (this.opts.billing) {
        const balance = await this.opts.billing.balance(input.buyerJid);
        if (balance <= 0) {
          await this.notifyAgentNoCreditsThrottled();
          decision = { kind: "escalate" };
        }
      }
    }
    if (decision.kind === "send_photos") {
      const mediaCap = this.maxMediaPerTurn();
      const resolved =
        (await this.opts.resolveListingPhotos?.(
          input.buyerJid,
          Math.min(decision.count, mediaCap),
          decision.listingId,
        )) ?? [];
      // Belt AND braces: the demo resolver ignores `count`.
      photos = resolved.slice(0, mediaCap);
      if (photos.length === 0) {
        decision = { kind: "escalate" };
      }
    }

    // WA-a (L45): atomic debit BEFORE the send. The cheap `balance() <= 0`
    // pre-gates above only avoid wasted work when the agent is *clearly* empty;
    // they do NOT close the cross-buyer race, because two DIFFERENT buyers run
    // respond concurrently (the per-buyer mutex keys on buyerJid) and both
    // can read balance=1 and pass. Reserve ONE credit here — inside the DB
    // advisory lock (W0.2) — so exactly one of the racers debits; the loser's
    // reserve returns false and falls through to the SAME escalation branch the
    // 0-balance gate uses (one-time holding notice, opt-out + self-ID still
    // apply). Keyed on the turn's first providerMessageId so a redelivered turn
    // re-reserving the same ref is a no-op (redelivery idempotency). When
    // `reserve` is absent (unit tests / no provider id) we leave `reservedRef`
    // null and `sendMeteredReply` keeps the legacy post-send `spend()` path.
    let reservedRef: string | null = null;
    const turnRef = bubbles[0]!.providerMessageId;
    // PIPE-09: do NOT reserve/spend on `draft` (suggest mode). Draft delivery
    // is agent-facing only; metering happens when the agent approves and the
    // buyer-facing send runs (see reply_pending_approval approval path).
    if (
      this.opts.billing?.reserve &&
      turnRef &&
      !("requiresApproval" in decision && decision.requiresApproval) &&
      (decision.kind === "answer" ||
        decision.kind === "disambiguate" ||
        decision.kind === "send_photos" ||
        decision.kind === "send_portfolio" ||
        decision.kind === "send_video")
    ) {
      const baseRef = `wa-turn:${turnRef}`;
      const ref = this.opts.billing.nextAttemptRef
        ? await this.opts.billing.nextAttemptRef(baseRef)
        : baseRef;
      let reserved = false;
      try {
        reserved = await this.opts.billing.reserve(ref, input.buyerJid);
      } catch (err) {
        // A reserve failure (DB blip) fails SAFE: escalate rather than send an
        // un-metered reply. The error is surfaced for observability.
        this.opts.onSideEffectError?.(err);
        reserved = false;
      }
      if (reserved) {
        reservedRef = ref;
      } else {
        // Reserve returns false on insufficient credits (or redelivery no-op
        // races). Surface the out-of-credits cause once so the agent doesn't
        // only see a flood of unexplained escalations.
        await this.notifyAgentNoCreditsThrottled();
        decision = { kind: "escalate" };
      }
    }

    if (decision.kind === "answer") {
      // BILL-1: meter on a CONFIRMED send only. The billing pre-gate above
      // already escalated on 0 credits, so reaching here means we send + spend.
      // Capture text in a const so the closure doesn't refer to the mutable
      // `decision` let variable (TypeScript can't narrow let variables in closures).
      const answerText = decision.text;
      // Voice, when the workspace opted in. Never on the FIRST AI outbound: that
      // one carries the D4 self-identification and opt-out disclosure, which has
      // to be readable, not spoken. Any failure falls through to text.
      let voiceUrl: string | null = null;
      if (this.opts.synthesizeVoiceReply && this.transport.sendAudio) {
        try {
          const hasPrior =
            (await this.opts.messages?.hasPriorAiOutbound(input.buyerJid)) ??
            false;
          if (hasPrior) {
            const voice = await this.opts.synthesizeVoiceReply({
              buyerJid: input.buyerJid,
              text: answerText,
              buyerLocale: decision.buyerLocale,
            });
            voiceUrl = voice?.url ?? null;
          }
        } catch (err) {
          this.opts.onSideEffectError?.(err);
        }
      }
      const outcome = await this.sendMeteredReply({
        buyerJid: input.buyerJid,
        sourceText: input.text,
        providerMessageId: input.providerMessageId,
        // Record the WORDS either way, so the inbox, the lead timeline and the
        // AI's own history all read the answer as text.
        recordBody: answerText,
        send: voiceUrl
          ? () => this.sendVoiceOrText(input.buyerJid, voiceUrl!, answerText)
          : () => this.sendTextTracked(input.buyerJid, answerText),
        aiMeta: voiceUrl
          ? { ...(decision.aiMeta ?? {}), voice: true }
          : decision.aiMeta,
        reservedRef,
      });
      if (outcome.status !== "failed") {
        // Somebody took the thread while the reply was on its way.
        if (outcome.status === "skipped") this.leaveToAgent(buyerJid, bubbles);
        return;
      }
      decision = { kind: "escalate", buyerLocale: decision.buyerLocale };
    }

    if (decision.kind === "disambiguate") {
      // D2: the agent has >1 active listing and this thread isn't anchored yet,
      // so we ask WHICH property (a numbered list) instead of escalating. Metered
      // exactly like an AI answer — one message credit — via the same confirmed-
      // send choreography. The 0-balance pre-gate above already escalated when
      // there are no credits, so reaching here means we send + charge.
      // D4: when this clarifying question is the FIRST AI outbound (an unanchored
      // multi-listing buyer's first message), prefix the self-ID + opt-out
      // disclosure so even a disambiguation reply identifies as the AI. Never
      // throw — the disclosure check must not block the message.
      let disambigText = decision.text;
      try {
        const hasPrior =
          (await this.opts.messages?.hasPriorAiOutbound(input.buyerJid)) ??
          true;
        if (!hasPrior) {
          const prefixLocale = decision.buyerLocale
            ? chatToCatalogLocale(decision.buyerLocale)
            : await this.conversationLocale(buyerJid, input.ownWords);
          disambigText = `${formatFirstContactPrefix(
            this.opts.agentName ?? "",
            prefixLocale,
            this.opts.aiName ?? null,
            this.opts.noModel,
          )}\n\n${disambigText}`;
        }
      } catch {
        // disclosure check must never block the disambiguation question
      }
      if (decision.requiresApproval) {
        decision = {
          kind: "draft",
          text: disambigText,
          buyerLocale: decision.buyerLocale,
          aiMeta: decision.aiMeta,
          listingId: decision.listingId ?? null,
        };
      } else {
        // One carousel bubble beats one text list. A carousel is a SINGLE provider
        // send carrying up to ten cards, so it costs one Meta service message and
        // never touches the per-turn media budget. Any failure falls back to the
        // text question, which is always correct.
        let cards: CarouselCard[] = [];
        if (this.opts.resolveShortlistCards && this.transport.sendCarousel) {
          try {
            cards = await this.opts.resolveShortlistCards(
              input.buyerJid,
              CAROUSEL_MAX_CARDS,
              decision.buyerLocale,
            );
          } catch (err) {
            this.opts.onSideEffectError?.(err);
            cards = [];
          }
        }
        const useCarousel = cards.length >= CAROUSEL_MIN_CARDS;
        const outcome = await this.sendMeteredReply({
          buyerJid: input.buyerJid,
          sourceText: input.text,
          providerMessageId: input.providerMessageId,
          recordBody: disambigText,
          send: useCarousel
            ? async () => {
                try {
                  return await this.transport.sendCarousel!(
                    input.buyerJid,
                    disambigText,
                    cards,
                  );
                } catch (err) {
                  // A rejected carousel (WABA without the format, malformed card,
                  // provider 4xx) must never cost the buyer the question.
                  this.opts.onSideEffectError?.(err);
                  if (await this.hasOptedOut(buyerJid)) throw err;
                  return this.sendTextTracked(input.buyerJid, disambigText);
                }
              }
            : () => this.sendTextTracked(input.buyerJid, disambigText),
          aiMeta: {
            ...decision.aiMeta,
            ...(useCarousel ? { carousel: cards.length } : {}),
          },
          reservedRef,
        });
        if (outcome.status !== "failed") {
          // Somebody took the thread while the reply was on its way.
          if (outcome.status === "skipped") this.leaveToAgent(buyerJid, bubbles);
          return;
        }
        decision = { kind: "escalate", buyerLocale: decision.buyerLocale };
      }
    }

    // A2: autonomyLevel=suggest — the AI drafted a buyer reply. It goes to the
    // AGENT for approval, not to the buyer. PIPE-09: no message credit until the
    // agent approves and the buyer-facing send completes.
    if (decision.kind === "draft") {
      if (
        await this.parkForApproval(
          buyerJid,
          decision.text,
          {
            kind: "text",
            text: decision.text,
            sentMeta: sentMeta(decision.aiMeta),
            // A visit already booked is booked, whatever they ask about next.
            listingId: decision.settled ? undefined : decision.listingId,
          },
          bubbles,
          unfinished,
        )
      )
        return;
      agentNote = `${SUGGESTED_REPLY[this.opts.agentLocale]} ${decision.text}`;
      decision = { kind: "escalate", buyerLocale: decision.buyerLocale };
    }

    if (decision.kind === "send_photos") {
      // C3: send the resolved listing photos as image messages, metered as ONE
      // message credit for the whole batch. Photos and billing were already
      // resolved/gated above (photos is non-empty here). The caption rides on
      // the FIRST image only; the rest are bare images. The whole loop lives in
      // the send thunk so a throw on ANY image aborts the batch with no charge.
      // D2b: append a localized AI-photo marker to the caption when any photo
      // in the batch is AI-enhanced.
      const captionLocale =
        decision.buyerLocale ?? this.opts.detectLocale?.(input.ownWords);
      const markerLocale = captionLocale
        ? chatToCatalogLocale(captionLocale)
        : this.opts.agentLocale;
      const photoCaption = withPhotoMarker(
        decision.caption,
        photos,
        markerLocale,
      );
      if (decision.requiresApproval) {
        if (
          await this.parkForApproval(
            buyerJid,
            MEDIA_SEND_STRINGS[this.opts.agentLocale].proposePhotos(
              photoCaption,
            ),
            {
              kind: "photos",
              text: decision.caption,
              photoCount: photos.length,
              markerLocale,
              listingId: decision.listingId,
            },
            bubbles,
            unfinished,
          )
        )
          return;
      } else {
        const outcome = await this.sendMeteredReply({
          buyerJid: input.buyerJid,
          sourceText: input.text,
          providerMessageId: input.providerMessageId,
          recordBody: photoCaption || "[photos]",
          send: () => this.sendPhotoBatch(buyerJid, photos, photoCaption),
          aiMeta: decision.aiMeta,
          reservedRef,
        });
        if (outcome.status !== "failed") {
          // Somebody took the thread while the reply was on its way.
          if (outcome.status === "skipped") this.leaveToAgent(buyerJid, bubbles);
          return;
        }
      }
      decision = { kind: "escalate", buyerLocale: decision.buyerLocale };
    }

    if (decision.kind === "send_portfolio") {
      // ONE credit for the whole reply (card text + up to 3 cover photos).
      // Empty photo set still sends the card text — photos are garnish.
      const cards = decision.text;
      const media =
        (await this.opts.resolvePortfolioPhotos?.(
          decision.listingIds,
          decision.buyerLocale,
        )) ?? [];
      const outcome = await this.sendMeteredReply({
        buyerJid: input.buyerJid,
        sourceText: input.text,
        providerMessageId: input.providerMessageId,
        recordBody: cards,
        send: async () => {
          const id = await this.sendTextTracked(input.buyerJid, cards);
          // The answer is out; a photo that fails must not make it look unsent.
          try {
            for (const item of media.slice(0, 3)) {
              if (await this.hasOptedOut(buyerJid)) break;
              await sendThrough(
                this.transport,
                "sendImage",
                input.buyerJid,
                item.url,
                item.caption || undefined,
              );
            }
          } catch (err) {
            this.opts.onSideEffectError?.(err);
          }
          return id;
        },
        aiMeta: decision.aiMeta,
        reservedRef,
      });
      if (outcome.status !== "failed") {
        // Somebody took the thread while the reply was on its way.
        if (outcome.status === "skipped") this.leaveToAgent(buyerJid, bubbles);
        return;
      }
      decision = { kind: "escalate", buyerLocale: decision.buyerLocale };
    }

    if (decision.kind === "send_video") {
      // INVARIANT: send_video is emitted ONLY by DemoConversationPolicy, which
      // is only constructed for a demo agent (isDemo), whose billing is the
      // no-op DemoBilling — so this branch is always $0. That's why it
      // deliberately skips the balance<=0 pre-gate + resolve-before-reserve
      // dance that send_photos needs: there is no billed path to protect. If
      // send_video is ever wired for a real (billed) agent, add those gates
      // here to match send_photos.
      // Demo-only: send the listing's pre-rendered AI video inline, metered as
      // ONE message credit (demo billing is a no-op, so $0). Resolve the actual
      // per-locale video file here; if none is resolvable, or the transport
      // can't send video, fall back to the caption as text (with the link when
      // we have one) so the buyer is never left with a silent dead-end. The
      // whole choreography lives in the send thunk so a throw aborts cleanly.
      const video = await this.opts.resolveListingVideo?.(
        input.buyerJid,
        decision.buyerLocale,
      );
      const canSendInline = Boolean(video?.url && this.transport.sendVideo);
      const caption = decision.caption;
      const outcome = await this.sendMeteredReply({
        buyerJid: input.buyerJid,
        sourceText: input.text,
        providerMessageId: input.providerMessageId,
        recordBody: decision.caption || "[video]",
        send: () => this.sendVideoOrLink(buyerJid, video?.url, caption),
        aiMeta: { ...(decision.aiMeta ?? {}), videoInline: canSendInline },
        reservedRef,
      });
      if (outcome.status !== "failed") {
        // Somebody took the thread while the reply was on its way.
        if (outcome.status === "skipped") this.leaveToAgent(buyerJid, bubbles);
        return;
      }
      decision = { kind: "escalate", buyerLocale: decision.buyerLocale };
    }

    if (decision.kind === "propose_video") {
      // MONEY-PATH: a buyer asked to SEE the listing video. We NEVER auto-send
      // media and NEVER auto-spend a video credit from a buyer chat. Resolve
      // whether a ready video exists; if so, PROPOSE it to the agent via the
      // Wave-1 reply-token approval flow (no charge yet — 1 message credit is
      // spent only on the agent's OK). If none exists, nudge the agent to
      // generate one and escalate the thread.
      const proposeLocale = this.opts.agentLocale;
      const strings = MEDIA_SEND_STRINGS[proposeLocale];
      const video = await this.opts.resolveListingVideo?.(
        input.buyerJid,
        decision.buyerLocale,
        decision.listingId,
      );
      if (video?.url) {
        if (
          await this.parkForApproval(
            buyerJid,
            strings.proposeVideo(decision.listingLabel),
            {
              kind: "video",
              text: decision.caption,
              listingId: decision.listingId,
            },
            bubbles,
            unfinished,
          )
        )
          return;
      } else {
        agentNote = strings.noVideoNudge(
          decision.listingLabel,
          this.opts.appUrl
            ? `${this.opts.appUrl}/${proposeLocale}/app/listings/${decision.listingId}?tab=video`
            : "",
        );
      }
      decision = { kind: "escalate", buyerLocale: decision.buyerLocale };
    }

    if (decision.kind === "opt_out") {
      // Send a single acknowledgement in the detected locale, then mark the
      // thread terminal so future inbounds are dropped. We deliberately do
      // NOT escalate to the agent's personal channel — the buyer wants to
      // be left alone, escalating would be noise.
      await this.completeOptOut(input.buyerJid, decision.ackText, {
        source: "ai_assist",
      });
      return;
    }

    // ── Escalation path (ESC-2/3/4 + WS-4) ──────────────────────────────────
    // A failed send took time too; same rule as after the decision.
    if ((await this.opts.storage.getMode(buyerJid)) !== "auto") {
      this.leaveToAgent(buyerJid, bubbles);
      return;
    }
    // A failed "you're welcome" is not worth anybody's attention.
    if (bubbles.every((b) => b.courtesy)) return;
    const now = this.now();
    const replyToken = generateReplyToken();
    this.newQuestionFor(buyerJid);

    const conversationId =
      (await this.opts.storage.getConversationId(input.buyerJid)) ??
      undefined;
    const escalateReason =
      decision.kind === "escalate" && decision.aiMeta?.escalateReason
        ? String(decision.aiMeta.escalateReason)
        : null;
    const systemNote =
      escalateReason === "no_active_listings"
        ? NO_ACTIVE_LISTING_NOTE[this.opts.agentLocale]
        : agentNote;
    // Best effort: the preference line is a bonus, never a gate. A DB blip
    // must not cost the agent the ping itself.
    let extractedPrefs: EscalationPrefs | null = null;
    if (this.opts.leadPrefsForBuyer) {
      try {
        extractedPrefs = await this.opts.leadPrefsForBuyer(input.buyerJid);
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
    }
    const summary = formatEscalationSummary({
      buyerName: input.buyerName,
      contextLabel: await this.opts.contextLabelForBuyer(input.buyerJid),
      // The resolved text: a voice note quotes its transcript. formatter.ts
      // still handles a bare placeholder when there is none.
      buyerMessage: input.text,
      agentLocale: this.opts.agentLocale,
      agentTimezone: this.opts.agentTimezone ?? null,
      now,
      replyToken,
      conversationId: conversationId ?? null,
      appUrl: this.opts.appUrl ?? null,
      buyerPhone: jidToE164(input.buyerJid),
      extractedPrefs,
      systemNote,
    });
    const email = escalationEmail({
      messages: bubbles,
      agentLocale: this.opts.agentLocale,
      extractedPrefs,
      systemNote,
    });
    // First the thread, while it is this agent's, then the messages about it:
    // what a hand-over finds must match what people were told.
    if (!(await this.advanceMode(buyerJid, "AI_ESCALATED", unfinished))) {
      // A takeover or a STOP just now.
      this.leaveToAgent(buyerJid, bubbles);
      return;
    }
    // ESC-3 fail-safe: setMode armed a token of its own. If this one is taken by
    // another escalated thread, that one still routes the agent's reply.
    try {
      await this.opts.storage.setReplyToken(buyerJid, replyToken);
    } catch (err) {
      if (await this.isTeammates(buyerJid)) throw err;
      this.opts.onSideEffectError?.(err);
    }
    // A2: off-hours deferred escalation. When the decision is tagged
    // offHoursDeferred AND the enqueueDeferredEscalation hook is wired, hold the
    // agent summary until the next business-hour start (deferUntil epoch ms).
    const deferUntil =
      decision.kind === "escalate" && decision.offHoursDeferred
        ? decision.deferUntil
        : undefined;
    // Lets the delivery hours from now find the row below.
    let held: { alertId: string; heldUntil: number } | null = null;
    if (deferUntil && this.opts.enqueueDeferredEscalation) {
      try {
        const alertId = randomUUID();
        await this.opts.enqueueDeferredEscalation(
          {
            userId: this.opts.routerContext.agentUserId,
            summary,
            email,
            conversationId,
            alertId,
            agentLocale: this.opts.agentLocale,
          },
          deferUntil,
        );
        held = { alertId, heldUntil: deferUntil };
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
    }
    const meta = { coversThrough: input.providerMessageId, email, ...held };
    const alert = await this.recordToAgent(buyerJid, summary, meta, unfinished);
    if (!held) {
      // Best effort. A failure (e.g. the personal number is outside WhatsApp's
      // 24h window) must not abort the escalation: the buyer still gets the
      // holding message and the agent sees the thread in the inbox.
      const delivery = await this.deliverToAgent(buyerJid, summary, email);
      await this.settleToAgent(
        buyerJid,
        alert,
        delivery?.messageId ?? null,
        meta,
      );
    }
    try {
      // Reminders count from when the agent gets it.
      await this.opts.storage.setLastEscalatedAt(
        input.buyerJid,
        held ? new Date(held.heldUntil) : now,
      );
    } catch (err) {
      this.opts.onSideEffectError?.(err);
    }

    // ESC-3: always acknowledge the buyer so they aren't left in silence while
    // the AI is muted. This send is
    // reached ONLY on the TRANSITION into escalation: a buyer message arriving
    // while the thread is ALREADY 'escalated' short-circuits at the early-return
    // of respond() (mode==='escalated'), so a repeat escalation never re-acks the buyer
    // — three identical "I'm passing this to {agent}" bubbles would read as spam
    // (2026-06-06 review, A2). `mode` is narrowed to 'auto' here.
    // ESC-3 (bug #4): the holding message is buyer-facing → use the BUYER's
    // language, not the agent's. Prefer the locale the policy detected for this
    // escalation (carried on the decision), else the conversation's.
    const holdingLocale =
      decision.kind === "escalate" && decision.buyerLocale
        ? chatToCatalogLocale(decision.buyerLocale)
        : await this.conversationLocale(buyerJid, input.ownWords);
    const noInventory =
      decision.kind === "escalate" &&
      decision.aiMeta?.escalateReason === "no_active_listings";
    let holdingText = noInventory
      ? formatNoInventoryHoldingMessage(
          this.opts.agentName ?? "",
          holdingLocale,
        )
      : formatHoldingMessage(this.opts.agentName ?? "", holdingLocale);
    // D4: prefix with AI self-identification when this is the first AI outbound
    // of any kind so even threads where the AI only ever escalates carry the
    // disclosure. Never throw — the disclosure check must not block the message.
    try {
      const hasPrior =
        (await this.opts.messages?.hasPriorAiOutbound(input.buyerJid)) ?? true;
      if (!hasPrior) {
        holdingText = `${formatFirstContactPrefix(this.opts.agentName ?? "", holdingLocale, this.opts.aiName ?? null, this.opts.noModel)}\n\n${holdingText}`;
      }
    } catch {
      // disclosure check must never block the holding message
    }
    // The agent already knows; a holding line that cannot be delivered must not
    // stop the lead from being captured below.
    if (!acknowledged) {
      try {
        const holding = await this.sendToBuyer(
          buyerJid,
          "holding",
          {
            text: holdingText,
            direction: "out",
            aiMeta: {
              source: "ai_assist",
              holding: true,
              ...(decision.kind === "escalate" ? (decision.aiMeta ?? {}) : {}),
            },
          },
          () => this.sendTextTracked(buyerJid, holdingText),
        );
        // From here on the thread waits for a person, whoever that is.
        if (holding.sent) {
          unfinished.event = undefined;
          // The queue sends it to whoever has the thread by then.
          if (held) unfinished.alerts = [];
        }
      } catch (err) {
        if (await this.isTeammates(buyerJid)) throw err;
        this.opts.onSideEffectError?.(err);
      }
    }

    await this.fireSideEffect(input.buyerJid, input.text);
  }

  /**
   * The shared metered-send choreography used by both the AI `answer` and the
   * `send_photos` branches of respond. It is a PURE extraction of the code
   * that previously lived inline in each branch — same ordering, same
   * error-handling, same billing idempotency:
   *
   *   read-receipt (AI-5, if providerMessageId; wrapped → onSideEffectError)
   *     → applyJitter (human cadence)
   *     → typing INSIDE try / typing-stop in finally (AI-5; both wrapped)
   *       → pre-send mode re-check (TK-1/IS-5): bail on
   *         paused/taken_over/opted_out/escalated — do not talk over the human
   *       → send() (BILL-1: confirmed-send only; on throw →
   *         onSideEffectError + return 'failed' WITHOUT record/spend, so the
   *         caller can hand the thread to a human)
   *       → recordOutbound(buyerJid, recordBody, 'out')
   *       → billing.spend(outboundId) AFTER the send (idempotent on the
   *         outbound row id; never throws post-send — logged, not un-sent)
   *       → fireSideEffect (onBuyerHandled + usage-warning hook)
   *
   * The billing PRE-gate (balance<=0 → escalate) is intentionally NOT here — it
   * decides escalate-vs-send and must run before decision resolution. Only the
   * post-decision send choreography lives in this helper.
   *
   * WA-a (L45): when the caller has already RESERVED the credit atomically
   * before the send (`input.reservedRef` set), this helper does NOT spend again
   * post-send (the debit already happened); instead it REFUNDS that ref on any
   * path that does not actually send — a closed socket (send throw) or a
   * pre-send mode flip (the agent took over / the thread escalated in the jitter
   * window) — so a reserved-but-unsent turn never leaks a credit.
   */
  private async sendMeteredReply(input: {
    buyerJid: string;
    sourceText: string;
    providerMessageId?: string | null;
    recordBody: string;
    /** Resolves to the provider's message id when the transport reports one. */
    send: () => Promise<string | null | void>;
    aiMeta?: Record<string, unknown>;
    /**
     * WA-a: the per-turn ref already debited by the caller's atomic reserve.
     * When set, post-send `spend()` is skipped and the ref is REFUNDED if the
     * send is aborted (mode flip) or fails. Null/undefined → legacy post-send
     * `spend(outboundId)` path.
     */
    reservedRef?: string | null;
    /** Runs as soon as the buyer has the message, before the slow bookkeeping. */
    onSent?: () => Promise<void>;
  }): Promise<SendOutcome> {
    await applyJitter(this.opts.jitter);

    // Re-read durable conversation entitlement after jitter. A subscription
    // can be canceled while a reserved reply is waiting; denial must refund
    // that exact reservation once and perform zero provider/recording work.
    if (!(await this.hasFinalSendAccess(input.buyerJid))) {
      await this.refundReserved(input.reservedRef, input.buyerJid);
      return { status: "skipped" };
    }
    try {
      // AI-5: acknowledge receipt only after the final entitlement barrier.
      // This keeps a canceled account from making even cosmetic provider calls.
      if (input.providerMessageId) {
        try {
          await this.transport.sendRead?.(
            input.buyerJid,
            input.providerMessageId,
          );
        } catch (err) {
          this.opts.onSideEffectError?.(err);
        }
      }
      // AI-5: show 'composing' while we (would) be typing. This lives INSIDE the
      // try so the finally's typing-stop cleanup always runs, and is itself
      // wrapped → onSideEffectError: a transient sendPresenceUpdate failure must
      // not throw before the send and drop the buyer's reply.
      try {
        await this.transport.sendTyping?.(input.buyerJid);
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
      // TK-1 / IS-5: re-read mode immediately before sending. The LLM call +
      // human-cadence jitter open a multi-second window in which the agent may
      // have taken over (web app or /take) or the thread may have escalated
      // (ESC-3). Honour it — do not talk over the human. The inbound is already
      // persisted above, so nothing is lost.
      //
      // BILL-1: meter on a CONFIRMED send only. If the send throws (429 / closed
      // socket) we never debit and the failure is surfaced — the buyer message
      // is already persisted, so it can be retried/escalated safely. For a photo
      // batch the loop lives inside the send thunk, so a throw on any image
      // aborts the whole batch here WITHOUT record/spend.
      let outboundId: string | null = null;
      try {
        const reply = await this.sendToBuyer(
          input.buyerJid,
          "reply",
          {
            text: input.recordBody,
            direction: "out",
            aiMeta: {
              source: "ai_assist",
              ...(input.providerMessageId
                ? { coversThrough: input.providerMessageId }
                : {}),
              ...(input.aiMeta ?? {}),
            },
          },
          input.send,
        );
        if (!reply.sent) {
          // WA-a: we reserved a credit but are NOT sending — refund it so the
          // reserved-but-unsent turn doesn't leak a credit.
          await this.refundReserved(input.reservedRef, input.buyerJid);
          return { status: "skipped" };
        }
        outboundId = reply.messageId;
      } catch (err) {
        this.opts.onSideEffectError?.(err);
        // WA-a: refund the pre-send reservation on a failed send so a closed
        // socket never leaks a credit (legacy path never spent, so no-op there).
        await this.refundReserved(input.reservedRef, input.buyerJid);
        return { status: "failed", error: err };
      }
      try {
        await input.onSent?.();
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
      // Spend AFTER the send. Idempotent on the outbound row id, so a redelivery
      // can't double-charge. Never throw post-send — the message already went
      // out; a billing failure is logged, not un-sent.
      // WA-a: when the credit was already RESERVED atomically before the send,
      // the debit happened up front — do NOT spend again here. Confirm the
      // durable credit_operations row so reclaim never refunds a delivered turn.
      if (this.opts.billing && outboundId && !input.reservedRef) {
        try {
          await this.opts.billing.spend(outboundId, input.buyerJid);
        } catch (err) {
          this.opts.onSideEffectError?.(err);
        }
      }
      if (input.reservedRef && this.opts.billing?.confirm) {
        try {
          await this.opts.billing.confirm(input.reservedRef, input.buyerJid);
        } catch (err) {
          this.opts.onSideEffectError?.(err);
        }
      }
      await this.fireSideEffect(input.buyerJid, input.sourceText);
      return { status: "sent" };
    } finally {
      // AI-5: always clear the typing indicator, even on the early return, so
      // the buyer's chat never gets stuck showing 'typing…'. Never rethrow here
      // — that would mask the real control-flow result.
      try {
        await this.transport.sendTypingStop?.(input.buyerJid);
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
    }
  }

  /**
   * WA-a (L45): give back a credit that was atomically reserved before a send
   * which then did not happen (closed socket / mid-jitter mode flip). No-op when
   * no ref was reserved or when the billing adapter exposes no refund. Never
   * throws — a refund failure is surfaced for observability, not propagated.
   */
  private async refundReserved(
    reservedRef: string | null | undefined,
    buyerJid: string,
  ): Promise<void> {
    if (!reservedRef || !this.opts.billing?.refund) return;
    try {
      await this.opts.billing.refund(reservedRef, buyerJid);
    } catch (err) {
      this.opts.onSideEffectError?.(err);
    }
  }

  private async hasFinalSendAccess(buyerJid: string): Promise<boolean> {
    if (!this.opts.billing?.authorizeSend) return true;
    try {
      await this.opts.billing.authorizeSend(buyerJid);
      return true;
    } catch (err) {
      this.opts.onSideEffectError?.(err);
      return false;
    }
  }

  /**
   * The one door to a buyer: every decision to write is seconds old by the time
   * it gets here, so who owns the thread is read again. Then the row is stored,
   * which fails once a teammate has the thread, and only then the message goes
   * out: whoever gets the thread meanwhile sees the question as answered.
   */
  private async sendToBuyer(
    buyerJid: string,
    what: keyof typeof MAY_SEND,
    row: {
      text: string;
      direction: RecordedOutboundDirection;
      aiMeta: Record<string, unknown>;
    },
    /** Resolves to the provider's message id when the transport reports one. */
    send: () => Promise<string | null | void>,
  ): Promise<{ sent: true; messageId: string | null } | { sent: false }> {
    const mode = await this.opts.storage.getMode(buyerJid);
    const allowed: ConversationMode[] = MAY_SEND[what];
    if (!allowed.includes(mode)) return { sent: false };
    const messageId =
      (await this.opts.messages?.recordOutbound(
        buyerJid,
        row.text,
        row.direction,
        row.aiMeta,
      )) ?? null;
    let providerMessageId: string | null;
    try {
      providerMessageId = (await send()) ?? null;
    } catch (err) {
      if (messageId) await this.opts.messages?.discardOutbound?.(messageId);
      throw err;
    }
    if (messageId && providerMessageId) {
      // It is out; a missing id must not make it look unsent.
      await this.opts.messages
        ?.settleOutbound?.(messageId, providerMessageId)
        .catch((err: unknown) => this.opts.onSideEffectError?.(err));
    }
    return { sent: true, messageId };
  }

  /** For the later parts of a message that goes out in several sends. */
  private hasOptedOut(buyerJid: string): Promise<boolean> {
    return this.opts.storage.isOptedOut(buyerJid);
  }

  private async isTeammates(buyerJid: string): Promise<boolean> {
    return (await this.opts.engineHolding?.({ buyerJid })) != null;
  }

  /**
   * Ask the agent to approve something before the buyer sees it. Parks `draft`
   * on the thread and returns true. Returns false when the agent cannot answer
   * here (no separate personal number) or the message did not go out: the caller
   * then escalates, because a draft nobody saw would silence the thread.
   */
  private async parkForApproval(
    buyerJid: string,
    question: string,
    draft: PendingDraft,
    about: BuyerBubble[],
    unfinished: Unfinished,
  ): Promise<boolean> {
    if (!this.opts.escalateViaWhatsApp) return false;
    const token = generateReplyToken();
    const agentMsg = `[#${token}] ${question}\n\n${APPROVAL_HINT[this.opts.agentLocale]}`;
    const { storage } = this.opts;
    if (!(await this.advanceMode(buyerJid, "AI_DRAFTED", unfinished))) {
      return false;
    }
    await storage.setReplyToken(buyerJid, token);
    const parked = encodePendingDraft(draft);
    await storage.setPendingDraft(buyerJid, parked);
    this.newQuestionFor(buyerJid);
    const { agentLocale } = this.opts;
    const meta = {
      proposal: true as const,
      coversThrough: about.at(-1)!.providerMessageId,
      email: escalationEmail({
        messages: about,
        agentLocale,
        systemNote:
          draft.kind === "text" ? `${SUGGESTED_REPLY[agentLocale]} ${question}` : null,
      }),
    };
    const alert = await this.recordToAgent(buyerJid, agentMsg, meta, unfinished);
    let messageId: string | null;
    try {
      messageId = await this.sendTextTracked(
        this.opts.routerContext.agentPersonalJid,
        agentMsg,
      );
    } catch (err) {
      this.opts.onSideEffectError?.(err);
      if (alert) await this.opts.messages?.discardOutbound?.(alert);
      unfinished.alerts = [];
      await storage.claimPendingDraft(buyerJid, parked);
      if ((await storage.getMode(buyerJid)) === "reply_pending_approval") {
        await storage.setMode(buyerJid, "auto");
      }
      unfinished.event = undefined;
      return false;
    }
    await this.settleToAgent(buyerJid, alert, messageId, meta);
    // An "OK" that quotes an older proposal must not send this one.
    if (await storage.claimPendingDraft(buyerJid, parked)) {
      await storage.setPendingDraft(
        buyerJid,
        encodePendingDraft({ ...draft, proposalId: messageId }),
      );
    }
    // The lead exists from the buyer's message on, not from the agent's OK.
    await this.fireSideEffect(buyerJid, question);
    return true;
  }

  /**
   * The agent said OK: send the parked text, photos or video to the buyer,
   * metered as ONE message credit (a video was paid for at render time). The
   * draft is taken off the thread first, so a second OK finds nothing to send,
   * and put back when the buyer did not get it, so the agent can retry.
   */
  private async sendApproved(
    target: CommandTarget,
    stored: string,
    unfinished: Unfinished,
  ): Promise<void> {
    const { buyerJid } = target.thread;
    if (await this.dropOutdatedDraft(buyerJid, target)) return;
    if (!(await this.opts.storage.claimPendingDraft(buyerJid, stored))) {
      await this.sendNoPendingNote();
      return;
    }
    unfinished.draft = stored;
    let sent = false;
    let open: BuyerBubble[] = [];
    try {
      sent = await this.sendClaimedDraft(
        buyerJid,
        decodePendingDraft(stored),
        async () => {
          open = await this.takeOpen(buyerJid);
        },
        unfinished,
      );
    } finally {
      if (!sent) await this.restoreDraft(buyerJid, stored);
    }
    if (!sent) return;
    await this.confirmRecipient(target);
    this.noteHandled(target.thread);
    await this.answerOpen(buyerJid, open);
  }

  /**
   * A draft about one listing says nothing true in a chat about another, so it is
   * dropped and the agent told. When the buyer moves on, the AI goes on with what
   * they ask now; when only the OK finds out, the agent answers. True if dropped.
   */
  private async dropOutdatedDraft(
    buyerJid: string,
    approved: CommandTarget | null,
  ): Promise<boolean> {
    const { storage } = this.opts;
    const stored = await storage.getPendingDraft(buyerJid);
    if (!stored || !this.opts.threadListing) return false;
    const { listingId } = decodePendingDraft(stored);
    if (
      listingId === undefined ||
      listingId === (await this.opts.threadListing(buyerJid)) ||
      !(await storage.claimPendingDraft(buyerJid, stored))
    ) {
      return false;
    }
    const strings = AGENT_NOTICES[this.opts.agentLocale];
    const who = this.callBuyer(buyerJid);
    if (approved) {
      await storage.setMode(buyerJid, "escalated");
      const code = `[#${await this.ensureReplyToken(buyerJid)}]`;
      await this.tellAgent(strings.draftOutdated(who, code));
    } else {
      await this.advanceMode(buyerJid, "AGENT_APPROVED");
      await this.tellAgent(strings.draftDropped(who)).catch((err: unknown) =>
        this.opts.onSideEffectError?.(err),
      );
    }
    return true;
  }

  /** Put a claimed draft back, unless the thread has moved on meanwhile. */
  private async restoreDraft(buyerJid: string, stored: string): Promise<void> {
    const mode = await this.opts.storage.getMode(buyerJid);
    if (mode === "reply_pending_approval") {
      await this.opts.storage.setPendingDraft(buyerJid, stored);
    }
  }

  /** True when the buyer received it. Tells the agent when it did not go out. */
  private async sendClaimedDraft(
    buyerJid: string,
    draft: PendingDraft,
    onBackToAi: () => Promise<void>,
    unfinished: Unfinished,
  ): Promise<boolean> {
    let recordBody = draft.text;
    let send: () => Promise<string | null | void> = () =>
      this.sendTextTracked(buyerJid, draft.text);
    let aiMeta: Record<string, unknown> = {
      approvedDraft: true,
      afterAlert: true,
      ...draft.sentMeta,
    };
    if (draft.kind === "video") {
      // Re-resolve at OK time (undefined locale → any ready video). The caption
      // was already localized at propose time.
      const video = await this.opts.resolveListingVideo?.(
        buyerJid,
        undefined,
        draft.listingId,
      );
      recordBody = draft.text || "[video]";
      send = () => this.sendVideoOrLink(buyerJid, video?.url, draft.text);
      aiMeta = {
        videoApproved: true,
        afterAlert: true,
        videoInline: Boolean(video?.url && this.transport.sendVideo),
      };
    } else if (draft.kind === "photos") {
      const count = Math.min(
        draft.photoCount ?? this.maxMediaPerTurn(),
        this.maxMediaPerTurn(),
      );
      const photos = (
        (await this.opts.resolveListingPhotos?.(
          buyerJid,
          count,
          draft.listingId,
        )) ?? []
      ).slice(0, count);
      // Decided again: the photos may have changed since the agent was asked.
      const caption = withPhotoMarker(draft.text, photos, draft.markerLocale);
      recordBody = caption || "[photos]";
      send = async () => {
        if (photos.length === 0) throw new Error("listing has no public photos");
        return this.sendPhotoBatch(buyerJid, photos, caption);
      };
    }

    let reservedRef: string | null = null;
    if (this.opts.billing) {
      if ((await this.opts.billing.balance(buyerJid)) <= 0) {
        await this.notifyAgentNoCredits();
        return false;
      }
      if (this.opts.billing.reserve) {
        const token = await this.opts.storage.getReplyToken(buyerJid);
        const baseRef = `wa-approved:${this.opts.routerContext.agentUserId}:${buyerJid}:${token ?? "na"}`;
        const ref = this.opts.billing.nextAttemptRef
          ? await this.opts.billing.nextAttemptRef(baseRef)
          : baseRef;
        let reserved = false;
        try {
          reserved = await this.opts.billing.reserve(ref, buyerJid);
        } catch (err) {
          this.opts.onSideEffectError?.(err);
        }
        if (!reserved) {
          // Lost the last-credit race (another buyer's OK debited it first).
          await this.notifyAgentNoCredits();
          return false;
        }
        reservedRef = ref;
      }
    }

    const outcome = await this.sendMeteredReply({
      buyerJid,
      sourceText: recordBody,
      recordBody,
      send,
      aiMeta,
      reservedRef,
      // Before anything slow: the buyer may answer right away, and that answer
      // must find the AI on duty.
      onSent: async () => {
        unfinished.draft = undefined;
        unfinished.event = "AGENT_APPROVED";
        if (await this.advanceMode(buyerJid, "AGENT_APPROVED")) {
          await onBackToAi();
        }
      },
    });
    if (outcome.status === "failed") {
      await this.notifyAgentNotDelivered(outcome.error);
    } else if (outcome.status === "skipped") {
      const strings = AGENT_NOTICES[this.opts.agentLocale];
      await this.tellAgent(
        (await this.hasOptedOut(buyerJid))
          ? strings.optedOut
          : strings.notDelivered,
      );
    }
    return outcome.status === "sent";
  }

  private maxMediaPerTurn(): number {
    return Math.max(
      1,
      this.opts.maxBuyerMediaPerTurn ?? DEFAULT_MAX_BUYER_MEDIA_PER_TURN,
    );
  }

  /** Send text and return the provider's message id, when it reports one. */
  private async sendTextTracked(
    jid: string,
    text: string,
  ): Promise<string | null> {
    return (await sendThrough(this.transport, "sendTextTracked", jid, text))
      .providerMessageId;
  }

  /** As a voice note, or as text on a channel without them. */
  private async sendVoiceOrText(
    jid: string,
    url: string,
    text: string,
  ): Promise<string | null> {
    try {
      return (await sendThrough(this.transport, "sendAudioTracked", jid, url))
        .providerMessageId;
    } catch (err) {
      if (!(err instanceof UnsupportedSendError)) throw err;
      return this.sendTextTracked(jid, text);
    }
  }

  /** The caption rides on the first image. Returns that image's provider id. */
  private async sendPhotoBatch(
    buyerJid: string,
    photos: Array<{ url: string }>,
    caption: string,
  ): Promise<string | null> {
    let firstId: string | null = null;
    for (const [i, photo] of photos.entries()) {
      if (i > 0 && (await this.hasOptedOut(buyerJid))) break;
      const text = i === 0 ? caption || undefined : undefined;
      try {
        const receipt = await sendThrough(
          this.transport,
          "sendImageTracked",
          buyerJid,
          photo.url,
          text,
        );
        if (i === 0) firstId = receipt.providerMessageId;
      } catch (err) {
        if (i === 0) throw err;
        // They have the caption and a photo. Failing now would send them twice.
        this.opts.onSideEffectError?.(err);
        break;
      }
    }
    return firstId;
  }

  /** Inline when the transport can, else the link, else the caption alone:
   *  the buyer is never left with a silent dead end. */
  private async sendVideoOrLink(
    buyerJid: string,
    url: string | undefined,
    caption: string,
  ): Promise<string | null> {
    if (url) {
      try {
        await sendThrough(
          this.transport,
          "sendVideo",
          buyerJid,
          url,
          caption || undefined,
        );
        return null;
      } catch (err) {
        if (!(err instanceof UnsupportedSendError)) throw err;
      }
    }
    return this.sendTextTracked(
      buyerJid,
      [caption, url].filter(Boolean).join("\n\n"),
    );
  }

  /**
   * Keep what the agent is about to be sent about a buyer. Fails once a teammate
   * has the thread. Returns the row, for `settleToAgent`.
   */
  private async recordToAgent(
    buyerJid: string,
    text: string,
    meta: AgentAlertMeta,
    unfinished: Unfinished,
  ): Promise<string | null> {
    try {
      const id =
        (await this.opts.messages?.recordOutbound(
          buyerJid,
          text,
          "escalation_out",
          { ...meta },
        )) ?? null;
      if (id) unfinished.alerts = [id];
      return id;
    } catch (err) {
      if (await this.isTeammates(buyerJid)) throw err;
      this.opts.onSideEffectError?.(err);
      return null;
    }
  }

  /**
   * It went out, with this provider id: quoting that message is one of the ways
   * the agent picks the thread to answer.
   */
  private async settleToAgent(
    buyerJid: string,
    messageId: string | null,
    providerMessageId: string | null,
    meta: AgentAlertMeta,
  ): Promise<void> {
    try {
      const thread =
        (await this.opts.storage.getConversationId(buyerJid)) ?? buyerJid;
      this.recentThreads.set(thread, this.now().getTime());
      if (!providerMessageId) return;
      if (messageId) {
        await this.opts.messages?.settleOutbound?.(messageId, providerMessageId);
      }
      await this.opts.storage.recordEscalationMessageId(
        buyerJid,
        providerMessageId,
        meta.proposal ? providerMessageId : (meta.proposalId ?? null),
      );
    } catch (err) {
      this.opts.onSideEffectError?.(err);
    }
  }

  /** Tell the agent (command channel) auto-replies are paused for lack of
   *  message credits. Best-effort; no-ops when personal JID is missing. */
  private async notifyAgentNoCredits(): Promise<void> {
    const jid = this.opts.routerContext.agentPersonalJid;
    if (!jid) return;
    try {
      await this.transport.sendText(
        jid,
        MEDIA_SEND_STRINGS[this.opts.agentLocale].noCredits,
      );
    } catch (err) {
      this.opts.onSideEffectError?.(err);
    }
  }

  /** Same as notifyAgentNoCredits but at most once per TTL (see field docs). */
  private async notifyAgentNoCreditsThrottled(): Promise<void> {
    const now = Date.now();
    if (
      now - this.lastOutOfCreditsNotifyAt <
      Engine.OUT_OF_CREDITS_NOTIFY_TTL_MS
    ) {
      return;
    }
    this.lastOutOfCreditsNotifyAt = now;
    await this.notifyAgentNoCredits();
  }

  private async fireSideEffect(buyerJid: string, text: string): Promise<void> {
    const hook = this.opts.onBuyerHandled;
    if (hook) {
      try {
        await hook({ buyerJid, text });
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
    }
    // Fire the 80% usage warning check after each buyer message.
    if (this.opts.usageWarning) {
      try {
        await this.opts.usageWarning.checkAndWarn(buyerJid);
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
    }
  }


  private async handleClassifiedCommand(classified: {
    text: string;
    quotedMessageId: string | null;
    nonTextKind: string | null;
    media: InboundMedia | null;
    providerTranscript: string | null;
  }): Promise<void> {
    if (classified.nonTextKind !== "audio") {
      const attachment = classified.nonTextKind !== null;
      if (!attachment || !isMediaPlaceholder(classified.text)) {
        await this.handleCommand(classified.text, classified.quotedMessageId, false);
      }
      if (attachment) {
        await this.tellAgent(AGENT_NOTICES[this.opts.agentLocale].fileNotSent);
      }
      return;
    }
    // The agent dictated. Prefer the transcript the provider already shipped;
    // only pay for one when it did not. A voice note we cannot turn into text is
    // dropped with a nudge rather than guessed at.
    let text = classified.providerTranscript?.trim() ?? "";
    if (!text && classified.media && this.opts.processInboundMedia) {
      try {
        const out = await this.opts.processInboundMedia(classified.media, {
          userId: this.opts.routerContext.agentUserId,
          mode: "command",
          transcribe: true,
          describe: false,
          complianceOnly: false,
        });
        text = out.transcript?.trim() ?? "";
      } catch (err) {
        this.opts.onSideEffectError?.(err);
      }
    }
    if (!text) {
      await this.sendClarifyingNudge();
      return;
    }
    await this.handleCommand(text, classified.quotedMessageId, true);
  }

  private async handleCommand(
    rawText: string,
    quotedMessageId: string | null = null,
    dictated = false,
  ): Promise<void> {
    const { text, code, thread: coded } = await this.readCode(rawText);
    const quoted = quotedMessageId
      ? await this.opts.storage.resolveByMessageId(quotedMessageId)
      : null;
    // What quotes a buyer's alert or carries its token is about that buyer,
    // never about how a viewing went.
    if (this.opts.interceptCommand && quoted === null && code === null) {
      const answer = await this.opts.interceptCommand({
        text,
        quotedMessageId,
        locale: this.opts.agentLocale,
        isBuyerWaiting: async () =>
          (await this.opts.storage.listByMode("reply_pending_approval"))
            .length > 0 ||
          (await this.opts.storage.listByMode("escalated")).length > 0,
      });
      if (answer !== null) {
        await this.tellAgent(answer);
        return;
      }
    }
    const parsed = parseAgentReply(text);
    // Speech is how agents take notes, not how they compose a message to a
    // customer. A dictation that is not an exact command phrase is a NOTE, so a
    // muttered observation can never be relayed to the buyer by accident.
    const intent =
      dictated && parsed.kind === "relay"
        ? { kind: "note" as const, text: parsed.text }
        : parsed;

    // Lead availability is agent-scoped (not buyer-scoped): handle it without
    // resolving a buyer thread, so /away works even with no open escalations.
    if (intent.kind === "available" || intent.kind === "unavailable") {
      await this.handleAvailabilityIntent(intent.kind === "available");
      return;
    }
    // H8 / 5.2: /help is also agent-scoped — a first agent probing the command
    // line must get a usage summary even with zero open escalations (the old
    // `case "help": return` path was silence, indistinguishable from a break).
    if (intent.kind === "help") {
      await this.handleHelpCommand();
      return;
    }

    if (intent.kind in THREAD_COMMANDS) {
      await this.handleThreadCommand(
        intent.kind as ThreadCommand,
        coded ?? quoted,
        // A code or a quote we cannot place is never a guess.
        code !== null || quotedMessageId !== null,
      );
      return;
    }

    if (intent.kind === "relay" && intent.text.length === 0) {
      await this.sendClarifyingNudge();
      return;
    }
    const target = await this.resolveCommandTarget(
      code ? coded : quoted,
      code !== null || quotedMessageId !== null,
      intent.kind === "relay" && isApprovalReply(intent.text),
    );
    if (!target) return; // the agent was already told why
    await this.inCommandThread(target.thread, (unfinished) =>
      this.handleBuyerCommand(intent, quoted, target, unfinished),
    );
  }

  /**
   * The thread the agent names by its code, and their message without it. A code
   * that is nobody's still counts as one: the message was meant for somebody.
   */
  private async readCode(
    rawText: string,
  ): Promise<{ text: string; code: string | null; thread: ThreadRef | null }> {
    const text = normalizeCommandCode(rawText);
    const codes = await Promise.all(
      findCodes(text).map(async (found) => ({
        ...found,
        thread: await this.opts.storage.resolveByToken(found.code),
      })),
    );
    const known = codes.filter((c) => c.thread);
    const named =
      known[0] ??
      codes.find((c) => c.explicit) ??
      codes.find((c) => {
        // "OK #A3F", "yo me encargo #A3F"
        const intent = parseAgentReply(withoutCodes(text, [c]));
        return intent.kind === "relay"
          ? isApprovalReply(intent.text)
          : intent.kind !== "note";
      });
    if (!named) return { text, code: null, thread: null };
    const several = known.some(
      (c) => c.thread!.conversationId !== named.thread!.conversationId,
    );
    return {
      text: withoutCodes(
        text,
        codes.filter((c) => c === named || c.thread || text[c.start] === "["),
      ),
      code: named.code,
      thread: several ? null : named.thread,
    };
  }

  /**
   * What the agent asks for about one buyer. If the thread goes to a teammate on
   * the way, the teammate's engine closes what was left open.
   */
  private inCommandThread(
    thread: ThreadRef,
    work: (unfinished: Unfinished) => Promise<void>,
  ): Promise<void> {
    return this.inThreadOf(thread, async () => {
      const unfinished: Unfinished = { alerts: [] };
      try {
        await work(unfinished);
      } finally {
        await this.passedOn(thread.buyerJid, unfinished).catch((err: unknown) =>
          this.opts.onSideEffectError?.(err),
        );
      }
    });
  }

  private async handleBuyerCommand(
    intent: ReturnType<typeof parseAgentReply>,
    quoted: QuotedAlert | null,
    target: CommandTarget,
    unfinished: Unfinished,
  ): Promise<void> {
    const { buyerJid } = target.thread;
    const mode = await this.opts.storage.getMode(buyerJid);

    switch (intent.kind) {
      case "relay": {
        // A2: draft-to-approve intercept. If the thread is parked awaiting
        // agent approval and the agent sent a bare approval word (OK / dale /
        // sí / yes / listo / etc.), send the stored AI draft to the buyer and
        // advance to 'auto'. Any other text = manual override: the normal relay
        // path below replaces the draft, records 'agent_reply_in' and advances
        // to 'auto' via AGENT_RELAYED.
        const draft =
          mode === "reply_pending_approval"
            ? await this.opts.storage.getPendingDraft(buyerJid)
            : null;
        const strings = AGENT_NOTICES[this.opts.agentLocale];
        if (isWebPeerJid(buyerJid)) {
          await this.tellAgent(strings.webOnly(await this.describeBuyer(buyerJid)));
          return;
        }
        if (mode === "opted_out") {
          await this.tellAgent(strings.optedOut);
          return;
        }
        if (isApprovalReply(intent.text)) {
          if (draft) {
            // Quoting an older proposal approves that one, which is gone, and
            // not whatever is waiting now.
            const proposalId = decodePendingDraft(draft).proposalId;
            if (!quoted || !proposalId || proposalId === quoted.proposalId) {
              await this.sendApproved(target, draft, unfinished);
              return;
            }
          }
          // The buyer only ever gets a bare "OK" as the answer to a question
          // passed on to the agent. Anywhere else it is about a draft that was
          // already handled.
          if (
            draft ||
            quoted?.proposalId ||
            (mode !== "escalated" && isBareApproval(intent.text))
          ) {
            await this.sendNoPendingNote();
            return;
          }
        }
        // Phase 7 (Gap B): translate the agent's plain-language reply into the
        // buyer's detected locale before relaying. The translator is fail-safe
        // (returns the original text on any LLM error, with translationFailed
        // set) and a near no-op when the agent already wrote in the buyer's
        // language. When no translator is wired (unit tests), the text is
        // relayed verbatim.
        let relayText = intent.text;
        let translationFailed = false;
        // The agent's own words replace the draft: from here on an "OK" must
        // not send it too.
        const replaced =
          draft !== null &&
          (await this.opts.storage.claimPendingDraft(buyerJid, draft));
        if (replaced) unfinished.draft = draft;
        if (this.opts.translateRelay) {
          try {
            const translated = normalizeRelayResult(
              await this.opts.translateRelay({
                buyerJid,
                agentReply: intent.text,
              }),
            );
            relayText = translated.text;
            translationFailed = translated.translationFailed;
          } catch (err) {
            // Belt-and-suspenders — the translator is meant to be fail-safe,
            // but a thrown error must never drop the agent's reply.
            this.opts.onSideEffectError?.(err);
            relayText = intent.text;
            translationFailed = true;
          }
        }
        // Gap J: optionally sign the relay with the agent's display name so the
        // buyer sees the agent — not a generic brand — speaking on the thread.
        relayText = this.signRelay(relayText);
        // Apply the SAME human-cadence jitter AI replies use so a relayed
        // message doesn't land suspiciously instantly after the buyer's note.
        await applyJitter(this.opts.jitter);
        let sent = false;
        try {
          if (!(await this.hasFinalSendAccess(buyerJid))) {
            await this.tellAgent(strings.notDelivered);
            return;
          }
          // TK-8: an agent relay from their personal phone is NOT an AI answer.
          // Record it as 'agent_reply_in' so the history loader
          // (conversation-lookup-drizzle.ts) shows it to the AI as the agent's,
          // instead of replaying it as the bot's own line. We record the
          // TRANSLATED text — that's what the buyer actually received. H8/5.2:
          // when translation failed we flag the row so the inbox can surface it.
          const relay = await this.sendToBuyer(
            buyerJid,
            "relay",
            {
              text: relayText,
              direction: "agent_reply_in",
              aiMeta: {
                ...(translationFailed ? { translationFailed: true } : {}),
                afterAlert: true,
              },
            },
            () => this.sendTextTracked(buyerJid, relayText),
          );
          if (!relay.sent) {
            await this.tellAgent(strings.optedOut);
            return;
          }
          sent = true;
          unfinished.draft = undefined;
          unfinished.event = "AGENT_RELAYED";
        } catch (err) {
          this.opts.onSideEffectError?.(err);
          await this.notifyAgentNotDelivered(err);
          return;
        } finally {
          // The thread stays as it was (draft included) so the agent can retry.
          if (!sent && replaced) await this.restoreDraft(buyerJid, draft!);
        }
        // Before the bookkeeping: the buyer may answer right away.
        const backToAi = await this.advanceMode(buyerJid, "AGENT_RELAYED");
        const open = backToAi ? await this.takeOpen(buyerJid, true) : [];
        if (translationFailed) {
          await this.notifyAgentTranslationFailed();
        }
        await this.confirmRecipient(target);
        this.noteHandled(target.thread);
        if (backToAi) {
          await this.answerOpen(buyerJid, open);
        } else {
          // Their notice is settled; whatever it did not mention needs another.
          this.newQuestionFor(buyerJid);
          await this.forwardFollowUp(buyerJid, []);
        }
        return;
      }
      case "note": {
        const saved =
          (await this.opts.appendAgentNote?.(buyerJid, intent.text)) ?? false;
        const strings = MEDIA_SEND_STRINGS[this.opts.agentLocale];
        await this.transport.sendText(
          this.opts.routerContext.agentPersonalJid,
          saved ? strings.noteSaved(intent.text) : strings.noteNoLead,
        );
        if (saved) await this.confirmRecipient(target);
        return;
      }
      // Every other command is handled above (before buyer resolution).
    }
  }

  /** /take, /handback, /pause, /resume: always answered, whatever happened. */
  private async handleThreadCommand(
    kind: ThreadCommand,
    named: ThreadRef | null,
    /** The agent said which one, even if we cannot place it. */
    pointed: boolean,
  ): Promise<void> {
    const command = THREAD_COMMANDS[kind];
    const replies = THREAD_COMMAND_REPLIES[this.opts.agentLocale];
    let thread = named;
    if (!thread) {
      const candidates: ThreadRef[] = [];
      for (const mode of command.appliesTo) {
        candidates.push(...(await this.opts.storage.listByMode(mode)));
      }
      if (candidates.length === 0) {
        await this.tellAgent(
          command.appliesTo.includes("escalated")
            ? replies.noneWaiting
            : replies.noneOff,
        );
        return;
      }
      // Right after another buyer the command may still be about that one.
      const justHandled = this.justHandledOther(candidates);
      if (justHandled) candidates.unshift(justHandled);
      if (candidates.length > 1 || pointed) {
        await this.askWhichBuyer(
          replies.pickOne,
          candidates,
          `${command.slash} `,
        );
        return;
      }
      thread = candidates[0]!;
    }

    const target = thread;
    await this.inCommandThread(target, () =>
      this.applyThreadCommand(command, target),
    );
  }

  private async applyThreadCommand(
    command: (typeof THREAD_COMMANDS)[ThreadCommand],
    thread: ThreadRef,
  ): Promise<void> {
    const { buyerJid } = thread;
    const replies = THREAD_COMMAND_REPLIES[this.opts.agentLocale];
    const open = (await this.advanceMode(buyerJid, command.event))
      ? await this.takeOpen(buyerJid)
      : [];
    this.noteHandled(thread);
    const buyer = await this.describeBuyer(buyerJid);
    switch (await this.opts.storage.getMode(buyerJid)) {
      case "taken_over":
      case "paused":
        await this.tellAgent(replies.aiOff(buyer));
        return;
      case "auto":
        try {
          await this.tellAgent(replies.aiOn(buyer));
        } finally {
          await this.answerOpen(buyerJid, open);
        }
        return;
      case "escalated":
      case "reply_pending_approval":
        await this.tellAgent(replies.awaitingYou(buyer));
        return;
      case "opted_out":
        await this.tellAgent(AGENT_NOTICES[this.opts.agentLocale].optedOut);
    }
  }

  /** One line per thread, each starting with what the agent has to send. */
  private async askWhichBuyer(
    question: string,
    threads: ThreadRef[],
    prefix = "",
  ): Promise<void> {
    const options = await Promise.all(
      threads.map((thread) =>
        this.inThreadOf(thread, async () => {
          const code = await this.ensureReplyToken(thread.buyerJid);
          return code
            ? `${prefix}[#${code}] — ${await this.describeBuyer(thread.buyerJid)}`
            : null;
        }),
      ),
    );
    await this.tellAgent([question, ...options.filter(Boolean)].join("\n"));
  }

  /** The thread's code, minted when it has none (a takeover from the inbox). */
  private async ensureReplyToken(buyerJid: string): Promise<string | null> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const token = await this.opts.storage.getReplyToken(buyerJid);
      if (token) return token;
      await this.opts.storage.setReplyToken(buyerJid, generateReplyToken());
    }
    return this.opts.storage.getReplyToken(buyerJid);
  }

  private callBuyer(buyerJid: string): string {
    return isWebPeerJid(buyerJid)
      ? AGENT_NOTICES[this.opts.agentLocale].webVisitor
      : (jidToE164(buyerJid) ?? buyerJid);
  }

  private async describeBuyer(buyerJid: string): Promise<string> {
    const who = this.callBuyer(buyerJid);
    const label = await this.opts.contextLabelForBuyer(buyerJid);
    return label ? `${who} (${label})` : who;
  }

  /**
   * H8 / 5.2: localized command-line usage for a nervous first agent. Defined
   * INLINE (not in packages/i18n) to keep this change confined to wa-runner —
   * mirrors handleAvailabilityIntent / sendNoPendingNote.
   */
  private async handleHelpCommand(): Promise<void> {
    const HELP: Record<Locale, string> = {
      en: [
        "Commands:",
        "/help — show this message",
        "/take or /takeover — take over the chat (AI stops replying)",
        "/handback — hand the chat back to the AI",
        "/pause — pause the AI on this thread",
        "/resume — resume the AI on this thread",
        "/away — pause new leads",
        "/back — resume new leads",
        "/note <text> — save a private note on the lead",
        "Or just reply with your answer to relay it to the buyer (include [#ABC] when several chats are open).",
      ].join("\n"),
      "es-AR": [
        "Comandos:",
        "/help — mostrar este mensaje",
        "/take o /takeover — tomá el chat (la IA deja de responder)",
        "/handback — devolvé el chat a la IA",
        "/pause — pausá la IA en este hilo",
        "/resume — reactivá la IA en este hilo",
        "/away — pausá leads nuevos",
        "/back — reactivá leads nuevos",
        "/nota <texto> — guardá una nota privada en el lead",
        "O respondé con tu respuesta para reenviarla al comprador (incluí [#ABC] si hay varios chats abiertos).",
      ].join("\n"),
      "pt-BR": [
        "Comandos:",
        "/help — mostrar esta mensagem",
        "/take ou /takeover — assuma o chat (a IA para de responder)",
        "/handback — devolva o chat para a IA",
        "/pause — pause a IA neste fio",
        "/resume — retome a IA neste fio",
        "/away — pause novos leads",
        "/back — retome novos leads",
        "/nota <texto> — salve uma nota privada no lead",
        "Ou responda com sua resposta para reenviar ao comprador (inclua [#ABC] quando houver vários chats abertos).",
      ].join("\n"),
    };
    await this.transport.sendText(
      this.opts.routerContext.agentPersonalJid,
      HELP[this.opts.agentLocale],
    );
  }

  /**
   * Persist the opt-out BEFORE acknowledging it. A failed ack (network, 24h
   * window) must never leave a buyer who said STOP on the send list.
   */
  private async completeOptOut(
    buyerJid: string,
    ackText: string,
    aiMeta: Record<string, unknown>,
  ): Promise<void> {
    await this.opts.storage.setMode(buyerJid, "opted_out");
    try {
      await this.transport.sendText(buyerJid, ackText);
      await this.opts.messages?.recordOutbound(
        buyerJid,
        ackText,
        "out",
        aiMeta,
        true,
      );
    } catch (err) {
      this.opts.onSideEffectError?.(err);
    }
  }

  private async tellAgent(text: string): Promise<void> {
    await this.transport.sendText(
      this.opts.routerContext.agentPersonalJid,
      text,
    );
  }

  /** The agent believes the buyer was answered unless we say otherwise. */
  private async notifyAgentNotDelivered(error: unknown): Promise<void> {
    const strings = AGENT_NOTICES[this.opts.agentLocale];
    await this.tellAgent(
      isOutsideWindowError(error)
        ? strings.outsideWindow
        : classifySendFailure(error) === "unknown"
          ? strings.notConfirmed
          : strings.notDelivered,
    );
  }

  /**
   * H8 / 5.2: tell the agent on the command channel that their relay went out
   * in the original language because translation failed. Keep the fail-safe
   * send to the buyer; this is the signal that was previously missing.
   */
  private async notifyAgentTranslationFailed(): Promise<void> {
    const MSG: Record<Locale, string> = {
      en: "I relayed your reply to the buyer, but translation failed — they received it in the language you typed.",
      "es-AR":
        "Reenvié tu respuesta al comprador, pero falló la traducción — la recibieron en el idioma en que la escribiste.",
      "pt-BR":
        "Reenviei sua resposta ao comprador, mas a tradução falhou — eles receberam no idioma em que você escreveu.",
    };
    await this.transport.sendText(
      this.opts.routerContext.agentPersonalJid,
      MSG[this.opts.agentLocale],
    );
  }

  /**
   * Flip accepting_leads and confirm on the personal command channel.
   * Personal workspaces get a "you are not in a team" reply, never a silent
   * no-op.
   */
  private async handleAvailabilityIntent(accepting: boolean): Promise<void> {
    const locale = this.opts.agentLocale;
    const OK: Record<Locale, { on: string; off: string }> = {
      en: {
        on: "You are available again. New buyers who write to you stay with you.",
        off: "You are paused. New buyers who write to you are passed to a teammate, or to the team owner, until you say you are available again.",
      },
      "es-AR": {
        on: "Estás disponible de nuevo. Los compradores nuevos que te escriban quedan con vos.",
        off: "Estás en pausa. Los compradores nuevos que te escriban pasan a un compañero, o al dueño del equipo, hasta que digas que estás disponible.",
      },
      "pt-BR": {
        on: "Você está disponível de novo. Novos compradores que escreverem para você ficam com você.",
        off: "Você está em pausa. Novos compradores que escreverem para você passam para um colega, ou para o dono da equipe, até você dizer que está disponível de novo.",
      },
    };
    const NOT_TEAM: Record<Locale, string> = {
      en: "You are not in a team, so lead availability does not apply.",
      "es-AR": "No estás en un equipo, así que la disponibilidad de contactos no aplica.",
      "pt-BR": "Você não está em uma equipe, então a disponibilidade de contatos não se aplica.",
    };

    if (!this.opts.setLeadAvailability) {
      // Unit tests / engines without the hook: quiet no-op.
      return;
    }
    try {
      const result = await this.opts.setLeadAvailability(accepting);
      const body =
        result === "not_in_team"
          ? NOT_TEAM[locale]
          : accepting
            ? OK[locale].on
            : OK[locale].off;
      await this.transport.sendText(
        this.opts.routerContext.agentPersonalJid,
        body,
      );
    } catch (err) {
      this.opts.onSideEffectError?.(err);
      await this.tellAgent(AGENT_NOTICES[locale].failed);
    }
  }

  /**
   * WS-4 resolution order, never a guess:
   *  1. the code in the message
   *  2. the quoted message; neither is a guess when we cannot place it
   *  3. a bare approval ("OK") with exactly one parked draft → that draft
   *  4. exactly one thread waiting for the agent → that thread, unless the
   *     agent just dealt with another buyer: it may be the rest of that message
   *  5. several waiting, ambiguous → ask which one + no-op
   *  6. none waiting → offer the chats the agent holds or just dealt with, or
   *     say that no buyer is waiting (Gap B)
   */
  private async resolveCommandTarget(
    named: ThreadRef | null,
    pointed: boolean,
    isApproval: boolean,
  ): Promise<CommandTarget | null> {
    if (named) return { thread: named, guessed: false };
    if (pointed) {
      await this.sendClarifyingNudge();
      return null;
    }

    // What is typed here goes out by WhatsApp, which no website visitor has.
    const reachable = async (mode: ConversationMode) =>
      (await this.opts.storage.listByMode(mode)).filter(
        (t) => !isWebPeerJid(t.buyerJid),
      );
    const parked = await reachable("reply_pending_approval");
    // "OK" is about a draft whenever one is parked, even if another buyer is
    // waiting for an answer in the agent's own words.
    const approvesDraft = isApproval && parked.length > 0;
    const candidates = approvesDraft
      ? parked
      : [...parked, ...(await reachable("escalated"))];
    const handled = this.justHandledOther(candidates);
    const justHandled = handled && !isWebPeerJid(handled.buyerJid) ? handled : null;
    if (candidates.length === 1 && (approvesDraft || !justHandled)) {
      return { thread: candidates[0]!, guessed: true };
    }
    const options = [...(justHandled ? [justHandled] : []), ...candidates];
    if (candidates.length === 0) {
      for (const mode of ["taken_over", "paused"] as const) {
        for (const held of await reachable(mode)) {
          if (held.conversationId !== justHandled?.conversationId) {
            options.push(held);
          }
        }
      }
    }
    // A stray "OK" with nothing to approve is not worth a list of chats.
    if (options.length > 0 && (candidates.length > 0 || !isApproval)) {
      await this.askWhichBuyer(
        AGENT_NOTICES[this.opts.agentLocale].whichBuyer,
        options,
      );
    } else {
      // Nothing is pending: tell the agent it didn't route anywhere rather
      // than dropping their message in silence.
      await this.sendNoPendingNote();
    }
    return null;
  }

  private isRecent(at: number): boolean {
    return this.now().getTime() - at < RECENT_BUYER_MS;
  }

  /** The thread the agent dealt with last, unless it is one of these. */
  private justHandledOther(threads: ThreadRef[]): ThreadRef | null {
    const last = this.lastHandled;
    return last &&
      this.isRecent(last.at) &&
      !threads.some((t) => t.conversationId === last.thread.conversationId)
      ? last.thread
      : null;
  }

  private noteHandled(thread: ThreadRef): void {
    const at = this.now().getTime();
    this.lastHandled = { thread, at };
    this.recentThreads.set(thread.conversationId, at);
  }

  /** With several threads around, say who got a message that named nobody. */
  private async confirmRecipient({
    thread,
    guessed,
  }: CommandTarget): Promise<void> {
    if (!guessed) return;
    for (const [id, at] of this.recentThreads) {
      if (!this.isRecent(at)) this.recentThreads.delete(id);
    }
    const waiting = [
      ...(await this.opts.storage.listByMode("reply_pending_approval")),
      ...(await this.opts.storage.listByMode("escalated")),
    ].map((t) => t.conversationId);
    const others = [...this.recentThreads.keys(), ...waiting].filter(
      (id) => id !== thread.conversationId,
    );
    if (others.length === 0) return;
    await this.tellAgent(
      AGENT_NOTICES[this.opts.agentLocale].sentTo(
        await this.describeBuyer(thread.buyerJid),
      ),
    );
  }

  /** For our fixed texts. A bare "STOP" or a photo keeps the thread's language. */
  private async conversationLocale(
    buyerJid: string,
    text: string,
  ): Promise<Locale> {
    let stored: "es" | "en" | "pt" | undefined;
    try {
      stored = (await this.opts.storedLocale?.(buyerJid)) ?? undefined;
    } catch (err) {
      this.opts.onSideEffectError?.(err);
    }
    const locale = this.opts.detectLocale?.(text, stored) ?? stored;
    return locale ? chatToCatalogLocale(locale) : this.opts.agentLocale;
  }

  /** A new alert, or the thread is back with the AI: additions start over. */
  private newQuestionFor(buyerJid: string): void {
    this.fallbackUsed.delete(buyerJid);
    this.noticeStands.delete(buyerJid);
  }

  private async sendClarifyingNudge(): Promise<void> {
    const nudge = getMessages(this.opts.agentLocale).waCommand.replyNudge;
    await this.transport.sendText(
      this.opts.routerContext.agentPersonalJid,
      nudge,
    );
  }

  /**
   * Gap J (WhatsApp half): append the agent's display name as a signature to a
   * buyer-facing relay when enabled. No-op when disabled, when no agent name is
   * set, or when the text already ends with the signature (idempotent).
   */
  private signRelay(text: string): string {
    if (!this.opts.signRelaysWithAgentName) return text;
    const name = (this.opts.agentName ?? "").trim();
    if (name.length === 0) return text;
    const signature = `— ${name}`;
    if (text.trimEnd().endsWith(signature)) return text;
    return `${text}\n${signature}`;
  }

  /** No buyer is waiting for a reply, so a free-text note routes nowhere. */
  private async sendNoPendingNote(): Promise<void> {
    const NOTES: Record<Locale, string> = {
      "es-AR":
        "No hay ningún comprador esperando respuesta ahora mismo, así que no reenvié ese mensaje.",
      "pt-BR":
        "Não há nenhum comprador aguardando resposta agora, então não encaminhei essa mensagem.",
      en: "There's no buyer waiting for a reply right now, so I didn't forward that message.",
    };
    await this.transport.sendText(
      this.opts.routerContext.agentPersonalJid,
      NOTES[this.opts.agentLocale],
    );
  }

  /** True when this gave the thread back to the AI, or opened it for the agent. */
  private async advanceMode(
    buyerJid: string,
    event: Parameters<typeof transition>[1],
    /** Opens something for the agent, which a hand-over must close again. */
    unfinished?: Unfinished,
  ): Promise<boolean> {
    // Always from the stored mode: the one read when the turn began is seconds
    // old, and applying an event to it could undo an opt-out or a takeover.
    const from = await this.opts.storage.getMode(buyerJid);
    const next = transition(from, event);
    // TK-3: a thread the agent holds stays addressable by its reply token, so
    // they can /handback that SAME thread while several are open. setMode nulls
    // the token in both stores, so capture it first and re-arm it after.
    const heldByAgent = next === "taken_over" || next === "paused";
    const carryToken = heldByAgent
      ? await this.opts.storage.getReplyToken(buyerJid)
      : null;
    if (next !== from) {
      await this.opts.storage.setMode(buyerJid, next);
      if (carryToken) {
        await this.opts.storage.setReplyToken(buyerJid, carryToken);
      }
    }

    // Free the token slot once nobody is waiting for the agent so a future
    // escalation for the same buyer can claim a fresh token (the partial-unique
    // constraint would otherwise block it).
    if (next !== from && (next === "auto" || next === "opted_out")) {
      await this.opts.storage.clearReplyToken(buyerJid);
    }
    if (unfinished) {
      if (next === from) return false;
      unfinished.event = "AGENT_RELAYED";
      // A STOP or a takeover in the same instant wins.
      return (await this.opts.storage.getMode(buyerJid)) === next;
    }
    const backToAi = next !== from && next === "auto";
    if (backToAi) this.newQuestionFor(buyerJid);
    return backToAi;
  }
}
