import { getMessages, type Locale } from '@reeltor/i18n';
import { fillNames, introduceAi } from '@reeltor/conversation';

export interface FormatEscalationInput {
  buyerName: string | null | undefined;
  contextLabel: string | null | undefined;
  buyerMessage: string;
  agentLocale: Locale;
  now: Date;
  /**
   * Agent IANA timezone for the header clock (e.g. America/Argentina/Buenos_Aires).
   * When missing/invalid, falls back to the host local zone (previous behaviour).
   */
  agentTimezone?: string | null;
  /** WS-4: token embedded as `[#XYZ]` on the prompt line. Empty → no bracket. */
  replyToken?: string;
  /** ESC-4: deep-link target. Both required for the link line to render. */
  conversationId?: string | null;
  appUrl?: string | null;
  /** ESC-4: shown in the header so the agent can call the buyer. */
  buyerPhone?: string | null;
  /** ESC-4: compact buyer-preference line. */
  extractedPrefs?: {
    budgetMaxUsd?: number;
    beds?: number;
    neighborhoods?: string[];
    rentalQualification?: {
      incomeCoverageClaimed?: number;
      guaranteesAvailable?: string[];
      occupants?: string;
    };
  } | null;
  /**
   * Optional agent-facing system note (e.g. "no Active listing — AI can't
   * answer"). Rendered as its own line before the prompt so the agent knows
   * why the AI escalated instead of guessing.
   */
  systemNote?: string | null;
}

/**
 * An alert as an email. Its WhatsApp text asks for a reply that an email cannot
 * take, so it is never sent as it is: only what the buyer wrote, and what we say
 * about it.
 */
export interface AlertEmail {
  /** In the buyer's own words. */
  said: string | null;
  note: string | null;
}

interface LocaleTemplate {
  unknownName: string;
  askedVerb: string;
  prompt: string;
  voiceNote: string;
  /** FIX 11: per-locale labels for the compact buyer-preference line. */
  prefs: {
    budget: string;
    /** Bedroom-count suffix, e.g. '2br' / '2 dorm' / '2 quartos'. */
    bedsSuffix: string;
    income: string;
    guarantee: string;
  };
}

const TEMPLATES: Record<Locale, LocaleTemplate> = {
  'es-AR': {
    unknownName: '(sin nombre)',
    askedVerb: 'preguntó',
    prompt: '¿Qué le digo?',
    voiceNote: 'Nota de voz',
    prefs: {
      budget: 'Presupuesto',
      bedsSuffix: 'dorm',
      income: 'ingresos',
      guarantee: 'garantía',
    },
  },
  en: {
    unknownName: '(unknown)',
    askedVerb: 'asked',
    prompt: 'What should I tell them?',
    voiceNote: 'Voice note',
    prefs: {
      budget: 'Budget',
      bedsSuffix: 'br',
      income: 'income',
      guarantee: 'guarantee',
    },
  },
  'pt-BR': {
    unknownName: '(sem nome)',
    askedVerb: 'perguntou',
    prompt: 'O que respondo?',
    voiceNote: 'Nota de voz',
    prefs: {
      budget: 'Orçamento',
      bedsSuffix: 'quartos',
      income: 'renda',
      guarantee: 'garantia',
    },
  },
};

const AUDIO_PLACEHOLDER_RE = /^(\[audio( message)?\]|Audio attached)/i;
const TRANSCRIPT_RE = /Transcript:\s*([\s\S]+?)\s*"?\s*$/i;

/**
 * A3: voice-note inbounds arrive as a synthetic "Audio attached (...) URL: ...
 * Transcript: ..." blob. Quoting that verbatim leaks internal URLs/metadata
 * into the agent's WhatsApp ping. Surface "Voice note" plus the transcript
 * when it carries real content ("[pause]"-style markers are noise).
 */
function describeInboundForSummary(body: string, locale: Locale): string {
  const trimmed = body.trim();
  if (!AUDIO_PLACEHOLDER_RE.test(trimmed)) return body;
  const label = TEMPLATES[locale].voiceNote;
  const transcript = trimmed.match(TRANSCRIPT_RE)?.[1]?.trim() ?? '';
  const isNoise = !transcript || /^\[[^\]]*\]$/.test(transcript);
  return isNoise ? label : `${label}: ${transcript}`;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function formatTimestamp(now: Date, timeZone?: string | null): string {
  const tz = timeZone?.trim();
  if (tz) {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: tz,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(now);
      const hour = parts.find((p) => p.type === 'hour')?.value ?? '00';
      const minute = parts.find((p) => p.type === 'minute')?.value ?? '00';
      return `${hour}:${minute}`;
    } catch {
      // Invalid IANA zone → host local (below).
    }
  }
  return `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
}

function quoteBody(body: string): string {
  const lines = body.split('\n');
  if (lines.length === 1) {
    return `> "${lines[0]}"`;
  }
  return lines
    .map((line, i) => {
      if (i === 0) return `> "${line}`;
      if (i === lines.length - 1) return `> ${line}"`;
      return `> ${line}`;
    })
    .join('\n');
}

function formatPrefs(
  prefs: NonNullable<FormatEscalationInput['extractedPrefs']>,
  locale: Locale,
): string | null {
  const L = TEMPLATES[locale].prefs;
  const parts: string[] = [];
  if (typeof prefs.budgetMaxUsd === 'number') {
    // The extractor only surfaces a USD budget here. Render it with the
    // explicit 'USD' code (never a bare '$', which is ambiguous across markets).
    parts.push(`${L.budget}: USD ${prefs.budgetMaxUsd}`);
  }
  if (typeof prefs.beds === 'number') parts.push(`${prefs.beds}${L.bedsSuffix}`);
  if (prefs.neighborhoods && prefs.neighborhoods.length > 0) {
    parts.push(prefs.neighborhoods.join(', '));
  }
  const q = prefs.rentalQualification;
  if (q) {
    if (typeof q.incomeCoverageClaimed === 'number') parts.push(`${L.income} ${q.incomeCoverageClaimed}x`);
    if (q.guaranteesAvailable && q.guaranteesAvailable.length > 0)
      parts.push(`${L.guarantee}: ${q.guaranteesAvailable.join(', ')}`);
    if (q.occupants) parts.push(q.occupants);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** `text` is `ownWords` and then what we made of an attachment. */
export interface BuyerSaid {
  ownWords: string;
  text: string;
}

const ATTACHMENT: Record<Locale, string> = {
  en: 'Attachment',
  'es-AR': 'Adjunto',
  'pt-BR': 'Anexo',
};

function describeAttachment({ ownWords, text }: BuyerSaid, locale: Locale): string {
  const rest = text.slice(ownWords.length).trim();
  if (!rest) return '';
  if (AUDIO_PLACEHOLDER_RE.test(rest)) return describeInboundForSummary(rest, locale);
  const [, detail] =
    /^\[(?:document|attachment): ([\s\S]*)\]$/.exec(rest) ??
    (/^\[[^\]]*\]$/.test(rest) ? [] : [rest, rest]);
  return detail ? `${ATTACHMENT[locale]}: ${detail}` : ATTACHMENT[locale];
}

export function escalationEmail(
  input: Pick<
    FormatEscalationInput,
    'agentLocale' | 'extractedPrefs' | 'systemNote'
  > & { messages: BuyerSaid[] },
): AlertEmail {
  const { messages, agentLocale } = input;
  const notes = [
    ...messages.map((m) => describeAttachment(m, agentLocale)),
    input.extractedPrefs && formatPrefs(input.extractedPrefs, agentLocale),
    input.systemNote?.trim(),
  ];
  return {
    said: messages.map((m) => m.ownWords).filter(Boolean).join('\n') || null,
    note: notes.filter(Boolean).join('\n') || null,
  };
}

export function formatEscalationSummary(input: FormatEscalationInput): string {
  const template = TEMPLATES[input.agentLocale];
  const name =
    input.buyerName && input.buyerName.trim().length > 0
      ? input.buyerName.trim()
      : template.unknownName;
  const phoneSuffix =
    input.buyerPhone && input.buyerPhone.trim().length > 0
      ? ` · ${input.buyerPhone.trim()}`
      : '';
  const context =
    input.contextLabel && input.contextLabel.trim().length > 0
      ? ` (${input.contextLabel.trim()}${phoneSuffix})`
      : phoneSuffix
        ? ` (${phoneSuffix.replace(/^ · /, '')})`
        : '';
  const brand = process.env.PRODUCT_NAME?.trim() || 'Realtor';
  const header = `[${brand} · ${formatTimestamp(input.now, input.agentTimezone)}] ${name}${context} ${template.askedVerb}:`;

  const lines: string[] = [
    header,
    quoteBody(describeInboundForSummary(input.buyerMessage, input.agentLocale)),
  ];

  if (input.extractedPrefs) {
    const prefLine = formatPrefs(input.extractedPrefs, input.agentLocale);
    if (prefLine) lines.push(prefLine);
  }

  const systemNote = input.systemNote?.trim();
  if (systemNote) lines.push(systemNote);

  const token = input.replyToken?.trim() ?? '';
  const promptLine = token ? `${template.prompt} [#${token}]` : template.prompt;
  lines.push(promptLine);

  const link = inboxLink(input);
  if (link) lines.push(link);

  return lines.join('\n');
}

function inboxLink(input: {
  conversationId?: string | null;
  appUrl?: string | null;
  agentLocale: Locale;
}): string | null {
  if (!input.conversationId || !input.appUrl) return null;
  // Locale-prefixed so the deep-link resolves directly to the agent's
  // [locale]/app route. A bare /app/... 404s unless the middleware
  // back-fills the locale from a cookie the WhatsApp in-app browser may
  // not carry.
  return `${input.appUrl}/${input.agentLocale}/app/inbox/${input.conversationId}`;
}

const FOLLOW_UP: Record<
  Locale,
  {
    added: string;
    wrote: string;
    draftWaits: string;
    aiOff: string;
    wroteAgain: string;
    optedOut: string;
    emailNote: { nothing: string; optedOut: string };
  }
> = {
  en: {
    added: 'added',
    wrote: 'wrote, and the AI is off in this chat',
    draftWaits:
      'The draft I sent you is still waiting: reply OK to send it, or type your own reply.',
    aiOff: 'Start your reply with {code}, or send /handback {code} and the AI answers.',
    wroteAgain: 'wrote again after asking for no more messages',
    optedOut:
      'The AI will not answer. If they want to talk, send /take {code} and reply yourself.',
    emailNote: {
      nothing: 'The AI is off in this chat.',
      optedOut: 'They had asked for no more messages, so the AI will not answer.',
    },
  },
  'es-AR': {
    added: 'agregó',
    wrote: 'escribió, y la IA está apagada en este chat',
    draftWaits:
      'El borrador que te mandé sigue esperando: respondé OK para enviarlo, o escribí tu propia respuesta.',
    aiOff:
      'Empezá tu respuesta con {code}, o mandá /handback {code} y contesta la IA.',
    wroteAgain: 'volvió a escribir después de pedir que no le mandemos más mensajes',
    optedOut:
      'La IA no va a contestar. Si quiere hablar, mandá /take {code} y respondé vos.',
    emailNote: {
      nothing: 'La IA está apagada en este chat.',
      optedOut: 'Había pedido que no le mandemos más mensajes, así que la IA no va a contestar.',
    },
  },
  'pt-BR': {
    added: 'acrescentou',
    wrote: 'escreveu, e a IA está desligada neste chat',
    draftWaits:
      'O rascunho que enviei continua esperando: responda OK para enviar, ou escreva sua própria resposta.',
    aiOff:
      'Comece sua resposta com {code}, ou envie /handback {code} e a IA responde.',
    wroteAgain: 'voltou a escrever depois de pedir para não receber mais mensagens',
    optedOut:
      'A IA não vai responder. Se a pessoa quiser conversar, envie /take {code} e responda você.',
    emailNote: {
      nothing: 'A IA está desligada neste chat.',
      optedOut: 'Essa pessoa tinha pedido para não receber mais mensagens, então a IA não vai responder.',
    },
  },
};

function inTheirWords(messages: string[], locale: Locale): string {
  return messages.map((m) => describeInboundForSummary(m, locale)).join('\n');
}

/** The email of an alert the buyer kept adding to while it was held. */
export function emailWithAdditions(
  email: AlertEmail | undefined,
  messages: BuyerSaid[],
  agentLocale: Locale,
): AlertEmail {
  const added = escalationEmail({ messages, agentLocale });
  return {
    said: [email?.said, added.said].filter(Boolean).join('\n') || null,
    note: [added.note, email?.note].filter(Boolean).join('\n') || null,
  };
}

/** The end of an alert that was held while the buyer kept writing. */
export function formatLaterAdditions(messages: string[], locale: Locale): string {
  const lead = { en: 'They also wrote', 'es-AR': 'También escribió', 'pt-BR': 'Também escreveu' };
  const said = inTheirWords(messages, locale);
  return `${lead[locale]}:\n${quoteBody(said)}`;
}

/** What a buyer wrote while the thread is in the agent's hands. */
export function formatFollowUp(input: {
  /** Name, phone, listing: enough to tell buyers apart. */
  buyer: string;
  messages: BuyerSaid[];
  waitingFor: 'answer' | 'approval' | 'nothing' | 'optedOut';
  agentLocale: Locale;
  replyToken: string | null;
  conversationId: string | null;
  appUrl: string | null;
}): { text: string; email: AlertEmail } {
  const t = FOLLOW_UP[input.agentLocale];
  const code = input.replyToken ? `[#${input.replyToken}]` : '';
  const said = inTheirWords(
    input.messages.map((m) => m.text),
    input.agentLocale,
  );
  const prompt = {
    answer: `${TEMPLATES[input.agentLocale].prompt} ${code}`,
    approval: `${t.draftWaits} ${code}`,
    nothing: code ? t.aiOff.replaceAll('{code}', code) : '',
    optedOut: code ? t.optedOut.replaceAll('{code}', code) : '',
  }[input.waitingFor].trim();
  const verb =
    input.waitingFor === 'nothing'
      ? t.wrote
      : input.waitingFor === 'optedOut'
        ? t.wroteAgain
        : t.added;
  const text = [
    `${input.buyer} ${verb}:`,
    quoteBody(said),
    prompt,
    inboxLink(input),
  ]
    .filter(Boolean)
    .join('\n');
  const { waitingFor } = input;
  const email = escalationEmail({
    messages: input.messages,
    agentLocale: input.agentLocale,
    systemNote:
      waitingFor === 'nothing' || waitingFor === 'optedOut'
        ? t.emailNote[waitingFor]
        : null,
  });
  return { text, email };
}

/**
 * The buyer-facing acknowledgement sent the moment a conversation escalates,
 * so the buyer isn't left in silence while the AI is muted (ESC-3).
 */
export function formatHoldingMessage(
  agentName: string,
  agentLocale: Locale,
): string {
  const tpl = getMessages(agentLocale).ai.escalationHolding;
  return fillNames(tpl, { agent: agentName ?? '' });
}

/**
 * Buyer-facing holding when the agent has no Active inventory. Distinct from
 * the generic escalation hold so the buyer gets an honest "agent will follow
 * up" rather than a fake "checking your property" line.
 */
export function formatNoInventoryHoldingMessage(
  agentName: string,
  agentLocale: Locale,
): string {
  const name = agentName?.trim() || 'the agent';
  const copy: Record<Locale, string> = {
    en: `Thanks for reaching out. ${name} will get back to you shortly about available properties.`,
    'es-AR': `Gracias por escribir. ${name} te responde en breve sobre las propiedades disponibles.`,
    'pt-BR': `Obrigado pela mensagem. ${name} retorna em breve sobre os imóveis disponíveis.`,
  };
  return copy[agentLocale] ?? copy.en;
}

/**
 * D4: the AI self-identification block (identify + opt-out hint), used to
 * prefix the FIRST automated outbound of any kind — including the holding
 * message — so even never-answered threads carry the disclosure.
 */
export function formatFirstContactPrefix(
  agentName: string,
  locale: Locale,
  aiName?: string | null,
  /** No model is set up. */
  automatic?: boolean,
): string {
  const ai = getMessages(locale).ai;
  const identify = introduceAi(locale, { agentName, aiName, automatic });
  return `${identify}\n${ai.firstContact.optOutHint}`;
}
