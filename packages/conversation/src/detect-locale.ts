export type ChatLocale = 'es' | 'en' | 'pt';

export function isChatLocale(v: unknown): v is ChatLocale {
  return v === 'es' || v === 'en' || v === 'pt';
}

// Discriminative tokens. Tokens are matched as whole words (\b…\b)
// for word entries, or as substring matches for accented sequences.
interface LocaleSignals {
  words: string[];
  accents: RegExp[];
}

const SIGNALS: Record<ChatLocale, LocaleSignals> = {
  es: {
    words: [
      'hola', 'buenas', 'buen', 'esta', 'está', 'podes', 'podés', 'podria',
      'podría', 'vos', 'usted', 'gracias', 'disponible', 'queria', 'quería',
      // CV-b (M4): high-frequency es intent stems. 'quiero'/'quier' (want),
      // 'agendar'/'coordinar' (schedule), 'interesa'/'interesado' (interested),
      // 'visita'/'visitar' (visit), 'comprar'/'alquilar' (buy/rent). All ≥ 5
      // chars so inflections (quieren/visitamos/interesada) still substring-score.
      'quiero', 'quier', 'agendar', 'coordinar', 'interesa', 'interesado',
      'visita', 'visitar', 'comprar', 'alquilar',
      'precio', 'consulta', 'departamento', 'ambientes', 'amb', 'cuanto',
      'cuánto', 'cuesta', 'tenes', 'tenés', 'sirve',
      // H6: es-exclusive m² vocabulary so a plain Spanish "cuantos metros
      // cuadrados tiene" scores es > pt without adding bare 'metros' to es
      // ('metros' stays pt-exclusive). 'cuadrados'/'cubiertos'/'cochera'/
      // 'cuantos' flip "metros cuadrados" to es.
      'cuadrados', 'cuadrado', 'cuadrada', 'cubiertos', 'cubierta',
      'cochera', 'depto', 'cuantos', 'cuántos', 'm2',
      'mostrame', 'notas', 'internas', 'agente',
    ],
    accents: [/[áéíóúñ¿¡]/i],
  },
  pt: {
    words: [
      'olá', 'oi', 'tudo', 'bem', 'ainda', 'disponível', 'voce', 'você',
      'vc', 'obrigad', 'obrigada', 'obrigado', 'quanto', 'custa', 'quero',
      // CV-b (M4): pt intent stems — 'gostaria'/'gostar' (would like),
      // 'agendar' (schedule), 'visitar' (visit), 'comprar'/'alugar' (buy/rent),
      // 'imovel'/'imóvel' (property), 'interessad' (interested). 'bom dia' is a
      // distinctive pt greeting (handled as a phrase in PT_DISTINCTIVE).
      'gostaria', 'gostar', 'agendar', 'visita', 'visitar', 'comprar', 'alugar',
      // Never Spanish: "cuál", "una", "puedo", "no", "alquiler".
      'qual', 'uma', 'posso', 'não', 'nao', 'aluguel', 'condomínio', 'taxas',
      'imovel', 'imóvel', 'interessad',
      'apartamento', 'quartos', 'banheiros', 'metros',
      'consegue', 'tem', 'preço', 'mostra', 'notas', 'internas', 'corretor',
    ],
    // Both languages write á and é, so those tell nothing between the two.
    accents: [/[áéíóú]/i, /ã/i, /õ/i, /ç/i, /ê/i, /[áéíóú]\w*ç/i],
  },
  en: {
    words: [
      'hi', 'hello', 'hey', 'still', 'available', 'thanks', 'thank',
      'price', 'how', 'much', 'interested', 'bedrooms', 'bathrooms',
      'square', 'feet', 'meters', 'tour', 'visit', 'when', 'where',
    ],
    accents: [],
  },
};

// CV-b (M4): English tokens that are SUBSTRINGS of common es/pt words and must
// therefore only count when they appear as a WHOLE token, never via the length
// ≥ 5 substring bonus. Without this, 'visit' matches inside 'visita'/'visitar'
// and 'meters' matches inside Spanish 'metros', biasing clean Spanish viewing
// requests toward English. Whole-word 'visit'/'meters' still score en.
const EN_WHOLE_WORD_ONLY = new Set(['visit', 'meters']);

const PT_DISTINCTIVE = [
  'ainda', 'você', 'vc', 'olá', 'obrigad', 'quanto', 'consegue',
  // CV-b (M4): 'bom dia' is a distinctive pt greeting; a bare "Bom dia" used to
  // score 0 everywhere and fall to the en default.
  'bom dia',
];

// The substring (non-whole-word) bonus only applies to stems long enough that
// an accidental match inside an unrelated word is unlikely. Short signal words
// ("oi", "tem", "esta", "amb", "how") must match as WHOLE tokens — otherwise
// "going" scores pt (oi), "estate" scores es (esta), etc., and accent-less
// messages get mis-detected. Longer stems still match substrings so plurals
// and inflections score ("departamento" in "departamentos").
const SUBSTRING_MIN_LEN = 5;

function scoreLocale(text: string, locale: ChatLocale): number {
  const lower = text.toLowerCase();
  const tokens = lower.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const signals = SIGNALS[locale];
  let score = 0;
  for (const word of signals.words) {
    if (tokens.includes(word)) score += 1;
    // CV-b (M4): cognate-colliding en tokens (visit/meters) get NO substring
    // bonus — they would otherwise match inside es 'visita'/'visitar'/'metros'.
    else if (
      word.length >= SUBSTRING_MIN_LEN &&
      !(locale === 'en' && EN_WHOLE_WORD_ONLY.has(word)) &&
      lower.includes(word)
    )
      score += 0.5;
  }
  for (const re of signals.accents) {
    if (re.test(text)) score += 0.5;
  }
  if (locale === 'pt') {
    for (const distinctive of PT_DISTINCTIVE) {
      if (lower.includes(distinctive)) score += 0.5;
    }
  }
  return score;
}

export function detectLocale(
  text: string,
  opts?: { history?: string[]; priorLocale?: ChatLocale; conversationLocale?: ChatLocale },
): ChatLocale {
  const trimmed = text.trim();
  const cur: Record<ChatLocale, number> = {
    es: trimmed.length === 0 ? 0 : scoreLocale(trimmed, 'es'),
    en: trimmed.length === 0 ? 0 : scoreLocale(trimmed, 'en'),
    pt: trimmed.length === 0 ? 0 : scoreLocale(trimmed, 'pt'),
  };

  // AI-13: a confidently-detected full message wins outright — sticky thread
  // history must NOT flip a clear, unambiguous current sentence into the wrong
  // language. (A long Portuguese thread used to override a clean Spanish
  // question because history was blended at half weight below.) We treat the
  // current message as confident when it carries real signal (max >= 1.5) AND
  // beats the runner-up by a clear margin (>= 1.0). That excludes bare acks
  // ('ok', 'sí') and ambiguous cognate one-worders ('metros?'), which still
  // inherit the thread's language via the history blend further down.
  const curMax = Math.max(cur.es, cur.en, cur.pt);
  const curSecond = [cur.es, cur.en, cur.pt].sort((a, b) => b - a)[1] ?? 0;
  // Word count gates the short-circuit to real multi-word sentences. Short
  // English-cognate acks ('thanks' scores en 1.5, 'ok thanks' too) must NOT flip
  // a sticky ES/PT thread to English — with < 3 tokens they fall through to the
  // history blend below and inherit the thread's language, as AI-10 intends.
  const wordCount = trimmed ? trimmed.split(/[^\p{L}\p{N}]+/u).filter(Boolean).length : 0;
  if (wordCount >= 3 && curMax >= 1.5 && curMax - curSecond >= 1.0) {
    if (cur.es === curMax) return 'es';
    if (cur.pt === curMax) return 'pt';
    return 'en';
  }

  // AI-10: otherwise blend in the recent buyer history (last 5 turns) at half
  // weight so a one-word ack ('ok', 'sí', '👍') inherits the locale of the live
  // thread.
  const scores: Record<ChatLocale, number> = { ...cur };
  const history = (opts?.history ?? []).slice(-5).join('\n');
  if (history.trim().length > 0) {
    scores.es += 0.5 * scoreLocale(history, 'es');
    scores.en += 0.5 * scoreLocale(history, 'en');
    scores.pt += 0.5 * scoreLocale(history, 'pt');
  }

  const max = Math.max(scores.es, scores.en, scores.pt);
  if (max === 0) {
    // AI-10: nothing scored — prefer the thread's established language, then the
    // agent's market locale, else 'en'. Never silently flip to English mid-thread.
    return opts?.conversationLocale ?? opts?.priorLocale ?? 'en';
  }
  // AI-14 (2026-06-23): a non-confident current message (we are past the
  // line-136 confident-switch short-circuit, so this is a terse 1–2 word message
  // or a low-margin one) on a thread with an established locale but NO history to
  // blend must keep the anchored locale. A lone cognate token slips past the
  // max===0 fallback above — e.g. "hi" scores en=1 — and would flip the reply
  // language. This fires only when there is no thread history (the post-`/clear`
  // wipe, where buyer_locale is intentionally kept); when history is present it
  // already carries the thread's language through the half-weight blend, so a
  // genuine mid-thread language switch is unaffected.
  if (opts?.conversationLocale && history.trim().length === 0) {
    return opts.conversationLocale;
  }
  // Tie-break: prefer ES > PT > EN (most common in our launch markets)
  if (scores.es === max) return 'es';
  if (scores.pt === max) return 'pt';
  return 'en';
}
