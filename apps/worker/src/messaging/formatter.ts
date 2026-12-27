import { getMessages, type Locale } from '@reeltor/i18n';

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

  if (input.conversationId && input.appUrl) {
    // Locale-prefixed so the deep-link resolves directly to the agent's
    // [locale]/app route. A bare /app/... 404s unless the middleware
    // back-fills the locale from a cookie the WhatsApp in-app browser may
    // not carry.
    lines.push(
      `${input.appUrl}/${input.agentLocale}/app/inbox/${input.conversationId}`,
    );
  }

  return lines.join('\n');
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
  return tpl.replace('{agent}', agentName ?? '');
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
): string {
  const ai = getMessages(locale).ai;
  const brand = process.env.PRODUCT_NAME?.trim() || 'Realtor';
  const name = (aiName ?? '').trim();
  const identify = (
    name
      ? ai.firstContact.identifyNamed.replace('{name}', name).replace('{agent}', agentName)
      : ai.firstContact.identify.replace('{agent}', agentName)
  ).replaceAll('{brand}', brand);
  return `${identify}\n${ai.firstContact.optOutHint}`;
}
