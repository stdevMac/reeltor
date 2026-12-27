export type ParsedIntent =
  | { kind: 'relay'; text: string }
  | { kind: 'note'; text: string }
  | { kind: 'takeover' }
  | { kind: 'handback' }
  | { kind: 'pause' }
  | { kind: 'resume' }
  | { kind: 'help' }
  | { kind: 'available' }
  | { kind: 'unavailable' };

/** Slash commands that resolve to a bare kind (no payload fields). */
type BareSlashKind = Exclude<ParsedIntent['kind'], 'relay' | 'note'>;

const SLASH_COMMANDS: Record<string, BareSlashKind> = {
  '/take': 'takeover',
  '/takeover': 'takeover',
  '/handback': 'handback',
  '/pause': 'pause',
  '/resume': 'resume',
  '/help': 'help',
  '/away': 'unavailable',
  '/back': 'available',
};

// Patterns are matched against the FULL token-stripped, trimmed message
// (case-insensitive). They must NOT match mid-sentence phrasing.
const TAKEOVER_PATTERNS: RegExp[] = [
  // ES
  /^yo me encargo( de (esto|esta|este|esto))?\.?$/,
  /^lo manejo yo\.?$/,
  /^tomo el chat\.?$/,
  /^yo le hablo\.?$/,
  /^yo respondo\.?$/,
  /^me hago cargo\.?$/,
  /^yo me ocupo\.?$/,
  /^lo tomo yo\.?$/,
  // EN
  /^i'?ll handle (this|it)\.?$/,
  /^i got this\.?$/,
  /^let me take (it|this|this one)\.?$/,
  /^take over\.?$/,
  /^taking this( one)?\.?$/,
  /^on it\.?$/,
  /^i'?ve got (it|this)\.?$/,
  /^got (it|this)\.?$/,
  // PT
  /^deixa comigo\.?$/,
  /^eu cuido( disso| dele| dela)?\.?$/,
  /^assumo eu\.?$/,
  /^eu respondo\.?$/,
  /^fico com (isso|este|esta)\.?$/,
  /^eu assumo\.?$/,
];

const PAUSE_PATTERNS: RegExp[] = [
  /^stop ai\.?$/,
  /^pause ai\.?$/,
  /^paus(a|á) la ia\.?$/,
  /^pausa a ia\.?$/,
  /^pausar? la ia\.?$/,
  /^pause la ia\.?$/,
  /^pause the ai\.?$/,
  /^stop the ai\.?$/,
  /^pausar a ia\.?$/,
];

const RESUME_PATTERNS: RegExp[] = [
  /^resume ai\.?$/,
  /^back to ai\.?$/,
  /^que siga la ia\.?$/,
  /^retoma a ia\.?$/,
  /^resume the ai\.?$/,
  /^ai back on\.?$/,
  /^retomar a ia\.?$/,
];

// Lead-rotation availability (team plans). Anchored ^...$ so a mid-sentence
// mention still relays to the buyer instead of flipping the agent offline.
const UNAVAILABLE_PATTERNS: RegExp[] = [
  /^no estoy disponible\.?$/,
  /^estoy ocupado\.?$/,
  /^no me pasen leads\.?$/,
  /^nao estou disponivel\.?$/,
  /^estou ocupado\.?$/,
  /^i'?m not available\.?$/,
  /^not available\.?$/,
  /^pause my leads\.?$/,
];
const AVAILABLE_PATTERNS: RegExp[] = [
  /^estoy disponible\.?$/,
  /^ya estoy disponible\.?$/,
  /^estou disponivel\.?$/,
  /^i'?m available\.?$/,
  /^available again\.?$/,
  /^resume my leads\.?$/,
];

const TOKEN_BRACKET = /\s*\[#[A-Z0-9]{3}\]\s*/g;

function stripTokenBrackets(s: string): string {
  return s.replace(TOKEN_BRACKET, ' ').replace(/\s+/g, ' ').trim();
}

function normalize(s: string): string {
  // The patterns are written without accents; phones autocorrect them in.
  return s.trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
}

export function parseAgentReply(raw: string): ParsedIntent {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { kind: 'relay', text: '' };
  }

  // De-token the message before matching so `/take [#A3F]` and
  // `yo me encargo [#A3F]` both resolve correctly (AI-13). Only strip+collapse
  // when a token is actually present, so token-free multi-line relays keep
  // their newlines.
  const hasToken = /\[#[A-Z0-9]{3}\]/.test(trimmed);
  const commandText = hasToken ? stripTokenBrackets(trimmed) : trimmed;
  const lower = normalize(commandText);

  const slashKind = SLASH_COMMANDS[lower];
  if (slashKind) return { kind: slashKind };

  for (const re of TAKEOVER_PATTERNS) {
    if (re.test(lower)) return { kind: 'takeover' };
  }
  for (const re of PAUSE_PATTERNS) {
    if (re.test(lower)) return { kind: 'pause' };
  }
  for (const re of RESUME_PATTERNS) {
    if (re.test(lower)) return { kind: 'resume' };
  }
  for (const re of UNAVAILABLE_PATTERNS) {
    if (re.test(lower)) return { kind: 'unavailable' };
  }
  for (const re of AVAILABLE_PATTERNS) {
    if (re.test(lower)) return { kind: 'available' };
  }

  // ES / PT / EN note prefixes. Anchored at the start and followed by a
  // separator, so an ordinary sentence that merely mentions the word is relayed.
  const NOTE_PREFIX_RE =
    /^(?:\/nota|\/note|nota|note|anotar|anota|anote|apunta|apunte)\s*[:,]?\s+(.+)$/is;
  const noteBody = commandText.match(NOTE_PREFIX_RE)?.[1]?.trim();
  if (noteBody) return { kind: 'note', text: noteBody };

  // Relay: forward the de-tokenized text so the buyer never sees `[#XYZ]`.
  return { kind: 'relay', text: commandText };
}
