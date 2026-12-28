import { randomBytes } from 'node:crypto';
import { NOTE_PREFIX } from './parser';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/**
 * Returns a 3-char uppercase alphanumeric reply token (base-36 from random
 * bytes). 36^3 = 46,656 combinations. Escalation summaries embed it as
 * `[#XYZ]` so the agent can target a specific thread when >1 is escalated.
 */
export function generateReplyToken(): string {
  const bytes = randomBytes(3);
  let out = '';
  for (let i = 0; i < 3; i++) {
    out += ALPHABET[bytes[i]! % ALPHABET.length];
  }
  return out;
}

/** Something in the agent's message with the shape of a thread's code. */
export interface CodeInText {
  code: string;
  start: number;
  end: number;
  /**
   * Where or how only a code is written: in brackets, or first in the message or
   * the note. Elsewhere "#205" can be the number of a flat.
   */
  explicit: boolean;
}

const CODE_RE =
  /\[\s*#\s*([a-z0-9]{3})\s*\]|(?<![\p{L}\p{N}_#&/[])#([a-z0-9]{3})(?![\p{L}\p{M}\p{N}_-])/giu;
const NOTHING_BEFORE_RE = new RegExp(`^\\s*(?:${NOTE_PREFIX})?$`, 'i');

/** `[#ABC]` and `#abc`, in any case. */
export function findCodes(text: string): CodeInText[] {
  return [...text.matchAll(CODE_RE)].map((m) => ({
    code: (m[1] ?? m[2])!.toUpperCase(),
    start: m.index,
    end: m.index + m[0].length,
    explicit:
      m[1] !== undefined || NOTHING_BEFORE_RE.test(text.slice(0, m.index)),
  }));
}

/** The message as the agent wrote it, less its codes. Keeps the line breaks. */
export function withoutCodes(text: string, codes: CodeInText[]): string {
  let rest = text;
  for (const { start, end } of [...codes].sort((a, b) => b.start - a.start)) {
    const before = rest.slice(0, start).replace(/[ \t]+$/, '');
    const first = NOTHING_BEFORE_RE.test(rest.slice(0, start));
    const after = rest
      .slice(end)
      // "#ABC: hello" and "#ABC - hello"
      .replace(first ? /^(?:\s*[:,.;](?=\s|$)|:|\s+[-–—](?=\s))/ : /^$/, '')
      .replace(/^[ \t]+/, '');
    const joined = before === '' || /\n$/.test(before) || /^(?:\n|$)/.test(after);
    rest = before + (joined ? '' : ' ') + after;
  }
  return rest.trim();
}

const COMMAND_CODE_RE =
  /^\s*(\/(?:take|takeover|handback|pause|resume))\s+\[?#?([a-z0-9]{3})\]?\s*$/i;

/** "/handback a3f", typed by hand, means "/handback [#A3F]". */
export function normalizeCommandCode(text: string): string {
  return text.replace(
    COMMAND_CODE_RE,
    (_all, command: string, code: string) => `${command} [#${code.toUpperCase()}]`,
  );
}

/**
 * The words of a message that says little, and what each one means. Everything
 * that has to tell a "yes" from a "thanks" reads them here, for the buyer's
 * messages and for the agent's.
 */
const VOCABULARY = {
  /** Yes, and nothing an agent would write to a buyer just like that. */
  ok: [
    'ok', 'okay', 'dale', 's[íi]', 'sim', 'yes', 'yep', 'yeah', 'listo',
    'perfecto', 'perfeito',
  ],
  affirmative: [
    'okey', 'oki', 'perfect', 'great', 'go ahead', 'looks good', 'sounds good',
    'approved', 'sure', 'please', 'genial', 'de una', 'est[áa] bien',
    'apruebo', 'aprobado', 'claro', 'bueno', 'por favor', 'porfa', 'beleza',
    'blz', 'aprovado', 'certo', 'pode',
  ],
  /** Yes to a question. Said about nothing, they are only a nod. */
  affirmativeEmoji: ['👍', '👌', '✅', '✔', '☑', '🆗', '💯'],
  /** Yes from the agent; from a buyer, something they want. */
  send: [
    'send', 'send it', 'send that', 'm[áa]nda(?:lo|le|selo)?',
    'mand[áa](?:lo|le|selo)?', 'env[íi]a(?:lo|le|selo)?',
    'envi[áa](?:lo|le|selo)?', 'pode (?:mandar|enviar)', 'manda(?: ver)?',
    'envi[ae]',
  ],
  /** They go with a yes, and can answer a question. */
  filler: ['now', 'ya', 'as[íi]', 'assim'],
  thanks: [
    'thanks', 'thank you', 'thx', 'gracias', 'muchas gracias', 'obrigad[oa]',
    'muito obrigad[oa]', 'valeu',
    '🙏', '🙌', '🙂', '😊', '😀', '😃', '😄', '😁', '😉', '🎉', '❤', '💪',
  ],
  /** Alone it opens a conversation, so it does want an answer. */
  greeting: [
    'hi', 'hello', 'good morning', 'good afternoon', 'good evening', 'hola',
    'buenas', 'buen d[íi]a', 'buenos d[íi]as', 'buenas tardes', 'buenas noches',
    'oi', 'ol[áa]', 'bom dia', 'boa tarde', 'boa noite',
  ],
  closing: [
    'bye', 'goodbye', 'see you', 'good night', 'chau', 'chao', 'adi[óo]s',
    'saludos', 'hasta luego', 'nos vemos', 'tchau', 'at[ée] logo', 'at[ée] mais',
  ],
};
type Meaning = keyof typeof VOCABULARY;

const anyOf = (meanings: Meaning[]) =>
  meanings.flatMap((meaning) => VOCABULARY[meaning]).join('|');
const only = (...meanings: Meaning[]) =>
  new RegExp(`^(?:(?:${anyOf(meanings)})(?: |$))+$`, 'u');
const some = (...meanings: Meaning[]) =>
  new RegExp(`(?:^| )(?:${anyOf(meanings)})(?: |$)`, 'u');

const YES = ['ok', 'affirmative', 'affirmativeEmoji', 'send'] as const;
const BARE_APPROVAL_RE = new RegExp(`^(?:${anyOf(['ok'])}|👍|✅)$`, 'u');
const APPROVAL_RE = only(...YES, 'filler', 'thanks');
const APPROVES_RE = some(...YES);
/** Never an answer, whatever came before. */
const PURE_COURTESY_RE = only('thanks', 'greeting', 'closing');
const NOD_RE = only('affirmativeEmoji', 'thanks', 'greeting', 'closing');
const NOTHING_ASKED_RE = only(
  'ok', 'affirmative', 'affirmativeEmoji', 'filler', 'thanks', 'greeting', 'closing',
);
const GREETING_RE = only('greeting');

/** Lower case, one space between words and emoji, no skin tones. */
function plainWords(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\p{Emoji_Modifier}\uFE0F]/gu, '')
    .replace(/\p{Extended_Pictographic}/gu, ' $& ')
    .replace(/[\s.,;:!¡…]+/gu, ' ')
    .trim();
}

/** One approval word and nothing else: never a message meant for a buyer. */
export function isBareApproval(text: string): boolean {
  return BARE_APPROVAL_RE.test(plainWords(text));
}

/**
 * From the agent: a yes, with nothing but courtesy around it. Only means "send
 * the draft" while one is parked: "Perfecto, gracias" can also be the agent's
 * own reply to a buyer.
 */
export function isApprovalReply(text: string): boolean {
  const words = plainWords(text);
  return APPROVAL_RE.test(words) && APPROVES_RE.test(words);
}

/** What the buyer had in front of them when they wrote. */
export interface SaidAfter {
  /** We asked them something. */
  asks: boolean;
  /** A person wrote to them, who may ask without a question mark. */
  person: boolean;
}

/**
 * From the buyer: "Ok gracias 👍", nothing in it to answer. A yes to a question,
 * or to anything a person told them, is an answer and never courtesy.
 */
export function isCourtesy(
  text: string,
  after: SaidAfter = { asks: false, person: false },
): boolean {
  const words = plainWords(text);
  if (GREETING_RE.test(words)) return false;
  if (after.asks) return PURE_COURTESY_RE.test(words);
  return (after.person ? NOD_RE : NOTHING_ASKED_RE).test(words);
}
