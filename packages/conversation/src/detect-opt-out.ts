/**
 * Opt-out / stop-word detection.
 *
 * PRODUCT.md compliance:
 *   "Honor stop words. The first message Realtor sends mentions how to opt
 *    out; opt-out is enforced instantly across the agent's workspace."
 *
 * Precision matters as much as recall here: a FALSE POSITIVE silently and
 * irreversibly drops a hot lead (the thread goes terminal), which is worse for
 * the business than missing one terse opt-out the buyer can simply repeat. So
 * ambiguous verbs that double as ordinary conversation in a real-estate chat
 * ("can you STOP BY tomorrow?", "CANCEL my viewing", "está en planta BAJA?",
 * "PARAR a las 3") must NOT trigger an opt-out, while genuine opt-outs still do.
 *
 * Matching is tiered:
 *   - phrases:       diacritic-folded substrings that are unambiguous opt-out
 *                    intent ("no me contactes", "stop messaging") — matched
 *                    anywhere in the message.
 *   - alwaysTokens:  words that are never conversational ("unsubscribe",
 *                    "descadastrar") — matched at word boundaries anywhere.
 *   - shortTokens:   ambiguous verbs ("stop", "cancel", "parar", "sair") — only
 *                    an opt-out when the message is terse (≤ 2 words), the shape
 *                    of a real opt-out ("stop", "cancel please").
 *   - startTokens:   overloaded nouns/verbs that are opt-outs only when they
 *                    LEAD a TERSE message ("baja" → opt-out, but "planta baja"
 *                    = ground floor, and "baja el precio" = a price-negotiation
 *                    opener, are not). Gated by the same ≤ 2-word terseness as
 *                    shortTokens so leading-"baja" negotiation openers don't
 *                    silently drop a hot lead.
 *
 * Diacritics are folded so "não" matches "nao". Matching is case-insensitive.
 */

import type { ChatLocale } from './detect-locale';

interface KeywordSpec {
  /** Ambiguous verbs — opt-out only when the whole message is ≤ 2 words. */
  shortTokens?: string[];
  /** Unambiguous opt-out words — matched at word boundaries anywhere. */
  alwaysTokens?: string[];
  /** Overloaded words — opt-out only when they lead the message. */
  startTokens?: string[];
  /** Free-form substrings (already diacritic-folded). Matched anywhere. */
  phrases?: string[];
  /** Phrases whose meaning depends on what follows (tested on folded text). */
  patterns?: RegExp[];
  /** Locale-specific hint, used when caller asks for the matched locale. */
  locale: ChatLocale;
}

const SHORT_TOKEN_MAX_WORDS = 2;

/**
 * Cancel-family ambiguous verbs that, in a real-estate chat, frequently mean
 * "cancel my VIEWING" (a reschedule) rather than "stop messaging me". When one
 * of these matches AND the message also names a viewing/appointment, we defer to
 * viewing intent instead of irreversibly opting the buyer out (false positive →
 * lost lead). "cancel"/"cancelar"/"sair" alone — or with only a courtesy word —
 * still opts out (recall preserved).
 */
const CANCEL_FAMILY_TOKENS = ['cancel', 'cancelar', 'sair'];

/**
 * Viewing/appointment nouns across en/es/pt. A cancel-family token next to one
 * of these is a viewing-management request, not an opt-out.
 */
const VIEWING_NOUNS = [
  'viewing',
  'visit',
  'tour',
  'showing',
  'appointment',
  'visita',
  'cita',
  'agenda',
  'turno',
  'recorrido',
];

/**
 * Courtesy words/phrases that may trail a terse opt-out ("stop please",
 * "cancelar por favor") without changing its opt-out shape. Folded forms.
 */
const COURTESY_SUFFIXES = ['por favor', 'please', 'pls', 'gracias', 'obrigado', 'obrigada'];

/** Strip a single trailing courtesy phrase so "cancelar por favor" still reads
 *  as the terse 1-word opt-out "cancelar" for the shortToken word-count gate. */
function stripCourtesySuffix(folded: string): string {
  for (const suffix of COURTESY_SUFFIXES) {
    if (folded === suffix) continue;
    if (folded.endsWith(` ${suffix}`)) {
      return folded.slice(0, folded.length - suffix.length - 1).trim();
    }
  }
  return folded;
}

function hasViewingNoun(folded: string): boolean {
  return VIEWING_NOUNS.some((n) =>
    new RegExp(`(?:^|[^a-z])${n}(?:$|[^a-z])`, 'i').test(folded),
  );
}

/**
 * Price/commission/offer nouns that turn a leading "baja" into a NEGOTIATION
 * opener ("baja precio", "bajá algo", "baja la comisión") rather than an
 * opt-out. A bare 2-word "baja <one of these>" is exactly ≤ 2 words so the
 * terseness gate would otherwise fire the leading-"baja" startToken and
 * irreversibly drop the hottest possible lead. Mirrors the hasViewingNoun
 * deferral used for the cancel-family shortTokens. Folded forms.
 */
const NEGOTIATION_NOUNS = [
  'precio',
  'comision', // "comisión" folds to "comision"
  'oferta',
  'algo',
  'poco',
];

function hasNegotiationNoun(folded: string): boolean {
  return NEGOTIATION_NOUNS.some((n) =>
    new RegExp(`(?:^|[^a-z])${n}(?:$|[^a-z])`, 'i').test(folded),
  );
}

const SPECS: KeywordSpec[] = [
  {
    locale: 'en',
    alwaysTokens: ['unsubscribe'],
    shortTokens: ['stop', 'cancel'],
    phrases: [
      "don't contact me",
      'do not contact me',
      "don't message me",
      'do not message me',
      'leave me alone',
      'stop messaging',
      'stop texting',
      'stop sending',
      'stop contacting',
      'stop writing',
      'stop calling',
      'remove me',
      'take me off',
      'opt out',
      'opt-out',
      'no more messages',
      'no more texts',
      'unsubscribe me',
    ],
  },
  {
    locale: 'es',
    shortTokens: ['parar', 'pare', 'cancelar'],
    startTokens: ['baja'],
    phrases: [
      'no me contactes',
      'no me contacten',
      'no me escribas',
      'no me escriban',
      'no me molestes',
      'no me molesten',
      'no me mandes',
      'no me manden',
      'no me llames',
      'no me llamen',
      'no quiero recibir',
      'no quiero que me',
      'deja de escribir',
      'deja de molestar',
      'deja de mandar',
      'dejen de',
      'de baja', // "darme de baja", "me doy de baja" — NOT "planta baja"
      'darme de baja',
      'darse de baja',
    ],
  },
  {
    locale: 'pt',
    alwaysTokens: ['descadastrar', 'descadastre'],
    shortTokens: ['sair', 'cancelar'],
    phrases: [
      'nao me contate',
      'nao me contatem',
      'nao me mande',
      'nao me mandem',
      'nao me envie',
      'nao me enviem',
      'nao me perturbe',
      'nao quero receber',
      'pare de me',
      'pare de enviar',
      'parar de receber',
      'sair da lista',
      'me remova',
      'remova me',
      'me descadastre',
    ],
    // "Não quero mais de 2 quartos" / "não quero mais que 500 mil" are search
    // criteria, so the phrase needs an end of sentence or a messaging word.
    patterns: [
      /nao quero mais(?=\s*(?:$|[.!,;])|\s+(?:receber|mensage|contato|conversar|falar|nada|isso|ser contat|que me\b))/,
    ],
  },
];

function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function wordCount(folded: string): number {
  return folded.length === 0 ? 0 : folded.split(' ').length;
}

function matchesSpec(folded: string, spec: KeywordSpec): boolean {
  if (spec.phrases) {
    for (const p of spec.phrases) {
      if (folded.includes(p)) return true;
    }
  }
  if (spec.patterns?.some((re) => re.test(folded))) return true;
  if (spec.alwaysTokens) {
    for (const t of spec.alwaysTokens) {
      if (new RegExp(`(?:^|[^a-z])${t}(?:$|[^a-z])`, 'i').test(folded)) return true;
    }
  }
  // A trailing courtesy phrase ("por favor"/"please") doesn't change the terse
  // opt-out shape, so a 1-word opt-out followed only by courtesy still counts
  // ("cancelar por favor" reads like the 1-word "cancelar"). But do NOT let
  // courtesy-stripping broaden the ≤2-word gate to arbitrary 2-content-word
  // messages — "parar trabajo please" / "cancelar reunion please" must NOT
  // become opt-outs (a false positive irreversibly drops a hot lead). Computed
  // once and shared by the startToken AND shortToken gates below.
  const gated = stripCourtesySuffix(folded);
  const terseCandidate =
    wordCount(folded) <= SHORT_TOKEN_MAX_WORDS
      ? folded
      : wordCount(gated) <= 1
        ? gated
        : null;
  if (spec.startTokens) {
    // CV-a (H1): "baja" is the bare AR-Spanish imperative of "bajar" ("lower
    // it"), so a leading "baja" is an opt-out ONLY when the message is terse
    // (≤ 2 words), exactly like shortTokens. Otherwise common negotiation
    // openers ("baja el precio", "baja la comisión", "bajá un poco") silently
    // and irreversibly drop the hottest possible lead. Genuine opt-outs stay
    // covered: the bare terse "baja" matches here, and "de baja"/"darme de
    // baja" match via phrases above.
    //
    // D3: the article-less 2-word negotiation openers ("baja precio", "bajá
    // algo", "baja oferta") are also exactly ≤ 2 words, so the terseness gate
    // alone is not enough — they'd still fire the leading-"baja" startToken and
    // drop the lead. Defer to negotiation intent when a price/commission/offer
    // noun follows, mirroring the hasViewingNoun deferral for cancel-family.
    if (terseCandidate !== null && !hasNegotiationNoun(terseCandidate)) {
      for (const t of spec.startTokens) {
        if (new RegExp(`^${t}(?:$|[^a-z])`, 'i').test(terseCandidate)) return true;
      }
    }
  }
  if (spec.shortTokens) {
    const candidate = terseCandidate;
    if (candidate !== null) {
      const viewingNounPresent = hasViewingNoun(candidate);
      for (const t of spec.shortTokens) {
        if (new RegExp(`(?:^|[^a-z])${t}(?:$|[^a-z])`, 'i').test(candidate)) {
          // FIX 4: a cancel-family verb next to a viewing noun ("cancel
          // viewing", "cancelar visita") is a reschedule, not an opt-out —
          // defer to viewing intent rather than terminally dropping the lead.
          if (CANCEL_FAMILY_TOKENS.includes(t) && viewingNounPresent) continue;
          return true;
        }
      }
    }
  }
  return false;
}

export function detectOptOut(text: string): boolean {
  const folded = fold(text);
  if (folded.length === 0) return false;
  return SPECS.some((spec) => matchesSpec(folded, spec));
}

/**
 * If the message is an opt-out, return the locale derived from the matched
 * keyword (e.g. "BAJA" → 'es', "SAIR" → 'pt'). Returns null when no opt-out
 * is detected. Useful when the message itself is too short to feed the
 * generic locale detector.
 */
export function detectOptOutLocale(text: string): ChatLocale | null {
  const folded = fold(text);
  if (folded.length === 0) return null;
  // Locale-specific specs are checked first; the English spec is the
  // permissive fallback (single tokens like STOP / cancel are common across
  // languages, so prefer ES/PT when their distinctive keywords match).
  const ordered = [
    SPECS.find((s) => s.locale === 'es'),
    SPECS.find((s) => s.locale === 'pt'),
    SPECS.find((s) => s.locale === 'en'),
  ].filter((s): s is KeywordSpec => Boolean(s));
  for (const spec of ordered) {
    if (matchesSpec(folded, spec)) return spec.locale;
  }
  return null;
}
